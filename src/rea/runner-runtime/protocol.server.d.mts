export interface InventoryRow {
  path: string;
  bytes: number;
  sha256: string;
}
export interface CodeIdentity {
  relativePath: string;
  sha256: string;
  cdhash: string;
  teamId: string;
  entitlementsSha256: string;
}
export interface NativeIdentity {
  role: "identity" | "group";
  path: string;
  unsignedSha256: string;
  signedSha256: string;
  cdhash: string;
  teamId: string;
  entitlementsSha256: string;
  sourceTreeSha256: string;
  buildMetadataSha256: string;
}
export interface Manifest {
  schemaVersion: 1;
  kind: "openkals-rea-runtime";
  adapterVersion: "owned-static-v1";
  upstream: {
    name: "rea-agents";
    version: "6.5.0";
    archiveSha256: string;
    lockSha256: string;
    baseManifestSha256: string;
    baseTreeSha256: string;
    overlayManifestSha256: string;
    overlayTreeSha256: string;
  };
  platform: { os: "darwin"; arch: "arm64"; minimumOS: "12.0" };
  inventory: InventoryRow[];
  inventorySha256: string;
  patches: { path: string; beforeSha256: string; afterSha256: string }[];
  native: NativeIdentity[];
  runner: { entry: "runner-v1/entry.mjs"; sourceInventorySha256: string; protocolVersion: 1 };
  helper: CodeIdentity;
  framework: { relativePath: string; sha256: string; cdhash: string; teamId: string };
  signing: {
    policy: "rea-native-minimal-v1";
    sealPhase: "after-inner-before-outer";
    outerTeamId: string;
  };
}
export const LIMITS: Readonly<{
  manifestBytes: number;
  files: number;
  directories: number;
  fileBytes: number;
  totalBytes: number;
  descriptorBytes: number;
  receiptBytes: number;
}>;
export function inventoryDigest(value: unknown): string;
export function parseManifest(bytes: string | Buffer): Manifest;
export function parseDescriptor(bytes: string | Buffer, now: number): Record<string, unknown>;
export function parseReceipt(
  bytes: string | Buffer,
  descriptor: Record<string, unknown>,
): Record<string, unknown>;
export function snapshotFileListDigest(rows: unknown): string;
