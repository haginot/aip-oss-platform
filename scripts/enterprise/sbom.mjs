// Software bill of materials and license inventory for the enterprise platform (ENT-704).
// The SBOM is CycloneDX 1.5 JSON derived only from package.json and package-lock.json, so
// it is reproducible from the repository. Runtime components (shipped) must carry an
// allowed license and a sha512 integrity; build-only components are inventoried with
// scope "excluded" and must at least declare a license.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

export const RUNTIME_LICENSES=new Set(['MIT','ISC','BSD-2-Clause','BSD-3-Clause','Apache-2.0','0BSD']);
const nameOf=key=>key.slice(key.lastIndexOf('node_modules/')+'node_modules/'.length);
const purl=(name,version)=>`pkg:npm/${name.startsWith('@')?'%40'+name.slice(1):name}@${version}`;
const sha512Hex=integrity=>{const m=/^sha512-([A-Za-z0-9+/=]+)$/.exec(integrity??'');return m?Buffer.from(m[1],'base64').toString('hex'):null;};
const licenseOf=p=>typeof p.license==='string'?p.license:Array.isArray(p.licenses)?p.licenses.map(l=>l.type??l).join(' OR '):null;

export function readProject(root){
 const pkg=JSON.parse(readFileSync(new URL('package.json',root),'utf8')),lock=JSON.parse(readFileSync(new URL('package-lock.json',root),'utf8'));
 return {pkg,lock};
}

export function components(lock){
 return Object.entries(lock.packages).filter(([key])=>key!=='').map(([key,p])=>({key,name:nameOf(key),version:p.version,license:licenseOf(p),integrity:p.integrity??null,resolved:p.resolved??null,runtime:!p.dev&&!p.devOptional,optional:Boolean(p.optional)}));
}

export function licenseFindings(list){
 const findings=[];
 for(const c of list){
  if(!c.license)findings.push({component:c.key,problem:'license-undeclared'});
  else if(c.runtime&&!RUNTIME_LICENSES.has(c.license))findings.push({component:c.key,problem:'runtime-license-not-allowed',license:c.license});
  if(c.runtime&&!sha512Hex(c.integrity))findings.push({component:c.key,problem:'runtime-integrity-missing'});
  if(c.runtime&&!/^https:\/\/registry\.npmjs\.org\//.test(c.resolved??''))findings.push({component:c.key,problem:'runtime-source-not-registry'});
 }
 return findings;
}

export function sbom({pkg,lock},{timestamp}){
 const list=components(lock),ref=c=>c.key;
 const byPath=new Map(list.map(c=>[c.key,c]));
 // npm resolves a dependency from the nearest node_modules directory upwards.
 const resolve=(from,name)=>{let base=from;for(;;){const candidate=(base?base+'/':'')+'node_modules/'+name;if(byPath.has(candidate))return candidate;const i=base.lastIndexOf('/node_modules/');if(i<0){if(!base)return null;base='';continue;}base=base.slice(0,i);}};
 const dependsOn=(key,p)=>Object.keys({...(p.dependencies??{}),...(p.optionalDependencies??{})}).map(n=>resolve(key,n)).filter(Boolean).sort();
 return {
  bomFormat:'CycloneDX',specVersion:'1.5',version:1,
  serialNumber:'urn:uuid:'+uuidFrom(createHash('sha256').update(JSON.stringify(lock)).digest('hex')),
  metadata:{...(timestamp?{timestamp}:{}),component:{type:'application','bom-ref':'root',name:pkg.name,version:pkg.version,licenses:[{license:{id:pkg.license}}]},
   properties:[{name:'aip:node-engine',value:pkg.engines?.node??'unspecified'},{name:'aip:lockfile-sha256',value:createHash('sha256').update(JSON.stringify(lock)).digest('hex')}]},
  components:list.map(c=>({type:'library','bom-ref':ref(c),name:c.name,version:c.version,purl:purl(c.name,c.version),scope:c.runtime?'required':'excluded',
   ...(c.license?{licenses:[{expression:c.license}]}:{}),...(sha512Hex(c.integrity)?{hashes:[{alg:'SHA-512',content:sha512Hex(c.integrity)}]}:{}),
   ...(c.resolved?{externalReferences:[{type:'distribution',url:c.resolved}]}:{})})),
  dependencies:[{ref:'root',dependsOn:dependsOn('',lock.packages['']).filter(k=>byPath.get(k))},...list.map(c=>({ref:ref(c),dependsOn:dependsOn(c.key,lock.packages[c.key])}))]
 };
}
function uuidFrom(hex){return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-${(8|parseInt(hex[16],16)&3).toString(16)}${hex.slice(17,20)}-${hex.slice(20,32)}`;}

// CLI: write the SBOM for the current lockfile (no timestamp, so it is reproducible).
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 const root=new URL('../../',import.meta.url),project=readProject(root),findings=licenseFindings(components(project.lock));
 if(findings.length){console.error(JSON.stringify(findings));process.exitCode=1;}
 process.stdout.write(JSON.stringify(sbom(project,{}),null,1)+'\n');
}
