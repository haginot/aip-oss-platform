import {mkdirSync,writeFileSync} from 'node:fs';
import {FULL_REGRESSION_CHILD_TIMEOUT_MS} from '../enterprise/execution-deadlines.mjs';
import {captureRelease,terminalTapSummary} from './capture.mjs';
const suite=process.argv[2],groups={'full-release-regression':[],'clean-bootstrap':['tests/release/bootstrap.test.mjs'],'adapter-replacement':['tests/release/adapter.test.mjs'],'release-operations':['tests/release/operations.test.mjs','tests/release/supply-chain.test.mjs']};if(!groups[suite])throw Error('unknown release suite');
// The expanded enterprise regression already exceeds 29 minutes of cumulative
// test time before the history/containment cases. Keep one file worker so native
// runtime fixtures cannot overlap each other or the other regression files.
// The finite 240-minute deadline is enforced; a timeout remains a failure.
// Keep 50 seconds in the controller for report and receipt publication.
const full=suite==='full-release-regression';
const timeoutMs=full?FULL_REGRESSION_CHILD_TIMEOUT_MS:600000;
const r=await captureRelease({argv:[process.execPath,'--test','--test-reporter='+new URL('./bounded-tap-reporter.mjs',import.meta.url).pathname,'--test-concurrency=1',...groups[suite]],cwd:process.cwd(),env:{...process.env,...(suite==='adapter-replacement'?{AIP_RELEASE_WRITE_EVIDENCE:'1'}:{})},output:'evidence/enterprise/release-capture',stem:suite,timeoutMs,maxBuffer:8e6,compactDiagnostics:true});
const summary=terminalTapSummary(r.stdout??''),counts=summary.counts??{tests:null,passed:null,failed:null,skipped:null,todo:null,cancelled:null};
// Schema 2 references the one authentic raw capture; no second 8 MB JSON copy.
const report={schemaVersion:2,suite,node:process.version,finishedAt:new Date().toISOString(),timeoutMs,exitCode:r.status??1,signal:r.signal,error:r.error,capture:r.capture,...counts,summaryError:summary.valid?null:summary.reason,stdoutRef:r.capture.streams.stdout,stderrRef:r.capture.streams.stderr,status:!r.error&&r.capture.complete&&r.signal===null&&r.status===0&&summary.valid&&!summary.unsuccessfulAssertion&&counts.tests>0&&counts.passed===counts.tests&&['failed','skipped','todo','cancelled'].every(n=>counts[n]===0)?'passed':'failed'};mkdirSync('evidence/generated/release',{recursive:true});writeFileSync(`evidence/generated/release/${suite}.json`,JSON.stringify(report,null,2)+'\n');console.log(`${suite}: ${report.status} ${report.passed}/${report.tests}`);process.exitCode=report.status==='passed'?0:1;
