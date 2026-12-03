// Native samples only: PNG filtering is byte arithmetic, including RGB under zero alpha.
import assert from 'node:assert/strict';
import {constants, crc32, deflateSync, inflateSync, zstdCompressSync} from 'node:zlib';
import {basename,dirname,join} from 'node:path';
import {chmod,link,lstat,open,rename,unlink} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {readRetainedFile} from './retained-file.mjs';
import {createHash,randomUUID} from 'node:crypto';

const signature = Buffer.from('89504e470d0a1a0a','hex');
export const calibrationFileLimit = 64 * 1024 ** 2;
const idatSize = 65536;
const tileSize = 64;
const codec = 'png-grid64-xor1-v1/zstd1.5.7-trial1/node22.23.3-zlib1.3.1-e00f703/none-1-15-8-default-65536';
const pinned = () => process.version === 'v22.23.3' && process.versions.zlib === '1.3.1-e00f703';
const depths = {0:[1,2,4,8,16], 2:[8,16], 3:[1,2,4,8], 4:[8,16], 6:[8,16]};
const channels = {0:1, 2:3, 3:1, 4:2, 6:4};
const adam7 = [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]];
const beforePalette = new Set(['cHRM','gAMA','iCCP','sBIT','sRGB','cICP','mDCV','cLLI']);
const beforeData = new Set(['PLTE','bKGD','hIST','tRNS','pHYs','sPLT','eXIf','acTL',...beforePalette]);
const singletons = new Set(['IHDR','IEND','tIME',...beforeData]);
singletons.delete('sPLT');

