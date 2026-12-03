import assert from 'node:assert/strict';
export function validateGateCommand(args){
 assert(Array.isArray(args)&&(args.length===1&&args[0]==='batch'||args.length===2&&(
  args[0]==='all'&&['--seal','--validate-only'].includes(args[1])||
  args[0]==='final'&&['--check-seal','--check-report'].includes(args[1]))),'unknown gate command');
 return args;
}
