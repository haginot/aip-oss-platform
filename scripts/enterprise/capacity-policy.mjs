// Historical receipts retain their original policy bytes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const MiB=1024**2,GiB=1024**3;
export const capacityPolicies=Object.freeze({
 1:Object.freeze({version:1,activeLimit:20*GiB,engineeringLimit:768*MiB,engineeringExportLimit:80*MiB,exportLimit:128*MiB}),
 2:Object.freeze({version:2,activeLimit:20*GiB,engineeringLimit:640*MiB,engineeringExportLimit:128*MiB,exportLimit:128*MiB})
});
export function capacityPolicyVersion(version){const p=capacityPolicies[version];assert(p,'unknown capacity policy');return p;}
export const capacityPolicyDigest=version=>createHash('sha256').update(JSON.stringify(capacityPolicyVersion(version))).digest('hex');
export const occurrenceEnvelope=Object.freeze({version:1,occurrences:236,producingGates:1,receipts:71,payloadBytes:128*MiB,
 sourceRuntimeBytes:8*GiB,providerLifetimeBytes:4*GiB,metadataLifetimeBytes:GiB,diagnosticLifetimeBytes:1.5*GiB,
 providerCalls:8,providerPublicBytes:16*MiB,minimumFreeBytes:128*MiB});
