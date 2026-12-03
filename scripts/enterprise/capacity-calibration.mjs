import assert from 'node:assert/strict';
import {hash} from './evidence.mjs';
import {calibrationSelector} from './calibration-proof.mjs';
import {calibrationSuites} from './retention-calibration.mjs';
import {readOperatorAuthority} from './operator-authority.mjs';

export function readCapacityCalibration(sourceRaw,selector,plan){
 assert.equal(arguments.length,3,'capacity calibration authority overrides forbidden');
 assert.deepEqual(selector,calibrationSelector,'capacity calibration must come from the terminal reviewed export');
 assert(Buffer.isBuffer(sourceRaw),'reviewed source manifest required');
 const authority=readOperatorAuthority(hash(sourceRaw));
 assert.deepEqual(authority.source.manifestRaw,sourceRaw,'capacity source differs from operator readback');
 const originalPlan=JSON.parse(authority.source.preparedFiles.get('work/enterprise/plan.json'));
 assert.deepEqual(calibrationSuites(plan),calibrationSuites(originalPlan),'B00 definitions require new calibration');
 assert(authority.calibration,'terminal reviewed calibration absent');
 return authority.calibration;
}