function shape(header) {
  assert.equal(header.length,13,'PNG IHDR length');
  const width=header.readUInt32BE(0), height=header.readUInt32BE(4), depth=header[8], color=header[9];
  assert(width>0 && height>0 && width*height<=145_000_000,'PNG dimension bound');
  assert(depths[color]?.includes(depth) && header[10]===0 && header[11]===0 && header[12]<=1,'invalid PNG layout');
  return {width,height,depth,color,channels:channels[color],interlace:header[12]};
}
function inflateExact(data,limit) {
  const {buffer,engine}=inflateSync(data,{info:true,maxOutputLength:limit});
  assert.equal(engine.bytesWritten,data.length,'trailing PNG deflate data');
  return buffer;
}
function metadata(type,payload,layout) {
  const n=payload.length;
  switch(type) {
    case 'pHYs': assert(n===9 && payload[8]<=1,'invalid PNG physical dimensions'); break;
    case 'gAMA': assert(n===4 && payload.readUInt32BE()>0,'invalid PNG gamma'); break;
    case 'cHRM': assert(n===32,'invalid PNG chromaticities'); break;
    case 'sRGB': assert(n===1 && payload[0]<=3,'invalid PNG rendering intent'); break;
    case 'cICP': assert(n===4,'invalid PNG coding points'); break;
    case 'mDCV': assert(n===24,'invalid PNG mastering display'); break;
    case 'cLLI': assert(n===8,'invalid PNG light level'); break;
    case 'tIME': assert(n===7 && payload[2]>=1 && payload[2]<=12 && payload[3]>=1 && payload[3]<=31 && payload[4]<=23 && payload[5]<=59 && payload[6]<=60,'invalid PNG time'); break;
    case 'sBIT': {
      const indexed=layout.color===3;
      assert(n===(indexed?3:layout.channels) && payload.every(v=>v>0 && v<=(indexed?8:layout.depth)),'invalid PNG significant bits');
      break;
    }
    case 'tEXt': case 'zTXt': case 'iTXt': case 'iCCP': case 'sPLT': {
      const separator=payload.indexOf(0);
      assert(separator>=1 && separator<=79,'invalid PNG keyword');
      let pos=separator+1;
      if(type==='sPLT') {
        const bits=payload[pos++];assert([8,16].includes(bits) && n>pos && (n-pos)%(bits===8?6:10)===0,'invalid PNG suggested palette');
      } else if(type==='iTXt') {
        const compressed=payload[pos++];assert(compressed<=1 && payload[pos++]===0,'invalid PNG text compression');
        for(let field=0;field<2;field++){pos=payload.indexOf(0,pos)+1;assert(pos>0,'truncated PNG text header');}
        if(compressed)inflateExact(payload.subarray(pos),calibrationFileLimit);
      } else if(type!=='tEXt') {
        assert(payload[pos++]===0,'invalid PNG compression method');inflateExact(payload.subarray(pos),calibrationFileLimit);
      }
      break;
    }
  }
}
function chunk(type,data) {
  const wire=Buffer.allocUnsafe(data.length+12);
  wire.writeUInt32BE(data.length); wire.write(type,4,4,'latin1'); data.copy(wire,8);
  wire.writeUInt32BE(crc32(wire.subarray(4,-4)),wire.length-4); return wire;
}
function joinedData(raw,start,end,type,skip,length) {
  const data=Buffer.allocUnsafe(length);let written=0;
  for(let pos=start;pos<end;){
    const size=raw.readUInt32BE(pos);
    if(raw.toString('latin1',pos+4,pos+8)===type){raw.copy(data,written,pos+8+skip,pos+8+size);written+=size-skip;}
    pos+=12+size;
  }
  assert.equal(written,length);return data;
}
// Prefix and suffix are complete original wire extents on either side of consecutive IDATs.
function parse(raw) {
  assert(raw.length<=calibrationFileLimit,'PNG file limit');
  let start,end,layout,unsupported=false,palette=0,dataLength=0;
  let animationFrames=0,frameCount=0,sequence=0,frame;
  const seen=new Set();
  function finishFrame(end){
    if(frame && !frame.defaultImage){
      const data=joinedData(raw,frame.start,end,'fdAT',4,frame.bytes);
      scanlines({...layout,...frame,palette},data,false);
    }
    frame=undefined;
  }
  for(let pos=8;pos<raw.length;) {
    assert(raw.length-pos>=12,'truncated PNG chunk');
    const n=raw.readUInt32BE(pos), next=pos+12+n;
    assert(next<=raw.length,'truncated PNG payload');
    const type=raw.toString('latin1',pos+4,pos+8), payload=raw.subarray(pos+8,next-4);
    assert(/^[A-Za-z]{4}$/.test(type),'invalid PNG chunk type');
    assert.equal(crc32(raw.subarray(pos+4,next-4)),raw.readUInt32BE(next-4),'PNG CRC');
    assert(layout || type==='IHDR','PNG IHDR must be first');
    if(singletons.has(type)) assert(!seen.has(type),'duplicate PNG '+type);
    if(beforeData.has(type)) assert(start===undefined,'late PNG '+type);
    if(beforePalette.has(type)) assert(!palette,'PNG color metadata after palette');
    if(type==='IHDR') layout=shape(payload);
    else if(type==='PLTE') {
      assert(!seen.has('bKGD') && !seen.has('tRNS') && !seen.has('hIST'),'late PNG palette');
      palette=n/3;
      assert(Number.isInteger(palette) && palette>0 && palette<=256 && ![0,4].includes(layout.color),'invalid PNG palette');
      if(layout.color===3) assert(palette<=2**layout.depth,'oversized PNG palette');
    } else if(type==='IDAT') {
      assert(end===undefined || end===pos,'nonconsecutive PNG IDAT');
      assert(layout.color!==3 || palette,'missing PNG palette');
      start??=pos; end=next; dataLength+=n;
    } else if(type==='IEND') assert(start!==undefined && next===raw.length && n===0,'invalid PNG IEND');
    else if(type==='hIST') assert(palette && n===2*palette,'invalid PNG histogram');
    else if(type==='tRNS') assert((layout.color===3 && palette && n>0 && n<=palette) || (layout.color===0 && n===2) || (layout.color===2 && n===6),'invalid PNG transparency');
    else if(type==='bKGD') assert(layout.color===3 ? palette && n===1 && payload[0]<palette : n===([0,4].includes(layout.color)?2:6),'invalid PNG background');
    else if(type==='acTL') {
      assert(n===8 && payload.readUInt32BE()>0,'invalid APNG control');animationFrames=payload.readUInt32BE();unsupported=true;
    } else if(type==='fcTL') {
      assert(animationFrames && n===26 && payload.readUInt32BE()===sequence++,'invalid APNG frame order');
      assert(!frame || start!==undefined,'APNG frame without image data');finishFrame(pos);
      const width=payload.readUInt32BE(4),height=payload.readUInt32BE(8);
      assert(width>0 && height>0 && width+payload.readUInt32BE(12)<=layout.width && height+payload.readUInt32BE(16)<=layout.height,'invalid APNG frame dimensions');
      assert(payload[24]<=2 && payload[25]<=1,'invalid APNG frame operations');
      if(start===undefined)assert(width===layout.width && height===layout.height,'invalid APNG default image');
      frame={width,height,start:next,bytes:0,defaultImage:start===undefined};frameCount++;
    } else if(type==='fdAT') {
      assert(frame && !frame.defaultImage && n>=4 && payload.readUInt32BE()===sequence++,'invalid APNG frame data order');
      frame.bytes+=n-4;
    } else {
      metadata(type,payload,layout);
      if(type[0]===type[0].toUpperCase())unsupported=true;
    }
    if((type==='bKGD' || type==='tRNS') && layout.color!==3) {
      for(let i=0;i<n;i+=2)assert(payload.readUInt16BE(i)<2**layout.depth,'PNG ancillary sample out of range');
    }
    if(singletons.has(type))seen.add(type);pos=next;
  }
  assert(seen.has('IEND'),'missing PNG IEND');
  finishFrame(raw.length);assert.equal(frameCount,animationFrames,'incomplete APNG sequence');
  // Avoid retaining a Buffer object for each tiny or empty IDAT.
  const data=joinedData(raw,start,end,'IDAT',0,dataLength);
  return {...layout,palette,data,prefix:raw.subarray(0,start),suffix:raw.subarray(end),
    supported:!unsupported && !layout.interlace && layout.depth===8 && [2,6].includes(layout.color)};
}
function paeth(a,b,c) {
  const p=a+b-c, da=Math.abs(p-a), db=Math.abs(p-b), dc=Math.abs(p-c);
  return da<=db && da<=dc ? a : db<=dc ? b : c;
}
function scanlines({width,height,depth,color,channels,interlace,palette},compressed,unfilter) {
  const bpp=Math.ceil(depth*channels/8), indexed=color===3 && palette<2**depth;
  const passes=[]; let length=0;
  for(const [x,y,dx,dy] of interlace?adam7:[[0,0,1,1]]) {
    const w=Math.ceil((width-x)/dx), h=Math.ceil((height-y)/dy);
    if(w<=0 || h<=0) continue;
    const stride=Math.ceil(w*depth*channels/8);
    passes.push({stride,h,w}); length+=(stride+1)*h;
  }
  const scan=inflateExact(compressed,length);assert.equal(scan.length,length,'PNG scanline length');
  let pos=0;
  for(const {stride,h,w} of passes) for(let y=0;y<h;y++,pos+=stride+1) {
    const filter=scan[pos]; assert(filter<=4,'invalid PNG row filter');
    if(!unfilter && !indexed) continue;
    if(filter) for(let i=0;i<stride;i++) {
      const at=pos+i+1, left=i>=bpp?scan[at-bpp]:0, above=y?scan[at-stride-1]:0, corner=y && i>=bpp?scan[at-stride-1-bpp]:0;
      scan[at]+=filter===1?left:filter===2?above:filter===3?(left+above)>>>1:paeth(left,above,corner);
    }
    if(indexed) for(let x=0;x<w;x++) {
      const bit=x*depth, sample=(scan[pos+1+(bit>>>3)] >>> (8-depth-bit%8)) & (2**depth-1);
      assert(sample<palette,'PNG palette index outside PLTE');
    }
    scan[pos]=0;
  }
  return scan;
}
function decode(raw) {
  assert(Buffer.isBuffer(raw) && raw.length>0 && raw.length<=calibrationFileLimit,'screenshot size bound');
  if(!raw.subarray(0,8).equals(signature)) {
    const partial=raw.length>0 && raw.length<8 && signature.subarray(0,raw.length).equals(raw);
    const header=raw.length>=16 && raw.readUInt32BE(8)===13 && raw.toString('latin1',12,16)==='IHDR';
    assert(!partial && !header && !raw.subarray(0,4).equals(signature.subarray(0,4)),'invalid PNG signature');
    return;
  }
  const image=parse(raw),scan=scanlines(image,image.data,image.supported);
  if(image.supported)return {...image,scan};
}
function issue({prefix,suffix,scan},trial=false) {
  assert(pinned(),'canonical PNG compressor runtime differs');
  let stream;
  try {stream=deflateSync(scan,{level:1,windowBits:15,memLevel:8,strategy:constants.Z_DEFAULT_STRATEGY,maxOutputLength:calibrationFileLimit});}
  catch(error){if(trial && error.code==='ERR_BUFFER_TOO_LARGE')return;throw error;}
  if(prefix.length+suffix.length+stream.length+12*Math.ceil(stream.length/idatSize)>calibrationFileLimit) {
    if(trial) return;
    throw Error('issued PNG limit');
  }
  const parts=[prefix];
  for(let i=0;i<stream.length;i+=idatSize) parts.push(chunk('IDAT',stream.subarray(i,i+idatSize)));
  return Buffer.concat([...parts,suffix]);
}
export function canonicalCapture(raw) {
  const image=decode(raw); return image?issue(image):raw;
}
// Suite directories are created exclusively. Legacy scenarios can publish a new
// capture under the same name while that producer still owns the unit. A standalone
// path, a reused owner marker, or a recorded suite has no replacement authority.
async function currentCaptureDirectory(path) {
  if(!process.env.ENTERPRISE_SUITE_OWNER || dirname(path)!==process.env.ENTERPRISE_SUITE_OUTPUT)return false;
  const {validateOwnedSuiteOutput}=await import('./gate-execution.mjs');
  const unit=dirname(validateOwnedSuiteOutput()),receipt=join(dirname(unit),'receipt.json');
  if(existsSync(receipt)){
    const run=JSON.parse(readRetainedFile(receipt,{maxBytes:calibrationFileLimit,exact:false}));
    return run.status==='running' && Array.isArray(run.suites) && !run.suites.some(s=>basename(s.outputDirectory)===basename(unit));
  }
  // recordCalibrationSuite publishes these streams only after the child is quiescent.
  return !existsSync(join(unit,'stdout.tap')) && !existsSync(join(unit,'stderr.log'));
}
export async function writeScreenshot(path,data) {
  assert(typeof data==='string' && data.length>0 && data.length<=4*Math.ceil(calibrationFileLimit/3),'capture data bound');
  const raw=Buffer.from(data,'base64'); assert(raw.toString('base64')===data,'invalid screenshot base64');
  const bytes=canonicalCapture(raw), temp=join(dirname(path),'.capture-'+randomUUID()+'.tmp'), file=await open(temp,'wx');
  let renamed=false;
  try {
    try {await file.writeFile(bytes);} finally {await file.close();}
    try {await link(temp,path);}
    catch(error){
      if(error.code!=='EEXIST' || !await currentCaptureDirectory(path))throw error;
      const previous=readRetainedFile(path,{maxBytes:calibrationFileLimit,exact:false});
      if(!previous.equals(bytes)){
        const st=await lstat(path);assert(st.isFile() && st.nlink===1,'invalid live screenshot');
        await chmod(temp,st.mode&0o7777);await rename(temp,path);renamed=true;
      }
    }
  } finally {if(!renamed)await unlink(temp);}
}

