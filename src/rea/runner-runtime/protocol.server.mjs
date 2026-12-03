import { createHash } from "node:crypto";

export const LIMITS = Object.freeze({
  manifestBytes: 8388608,
  files: 20000,
  directories: 20000,
  fileBytes: 8388608,
  totalBytes: 268435456,
  descriptorBytes: 8192,
  receiptBytes: 196608,
});
const digestPattern = /^[a-f0-9]{64}$/u;
/** @param {unknown} value @returns {Record<string, unknown>} */
function object(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new Error("invalid-object");
  return /** @type {Record<string, unknown>} */ (value);
}
/** @param {unknown} value @param {string[]} keys */
function shape(value, keys) {
  const row = object(value);
  if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key)))
    throw new Error("invalid-shape");
  return row;
}
/** @param {unknown} value @param {number} max */
function text(value, max = 256) {
  if (
    typeof value !== "string" ||
    !value.length ||
    Buffer.byteLength(value) > max ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error("invalid-string");
  return value;
}
/** @param {unknown} value @param {unknown} expected */
function equal(value, expected) {
  if (value !== expected) throw new Error("unexpected-value");
}
/** @param {unknown} value */
function digest(value) {
  if (typeof value !== "string" || !digestPattern.test(value)) throw new Error("invalid-digest");
  return value;
}
/** @param {unknown} value @param {number} max */
function integer(value, max) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new Error("invalid-integer");
  return value;
}
/** @param {unknown} value */
function relative(value) {
  const name = text(value, 1024);
  if (
    name.includes("\\") ||
    name.startsWith("/") ||
    name.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("invalid-path");
  return name;
}
/** @param {unknown} value */
function identity(value) {
  const row = shape(value, ["relativePath", "sha256", "cdhash", "teamId", "entitlementsSha256"]);
  relative(row.relativePath);
  digest(row.sha256);
  cdhash(row.cdhash);
  team(row.teamId);
  digest(row.entitlementsSha256);
  return row;
}
/** @param {unknown} value */
function cdhash(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{40}$/u.test(value))
    throw new Error("invalid-cdhash");
}
/** @param {unknown} value */
function team(value) {
  if (!/^[A-Za-z0-9]{1,64}$/u.test(text(value, 64))) throw new Error("invalid-team");
}
/** @param {string} source @param {number} start */
function stringEnd(source, start) {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i++] === '"') return i;
  }
  throw new Error("invalid-json");
}
/** Reject duplicate JSON keys as well as normal JSON syntax errors. @param {string} source */
function uniqueKeys(source) {
  /** @type {{keys:Set<string>, object:boolean}[]} */ const stack = [];
  let i = 0,
    containers = 0,
    keys = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === '"') {
      const start = i;
      i = stringEnd(source, i);
      let next = i;
      while (/\s/u.test(source[next] ?? "") && next < source.length) next++;
      if (source[next] === ":") {
        const current = stack.at(-1);
        if (!current?.object) throw new Error("invalid-json");
        if (i - start > 1026 || ++keys > 200000) throw new Error("json-complexity");
        const key = JSON.parse(source.slice(start, i));
        if (current.keys.has(key)) throw new Error("duplicate-key");
        current.keys.add(key);
      }
      continue;
    }
    if (c === "{" || c === "[") {
      if (stack.length >= 32 || ++containers > 100000) throw new Error("json-complexity");
      stack.push({ keys: new Set(), object: c === "{" });
    }
    if (c === "}" || c === "]") stack.pop();
    i++;
  }
}
/** @param {string|Buffer} bytes @param {number} cap */
function decode(bytes, cap) {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (data.length > cap || !data.length) throw new Error("invalid-size");
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  if (source.charCodeAt(0) === 0xfeff) throw new Error("invalid-json");
  uniqueKeys(source);
  return JSON.parse(source);
}
/** @param {unknown} value */
export function inventoryDigest(value) {
  if (!Array.isArray(value)) throw new Error("invalid-inventory");
  return createHash("sha256")
    .update(
      JSON.stringify(
        value.map((item) => {
          const r = shape(item, ["path", "bytes", "sha256"]);
          return { path: r.path, bytes: r.bytes, sha256: r.sha256 };
        }),
      ),
    )
    .digest("hex");
}
/** @param {unknown} value @param {unknown} digestValue */
function checkedInventory(value, digestValue) {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.files)
    throw new Error("invalid-inventory");
  let previous = "",
    total = 0;
  for (const item of value) {
    const row = shape(item, ["path", "bytes", "sha256"]),
      name = relative(row.path);
    if (
      Buffer.compare(Buffer.from(name), Buffer.from(previous)) <= 0 ||
      name.split("/").length > 16 ||
      !/^(?:base\/|overlay-v1\/|runner-v1\/|runtime-binding-v1\/|native\/darwin-arm64\/)/u.test(
        name,
      )
    )
      throw new Error("invalid-inventory");
    previous = name;
    total += integer(row.bytes, LIMITS.fileBytes);
    digest(row.sha256);
  }
  if (total > LIMITS.totalBytes) throw new Error("invalid-total");
  equal(digest(digestValue), inventoryDigest(value));
  return value;
}
/** @param {Record<string,unknown>} m @param {Record<string,unknown>[]} inventory */
function checkNative(m, inventory) {
  if (!Array.isArray(m.native) || m.native.length !== 2) throw new Error("invalid-native");
  for (const [index, item] of m.native.entries()) {
    const n = shape(item, [
      "role",
      "path",
      "unsignedSha256",
      "signedSha256",
      "cdhash",
      "teamId",
      "entitlementsSha256",
      "sourceTreeSha256",
      "buildMetadataSha256",
    ]);
    equal(n.role, index === 0 ? "identity" : "group");
    equal(
      n.path,
      index === 0 ? "native/darwin-arm64/observer" : "native/darwin-arm64/group-observer",
    );
    for (const [key, value] of Object.entries(n)) if (key.endsWith("Sha256")) digest(value);
    cdhash(n.cdhash);
    team(n.teamId);
    const row = inventory.find((r) => r.path === n.path);
    if (!row || row.sha256 !== n.signedSha256) throw new Error("native-inventory-mismatch");
  }
}
/** @param {string|Buffer} bytes */
export function parseManifest(bytes) {
  const m = shape(decode(bytes, LIMITS.manifestBytes), [
    "schemaVersion",
    "kind",
    "adapterVersion",
    "upstream",
    "platform",
    "inventory",
    "inventorySha256",
    "patches",
    "native",
    "runner",
    "helper",
    "framework",
    "signing",
  ]);
  equal(m.schemaVersion, 1);
  equal(m.kind, "openkals-rea-runtime");
  equal(m.adapterVersion, "owned-static-v1");
  const upstream = shape(m.upstream, [
    "name",
    "version",
    "archiveSha256",
    "lockSha256",
    "baseManifestSha256",
    "baseTreeSha256",
    "overlayManifestSha256",
    "overlayTreeSha256",
  ]);
  equal(upstream.name, "rea-agents");
  equal(upstream.version, "6.5.0");
  for (const [key, value] of Object.entries(upstream)) if (key.endsWith("Sha256")) digest(value);
  const platform = shape(m.platform, ["os", "arch", "minimumOS"]);
  equal(platform.os, "darwin");
  equal(platform.arch, "arm64");
  equal(platform.minimumOS, "12.0");
  const inventory = checkedInventory(m.inventory, m.inventorySha256);
  if (!Array.isArray(m.patches) || m.patches.length !== 4) throw new Error("invalid-patches");
  let patchPrevious = "";
  for (const item of m.patches) {
    const p = shape(item, ["path", "beforeSha256", "afterSha256"]);
    const name = relative(p.path);
    if (Buffer.compare(Buffer.from(name), Buffer.from(patchPrevious)) <= 0)
      throw new Error("invalid-patches");
    patchPrevious = name;
    digest(p.beforeSha256);
    digest(p.afterSha256);
  }
  checkNative(m, inventory);
  const runner = shape(m.runner, ["entry", "sourceInventorySha256", "protocolVersion"]);
  equal(runner.entry, "runner-v1/entry.mjs");
  equal(runner.protocolVersion, 1);
  digest(runner.sourceInventorySha256);
  if (!inventory.some((r) => r.path === runner.entry)) throw new Error("missing-entry");
  identity(m.helper);
  const framework = shape(m.framework, ["relativePath", "sha256", "cdhash", "teamId"]);
  equal(
    framework.relativePath,
    "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
  );
  digest(framework.sha256);
  cdhash(framework.cdhash);
  team(framework.teamId);
  const signing = shape(m.signing, ["policy", "sealPhase", "outerTeamId"]);
  equal(signing.policy, "rea-native-minimal-v1");
  equal(signing.sealPhase, "after-inner-before-outer");
  team(signing.outerTeamId);
  return m;
}
/** @param {unknown} value */
function owner(value) {
  const o = shape(value, ["installId", "hostId", "workspaceId"]);
  for (const v of Object.values(o)) text(v, 128);
  return o;
}
/** @param {unknown} value */
function uuid(value) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(text(value, 36))
  )
    throw new Error("invalid-uuid");
}
/** @param {Record<string,unknown>} d @param {number} now */
function lease(d, now) {
  const end = integer(d.endMonotonicMs, Number.MAX_SAFE_INTEGER),
    work = integer(d.workEndMonotonicMs, Number.MAX_SAFE_INTEGER);
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    end - now > 90000 ||
    work !== end - 10000 ||
    now >= work
  )
    throw new Error("invalid-deadline");
}
/** @param {string|Buffer} bytes @param {number} now */
export function parseDescriptor(bytes, now) {
  const d = shape(decode(bytes, LIMITS.descriptorBytes), [
    "schemaVersion",
    "kind",
    "jobId",
    "nonce",
    "owner",
    "snapshot",
    "resourceDigest",
    "endMonotonicMs",
    "workEndMonotonicMs",
    "policyVersion",
  ]);
  equal(d.schemaVersion, 1);
  equal(d.kind, "static-directory-v1");
  uuid(d.jobId);
  uuid(d.nonce);
  owner(d.owner);
  digest(d.resourceDigest);
  equal(d.policyVersion, "owned-static-v1");
  lease(d, now);
  const s = shape(d.snapshot, ["fileListDigest", "files", "totalBytes"]);
  digest(s.fileListDigest);
  integer(s.files, 256);
  integer(s.totalBytes, 16777216);
  return d;
}
/** @param {Record<string,unknown>} r */
function checkOriginals(r) {
  const originals = shape(r.originals, [
    "attempts",
    "returned",
    "rejectedBeforeSpawn",
    "ambiguous",
    "registered",
    "closed",
    "drained",
    "failed",
  ]);
  for (const value of Object.values(originals)) integer(value, 64);
  if (
    Number(originals.attempts) !==
      Number(originals.returned) +
        Number(originals.rejectedBeforeSpawn) +
        Number(originals.ambiguous) ||
    Number(originals.registered) > Number(originals.returned) ||
    Number(originals.closed) > Number(originals.registered) ||
    Number(originals.drained) > Number(originals.registered)
  )
    throw new Error("invalid-originals");
  if (
    r.result !== "cleanup_incomplete" &&
    (originals.ambiguous !== 0 ||
      originals.returned !== originals.registered ||
      originals.returned !== originals.closed ||
      originals.returned !== originals.drained ||
      originals.failed !== 0)
  )
    throw new Error("unclean-originals");
}
/** Structural receipt validation only; original close and trusted artifact verification are parent responsibilities. @param {string|Buffer} bytes @param {Record<string,unknown>} descriptor */
export function parseReceipt(bytes, descriptor) {
  const r = shape(decode(bytes, LIMITS.receiptBytes), [
    "schemaVersion",
    "kind",
    "jobId",
    "nonce",
    "owner",
    "snapshot",
    "resourceDigest",
    "endMonotonicMs",
    "workEndMonotonicMs",
    "result",
    "evidence",
    "report",
    "analysisJoined",
    "authorityClosed",
    "scopeClosed",
    "failure",
    "originals",
    "nativeFacts",
  ]);
  equal(r.schemaVersion, 1);
  equal(r.kind, "static-directory-final-v1");
  for (const key of ["jobId", "nonce", "resourceDigest", "endMonotonicMs", "workEndMonotonicMs"])
    equal(r[key], descriptor[key]);
  const actualOwner = owner(r.owner),
    expectedOwner = owner(descriptor.owner);
  for (const key of Object.keys(actualOwner)) equal(actualOwner[key], expectedOwner[key]);
  const s = shape(r.snapshot, ["fileListDigest", "files", "totalBytes"]);
  for (const key of Object.keys(s)) equal(s[key], object(descriptor.snapshot)[key]);
  if (!["ready", "partial", "error", "cancelled", "cleanup_incomplete"].includes(String(r.result)))
    throw new Error("invalid-result");
  for (const [key, cap] of [
    ["evidence", 2097152],
    ["report", 65536],
  ]) {
    const a = shape(r[String(key)], ["bytes", "sha256"]);
    integer(a.bytes, Number(cap));
    digest(a.sha256);
  }
  for (const key of ["analysisJoined", "authorityClosed", "scopeClosed"])
    if (typeof r[key] !== "boolean") throw new Error("invalid-boolean");
  if (
    r.result !== "cleanup_incomplete" &&
    (r.analysisJoined !== true || r.authorityClosed !== true || r.scopeClosed !== true)
  )
    throw new Error("unclean-result");
  const failure = shape(r.failure, ["phase", "code"]);
  if (
    !["startup", "input", "resource", "analysis", "cleanup", "complete"].includes(
      String(failure.phase),
    ) ||
    ![
      "none",
      "invalid_request",
      "cancelled",
      "deadline",
      "resource_mismatch",
      "analysis_failed",
      "cleanup_incomplete",
      "evidence_invalid",
    ].includes(String(failure.code))
  )
    throw new Error("invalid-failure");
  checkOriginals(r);
  if (!Array.isArray(r.nativeFacts) || r.nativeFacts.length > 32)
    throw new Error("invalid-native-facts");
  for (const item of r.nativeFacts) {
    const n = shape(item, ["operation", "status"]);
    if (
      !["identity", "exact-group", "empty-group"].includes(String(n.operation)) ||
      !["present", "absent", "exact", "empty", "refused"].includes(String(n.status))
    )
      throw new Error("invalid-native-fact");
  }
  return r;
}

/** Snapshot manifest encoding is separate from runtime-manifest byte digest. @param {unknown} rows */
export function snapshotFileListDigest(rows) {
  if (!Array.isArray(rows) || rows.length > 256) throw new Error("invalid-snapshot");
  let previous = "",
    total = 0;
  for (const item of rows) {
    const row = shape(item, ["path", "bytes", "sha256"]);
    const name = relative(row.path);
    if (
      Buffer.compare(Buffer.from(name), Buffer.from(previous)) <= 0 ||
      name.split("/").length > 16
    )
      throw new Error("invalid-snapshot");
    previous = name;
    total += integer(row.bytes, 2097152);
    digest(row.sha256);
  }
  if (total > 16777216) throw new Error("invalid-snapshot");
  return inventoryDigest(rows);
}
