import { createHash } from "node:crypto";
import { inventoryDigest } from "./runner-runtime/protocol.server.mjs";
export const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export function fixture() {
  const digest = hash("fixed"),
    teamId = "TEAM123",
    cdhash = "a".repeat(40);
  const files = {
    "base/manifest.json": "base",
    "base/package-lock.json": "lock",
    "base/index.js": "original",
    "overlay-v1/runtime/manifest.json": "base",
    "overlay-v1/runtime/package-lock.json": "lock",
    "overlay-v1/runtime/index.js": "patched",
    "overlay-v1/manifest.json": "overlay",
    "runner-v1/entry.mjs": "entry",
    "native/darwin-arm64/observer": "identity",
    "native/darwin-arm64/group-observer": "group",
  };
  const inventory = Object.entries(files)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, data]) => ({ path, bytes: Buffer.byteLength(data), sha256: hash(data) }));
  const tree = (prefix: string) =>
    inventoryDigest(
      inventory
        .filter((row) => row.path.startsWith(prefix))
        .map((row) => ({
          path: row.path.slice(prefix.length),
          bytes: row.bytes,
          sha256: row.sha256,
        })),
    );
  const upstream = {
    name: "rea-agents",
    version: "6.5.0",
    archiveSha256: digest,
    lockSha256: hash(files["base/package-lock.json"]),
    baseManifestSha256: hash(files["base/manifest.json"]),
    baseTreeSha256: tree("base/"),
    overlayManifestSha256: hash(files["overlay-v1/manifest.json"]),
    overlayTreeSha256: tree("overlay-v1/runtime/"),
  };
  const patches = ["a", "b", "c", "d"].map((path) => ({
    path,
    beforeSha256: digest,
    afterSha256: digest,
  }));
  const native = ["identity", "group"].map((role, index) => ({
    role,
    path: index === 0 ? "native/darwin-arm64/observer" : "native/darwin-arm64/group-observer",
    unsignedSha256: digest,
    signedSha256: hash(index === 0 ? "identity" : "group"),
    cdhash,
    teamId,
    entitlementsSha256: digest,
    sourceTreeSha256: digest,
    buildMetadataSha256: digest,
  }));
  const manifest = {
    schemaVersion: 1,
    kind: "openkals-rea-runtime",
    adapterVersion: "owned-static-v1",
    upstream,
    platform: { os: "darwin", arch: "arm64", minimumOS: "12.0" },
    inventory,
    inventorySha256: inventoryDigest(inventory),
    patches,
    native,
    runner: {
      entry: "runner-v1/entry.mjs",
      sourceInventorySha256: tree("runner-v1/"),
      protocolVersion: 1,
    },
    helper: {
      relativePath: "Frameworks/App Helper.app/Contents/MacOS/App Helper",
      sha256: hash("helper"),
      cdhash,
      teamId,
      entitlementsSha256: digest,
    },
    framework: {
      relativePath: "Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
      sha256: hash("framework"),
      cdhash,
      teamId,
    },
    signing: {
      policy: "rea-native-minimal-v1",
      sealPhase: "after-inner-before-outer",
      outerTeamId: teamId,
    },
  };
  const descriptor = {
    schemaVersion: 1,
    kind: "static-directory-v1",
    jobId: "12345678-1234-4123-8123-123456789abc",
    nonce: "abcdefab-1234-4123-8123-123456789abc",
    owner: { installId: "install", hostId: "host", workspaceId: "workspace" },
    snapshot: { fileListDigest: digest, files: 1, totalBytes: 10 },
    resourceDigest: hash(JSON.stringify(manifest)),
    endMonotonicMs: 91000,
    workEndMonotonicMs: 81000,
    policyVersion: "owned-static-v1",
  };
  const receipt = {
    schemaVersion: 1,
    kind: "static-directory-final-v1",
    jobId: descriptor.jobId,
    nonce: descriptor.nonce,
    owner: descriptor.owner,
    snapshot: descriptor.snapshot,
    resourceDigest: descriptor.resourceDigest,
    endMonotonicMs: descriptor.endMonotonicMs,
    workEndMonotonicMs: descriptor.workEndMonotonicMs,
    result: "ready",
    evidence: { bytes: 10, sha256: digest },
    report: { bytes: 10, sha256: digest },
    analysisJoined: true,
    authorityClosed: true,
    scopeClosed: true,
    failure: { phase: "complete", code: "none" },
    originals: {
      attempts: 1,
      returned: 1,
      rejectedBeforeSpawn: 0,
      ambiguous: 0,
      registered: 1,
      closed: 1,
      drained: 1,
      failed: 0,
    },
    nativeFacts: [],
  };
  return { manifest, files, descriptor, receipt };
}
