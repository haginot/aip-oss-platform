// Isolated storage-fault driver. No TAKT identity or enterprise approval.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {productTransaction} from '../../scripts/enterprise/product-transaction.mjs';
const [root,helper,codec]=process.argv.slice(2),binding={purpose:'PRODUCT_WRITE_FAULT_TEST'};
if(helper&&helper!=='-'){
 const child=spawn('python3',[helper,root],{stdio:['pipe','pipe','inherit'],env:{PATH:process.env.PATH,LC_ALL:'C',TZ:'UTC'}});
 const lines=createInterface({input:child.stdout});
 child.stdin.write(JSON.stringify(binding)+'\n');
 await once(lines,'line');
 child.stdin.write(JSON.stringify({id:'fault-operation',operation:'replace',path:'state.json',before:Buffer.from('before').toString('base64'),raw:Buffer.from('after').toString('base64'),...(codec==='gzip'?{objectCodec:'gzip'}:{})})+'\n');
 const [code,signal]=await once(child,'close');
 if(signal!=='SIGKILL')throw Error('fault injection did not kill storage helper: '+code);
 // Reap our child before killing the owner; a zombie held by an external init
 // is not proof of a quiescent group and must not be bypassed by the lock.
 process.kill(process.pid,'SIGKILL');
}else await productTransaction(root,binding,lease=>lease[codec==='gzip'?'replaceCompressed':'replace']('state.json',Buffer.from('before'),Buffer.from('after')));