// Tile addresses are local to a file's ordered frame list. A frame is an ordinary
// authenticated calibration slice and can be shared by any number of file recipes.
// Its records carry their native layout, including the clipped right/bottom edges.
// At most two different frames per position fit the 16-bit local frame index.
const maxTiles = 32768;
const previousScanLimit = 128*1024**2;
const trialZstd = {params:{[constants.ZSTD_c_compressionLevel]:1}};
const maxSideBytes = 64*1024;
const frameLimit = 1024**2;
const tileCount = ({width,height}) => Math.ceil(width/tileSize)*Math.ceil(height/tileSize);
function box(image,i) {
  const across=Math.ceil(image.width/tileSize), x=(i%across)*tileSize, y=Math.floor(i/across)*tileSize;
  const width=Math.min(tileSize,image.width-x), height=Math.min(tileSize,image.height-y);
  return {width,height,stride:image.width*image.channels+1,row:width*image.channels,x,y};
}
function nativeTile(layout,scan,i) {
  const b=box(layout,i),wire=Buffer.allocUnsafe(3+b.row*b.height);
  wire[0]=b.width;wire[1]=b.height;wire[2]=layout.channels;
  for(let y=0;y<b.height;y++) {
    const from=(b.y+y)*b.stride+1+b.x*layout.channels;
    scan.copy(wire,3+y*b.row,from,from+b.row);
  }
  return wire;
}
const tileDigest=wire=>createHash('sha256').update(wire).digest('hex');
export function pngSignature(bytes) { return bytes.equals(signature); }
export function packPng(raw,state,storeFrame) {
  const image=decode(raw);
  if(!image || !pinned() || process.versions.zstd!=='1.5.7' || image.prefix.length+image.suffix.length>maxSideBytes || tileCount(image)>maxTiles) return;
  // Noncanonical (including differently split but otherwise identical IDAT) stays opaque.
  const issued=issue(image,true);
  if(!issued?.equals(raw)) return;
  const count=tileCount(image), grid=Buffer.allocUnsafe(count*6), frames=[], indexes=new Map();
  let pending=[], size=0;
  const flush=()=>{
    if(!pending.length) return;
    const frame=storeFrame(Buffer.concat(pending.map(r=>r.wire),size));
    for(const r of pending) r.address.frame=frame;
    pending=[]; size=0;
  };
  const positions=[],anchors=[],literals=new Map();
  const remember=image.scan.length<=previousScanLimit;
  const geometry=`${image.width}x${image.height}x${image.channels}`;
  const previous=state.previous?.geometry===geometry?state.previous:undefined;
  for(let i=0;i<count;i++) {
    let wire=nativeTile(image,image.scan,i);
    const key=tileDigest(wire),prior=previous?.anchors[i];
    let address=state.dictionary.get(key);
    if(!address) {
      if(size+wire.length>frameLimit) flush();
      address={offset:size};
      // Only reference a literal at the same native position and geometry. The
      // resolver needs at most one base, even across a long series of captures.
      if(prior){
        const delta=Buffer.from(wire);delta[2]|=0x80;
        for(let j=3;j<delta.length;j++)delta[j]^=prior.wire[j];
        if(zstdCompressSync(delta,trialZstd).length+8<zstdCompressSync(wire,trialZstd).length){
          address.base=prior.address;wire=delta;
        }
      }
      if(state.dictionary.size<1_000_000)state.dictionary.set(key,address);
      pending.push({wire,address});size+=wire.length;
    }
    positions.push(address);
    if(remember){
      if(!address.base){
        if(!literals.has(address))literals.set(address,prior?.address===address?prior:{address,wire});
        anchors[i]=literals.get(address);
      }else if(address.base===prior?.address)anchors[i]=prior;
    }
  }
  flush();
  function writeAddress(buffer,pos,{frame,offset}) {
    if(!indexes.has(frame.sha256)){indexes.set(frame.sha256,frames.length);frames.push(frame);}
    buffer.writeUInt16BE(indexes.get(frame.sha256),pos);buffer.writeUInt32BE(offset,pos+2);
  }
  const bases=[];
  for(const [i,address] of positions.entries()) {
    writeAddress(grid,i*6,address);
    if(address.base){
      const pair=Buffer.allocUnsafe(8);pair.writeUInt16BE(i);writeAddress(pair,2,address.base);bases.push(pair);
    }
  }
  state.previous=remember?{geometry,anchors}:undefined;
  return {frames,png:{codec,prefix:image.prefix.toString('base64'),suffix:image.suffix.toString('base64'),
    grid:grid.toString('base64'),bases:Buffer.concat(bases).toString('base64')}};
}
function base64(value,limit) {
  assert(typeof value==='string' && value.length<=4*Math.ceil(limit/3),'PNG recipe extent');
  const raw=Buffer.from(value,'base64'); assert(raw.length<=limit && raw.toString('base64')===value,'PNG recipe base64'); return raw;
}
export function restorePng(recipe,frames,readFrame,dictionary) {
  assert.deepEqual(Object.keys(recipe).sort(),['bases','codec','grid','prefix','suffix']);
  assert.equal(recipe.codec,codec,'unknown PNG recipe'); assert(pinned(),'canonical PNG compressor runtime differs');
  const prefix=base64(recipe.prefix,maxSideBytes), suffix=base64(recipe.suffix,maxSideBytes);
  assert(prefix.subarray(0,8).equals(signature) && prefix.length+suffix.length<=maxSideBytes,'PNG recipe signature/metadata');
  const layout=parse(Buffer.concat([prefix,chunk('IDAT',Buffer.alloc(0)),suffix]));
  assert(layout.supported && layout.prefix.equals(prefix) && layout.suffix.equals(suffix),'invalid PNG chunk descriptors');
  const count=tileCount(layout), grid=base64(recipe.grid,maxTiles*6);
  const bases=base64(recipe.bases,maxTiles*8);
  assert(count<=maxTiles && grid.length===count*6 && bases.length%8===0,'PNG tile count');
  assert(frames.length>0 && frames.length<=count+bases.length/8,'PNG frame count');
  const positions=Array.from({length:frames.length},()=>[]),hasBase=new Set();
  function schedule(i,buffer,at,delta) {
    const frame=buffer.readUInt16BE(at);assert(frame<frames.length,'unknown PNG frame');
    positions[frame].push({i,offset:buffer.readUInt32BE(at+2),delta});
  }
  let last=-1;
  for(let p=0;p<bases.length;p+=8){
    const i=bases.readUInt16BE(p);assert(i>last && i<count,'invalid PNG delta position');last=i;
    hasBase.add(i);schedule(i,bases,p+2,false);
  }
  for(let i=0;i<count;i++)schedule(i,grid,i*6,hasBase.has(i));
  const scan=Buffer.alloc((layout.width*layout.channels+1)*layout.height);
  for(const [f,indices] of positions.entries()) {
    assert(indices.length,'unused PNG frame');
    const data=readFrame(frames[f]), boundaries=new Set();
    for(let p=0;p<data.length;) {
      const w=data[p], h=data[p+1], c=data[p+2]&0x7f;
      assert(w>0 && w<=tileSize && h>0 && h<=tileSize && [3,4].includes(c),'invalid PNG tile record');
      boundaries.add(p); p+=3+w*h*c; assert(p<=data.length,'truncated PNG tile record');
    }
    for(const {i,offset,delta} of indices) {
      const b=box(layout,i),tag=layout.channels|(delta?0x80:0);
      assert(boundaries.has(offset) && data[offset]===b.width && data[offset+1]===b.height && data[offset+2]===tag,'PNG tile boundary/layout');
      for(let y=0;y<b.height;y++) {
        const from=offset+3+y*b.row,to=(b.y+y)*b.stride+1+b.x*layout.channels;
        // XOR both operands into zeroed samples, independently of frame order.
        if(hasBase.has(i)){for(let x=0;x<b.row;x++)scan[to+x]^=data[from+x];}
        else data.copy(scan,to,from,from+b.row);
      }
    }
  }
  // During pack preflight only, seed this root's tile index from the verified
  // prior manifests. Addresses always refer to bytes in this physical store.
  if(dictionary){
    const address=(wire,p)=>({frame:frames[wire.readUInt16BE(p)],offset:wire.readUInt32BE(p+2)});
    let base=0;
    for(let i=0;i<count;i++){
      const tile=address(grid,i*6);
      if(hasBase.has(i)){tile.base=address(bases,base+2);base+=8;}
      const key=tileDigest(nativeTile(layout,scan,i));
      if(!dictionary.has(key) && dictionary.size<1_000_000)dictionary.set(key,tile);
    }
  }
  return issue({scan,prefix,suffix});
}
