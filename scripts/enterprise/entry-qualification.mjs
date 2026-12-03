import assert from 'node:assert/strict';
import {validateNativeQualification} from './native-qualification.mjs';
import {calibrationReferences,validateCalibrationProof} from './calibration-proof.mjs';
import {targetExecutionReferences,validateTargetExecution} from './target-execution.mjs';

// Both components are fixed by the same genuine terminal review. Keeping the
// native manifest intact preserves every original outcome and strict parser.
export function entryQualificationParts(value){
 assert([1,2].includes(value.schemaVersion));
 assert.equal(value.purpose,'FRESH_ENTRY_QUALIFICATION','current qualification must include calibration');
 assert.deepEqual(Object.keys(value).sort(),value.schemaVersion===2?['calibration','native','purpose','schemaVersion','targetExecution']:['calibration','native','purpose','schemaVersion']);
 calibrationReferences(value.calibration);
 if(value.schemaVersion===2)targetExecutionReferences(value.targetExecution);
 return value;
}
export function validateEntryQualification(value,manifest,plan,readSource,readProof,expectedHarness){
 entryQualificationParts(value);
 const native=validateNativeQualification(value.native,manifest,readSource,readProof,expectedHarness);
 const calibration=validateCalibrationProof(value.calibration,manifest,plan,readProof);
 return {native,calibration,...(value.schemaVersion===2?{targetExecution:validateTargetExecution(value.targetExecution,manifest,readProof)}:{})};
}
