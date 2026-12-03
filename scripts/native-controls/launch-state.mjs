// Installed beside the web UI server in the next candidate only. Deliberately
// does not open CentralTaskRepository or call legacy recovery on a GET.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolveRegisteredProject} from '../../infra/config/global/projectRegistry.js';
import {resolveStatePaths} from '../../core/execution/locations.js';
import {parseCentralTasks} from '../../infra/task/centralStateRepository.js';

export async function readFreshLaunchState(globalConfigDirectory,projectId){
 const project=await resolveRegisteredProject(globalConfigDirectory,projectId);
 const paths=resolveStatePaths(globalConfigDirectory,project.stateId);
 let raw,tasks=[];
 try{
  const stat=fs.lstatSync(paths.tasksFile);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1,'invalid task authority inode');
  raw=fs.readFileSync(paths.tasksFile);tasks=parseCentralTasks(JSON.parse(raw));
 }catch(error){if(error.code!=='ENOENT')throw error;}
 const result={schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',
  project:{id:project.id,stateId:project.stateId,locationId:project.locationId,projectDirectory:project.projectDirectory},
  tasks:tasks.map(task=>({taskId:task.taskId,task:task.task,workflow:task.workflow,status:task.status,
   worktree:task.worktree,autoPr:task.autoPr===true,draftPr:task.draftPr===true,runIds:task.runIds??[]}))};
 assert.deepEqual(await resolveRegisteredProject(globalConfigDirectory,projectId),project,'registration changed during observation');
 if(raw)assert.deepEqual(fs.readFileSync(paths.tasksFile),raw,'task authority changed during observation');
 else assert(!fs.existsSync(paths.tasksFile),'task authority appeared during observation');
 return result;
}
