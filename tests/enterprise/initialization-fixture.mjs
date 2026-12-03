import fs from 'node:fs';
import {initializationBytes,initializeStore} from '../../scripts/enterprise/initialization-store.mjs';
export function expected(){return initializationBytes({binding:{stateId:'storage-fixture',runSlug:'not-enterprise',inputsDigest:'fixture'},
 runBinding:{runSlug:'not-enterprise'},inputs:{digest:'fixture'},architecture:{reportSha256:'fixture'},planText:'{}'});}
if(process.argv[2]){
 let count=0;const [root,killAt]=process.argv.slice(2);
 await initializeStore(root,expected(),async()=>{if(++count===Number(killAt))process.kill(process.pid,'SIGKILL');});
 fs.writeFileSync(root+'/done','storage test only');
}
