import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";

const root = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, root));
const archive = JSON.parse(read("packages/dev-takt/provenance.json")).developmentArchive;
const {packages} = JSON.parse(read("package-lock.json"));
const entry = packages["node_modules/takt"];

function verifyIntegrity(bytes) {
  const digest = createHash("sha512").update(bytes).digest("base64");
  assert.equal(`sha512-${digest}`, entry.integrity, "TAKT archive integrity mismatch");
}

test("the development lock selects the authenticated local TAKT archive", () => {
  const local = Object.keys(packages).filter(path => packages[path].resolved?.startsWith("file:"));
  assert.deepEqual(local, ["node_modules/takt"]);
  assert.equal(entry.dev, true);
  assert.equal(entry.version, "0.76.1");
  assert.equal(JSON.parse(read("package.json")).devDependencies.takt, entry.version);
  assert.equal(entry.resolved, `file:${archive.path}`);
  assert.equal(entry.integrity, archive.integrity);
  const bytes = read(archive.path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), archive.sha256);
  verifyIntegrity(bytes);
});

test("the lock rejects a one-byte change to the distribution", () => {
  const bytes = read(archive.path);
  verifyIntegrity(bytes);
  bytes[0] ^= 1;
  assert.throws(() => verifyIntegrity(bytes), /TAKT archive integrity mismatch/);
});
