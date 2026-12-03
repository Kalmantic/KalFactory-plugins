import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import {
  createFileHostBrowserEvidenceStore,
  type HostBrowserEvidenceIdentity,
} from "./host-browser-evidence-store.server";
import {
  hostBrowserRequestDigest,
  type HostBrowserRequestV1,
} from "./host-browser-verification.shared";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("host browser evidence store", () => {
  test("persists absolute host-owned evidence and validates every byte", async () => {
    const repoRoot = await temporary("host-evidence-repo-");
    const root = await temporary("host-evidence-state-");
    const store = createFileHostBrowserEvidenceStore({ root });
    const stored = await store.persist({
      identity: identity(repoRoot),
      request: REQUEST,
      draft: receiptDraft(),
    });

    expect(path.isAbsolute(stored.evidence.receipt.path)).toBe(true);
    expect(stored.evidence.receipt.path.startsWith(`${await realpath(root)}${path.sep}`)).toBe(
      true,
    );
    expect(stored.receipt.scenarios[0]!.screenshot?.path).toBe(
      stored.evidence.screenshots[0]!.path,
    );
    await expect(store.load(identity(repoRoot))).resolves.toEqual(stored);
    await expect(store.validate(stored.evidence)).resolves.toBe(true);
    await expect(readFile(path.join(repoRoot, ".openfactory", "artifacts"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    await writeFile(stored.evidence.screenshots[0]!.path, Buffer.from("changed"));
    await expect(store.validate(stored.evidence)).resolves.toBe(false);
    await expect(store.load(identity(repoRoot))).resolves.toBeNull();
  });

  test("rejects a state root inside the agent worktree without creating it", async () => {
    const repoRoot = await temporary("host-evidence-inside-");
    const root = path.join(repoRoot, "evidence");
    const store = createFileHostBrowserEvidenceStore({ root });

    await expect(
      store.persist({ identity: identity(repoRoot), request: REQUEST, draft: receiptDraft() }),
    ).rejects.toThrow("cannot be inside");
    await expect(readFile(root)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("rejects symlinked state descendants", async () => {
    const repoRoot = await temporary("host-evidence-symlink-repo-");
    const stateRoot = await temporary("host-evidence-symlink-state-");
    const outside = await temporary("host-evidence-symlink-outside-");
    await mkdir(path.join(stateRoot, "factory-host-evidence"));
    await symlink(outside, path.join(stateRoot, "factory-host-evidence", "v1"));
    const store = createFileHostBrowserEvidenceStore({ stateRoot });

    await expect(
      store.persist({ identity: identity(repoRoot), request: REQUEST, draft: receiptDraft() }),
    ).rejects.toThrow("symlink");
  });

  test("rejects an existing symlink at an evidence file target", async () => {
    const repoRoot = await temporary("host-evidence-file-repo-");
    const root = await temporary("host-evidence-file-state-");
    const store = createFileHostBrowserEvidenceStore({ root });
    const stored = await store.persist({
      identity: identity(repoRoot),
      request: REQUEST,
      draft: receiptDraft(),
    });
    const outside = path.join(root, "outside.json");
    await writeFile(outside, "unchanged");
    await rm(stored.evidence.request.path);
    await symlink(outside, stored.evidence.request.path);

    await expect(
      store.persist({ identity: identity(repoRoot), request: REQUEST, draft: receiptDraft() }),
    ).rejects.toThrow("symlink");
    await expect(readFile(outside, "utf8")).resolves.toBe("unchanged");
  });

  test("uses different evidence identities for different requirement provenance digests", async () => {
    const repoRoot = await temporary("host-evidence-provenance-repo-");
    const root = await temporary("host-evidence-provenance-state-");
    const store = createFileHostBrowserEvidenceStore({ root });
    const firstDigest = "1".repeat(64);
    const secondDigest = "2".repeat(64);
    const first = await store.persist({
      identity: identity(repoRoot, firstDigest),
      request: REQUEST,
      draft: receiptDraft(firstDigest),
    });
    const second = await store.persist({
      identity: identity(repoRoot, secondDigest),
      request: REQUEST,
      draft: receiptDraft(secondDigest),
    });

    expect(first.evidence.storeKey).not.toBe(second.evidence.storeKey);
    await expect(store.load(identity(repoRoot, firstDigest))).resolves.toEqual(first);
    await expect(store.load(identity(repoRoot, secondDigest))).resolves.toEqual(second);
    await expect(
      store.persist({
        identity: identity(repoRoot, firstDigest),
        request: REQUEST,
        draft: receiptDraft(secondDigest),
      }),
    ).rejects.toThrow(/provenance/i);
  });
});

const REQUEST: HostBrowserRequestV1 = {
  schemaVersion: 1,
  kind: "host_browser_request",
  scenarios: [
    {
      id: "wide",
      outcomeId: "save-item",
      title: "Wide scenario",
      viewport: "wide",
      steps: [{ action: "expect_visible", target: { by: "test_id", value: "app" } }],
    },
    {
      id: "compact",
      outcomeId: "save-item",
      title: "Compact scenario",
      viewport: "compact",
      steps: [{ action: "expect_visible", target: { by: "test_id", value: "app" } }],
    },
  ],
};

function identity(repoRoot: string, provenanceDigest?: string): HostBrowserEvidenceIdentity {
  return {
    repoRoot,
    cwd: repoRoot,
    factoryId: "factory_test",
    stationId: "checker",
    captureDigest: "a".repeat(40),
    requestDigest: hostBrowserRequestDigest(REQUEST),
    ...(provenanceDigest ? { provenanceDigest } : {}),
  };
}

function receiptDraft(provenanceDigest?: string) {
  const widePng = validPng(1280, 800);
  const compactPng = validPng(390, 844);
  return {
    value: {
      schemaVersion: 1 as const,
      kind: "host_browser_receipt" as const,
      factoryId: "factory_test",
      stationId: "checker",
      captureDigest: "a".repeat(40),
      requestDigest: hostBrowserRequestDigest(REQUEST),
      runner: "chrome-cdp" as const,
      status: "passed" as const,
      start: { command: ["npm", "start"], readyPath: "/", httpStatus: 200 },
      scenarios: [
        {
          id: "wide",
          outcomeId: "save-item",
          viewport: { width: 1280, height: 800 },
          status: "passed" as const,
          observations: [{ step: 0, passed: true, detail: "Visible" }],
        },
        {
          id: "compact",
          outcomeId: "save-item",
          viewport: { width: 390, height: 844 },
          status: "passed" as const,
          observations: [{ step: 0, passed: true, detail: "Visible" }],
        },
      ],
      artifactUnchanged: true,
      findings: [],
      ...(provenanceDigest
        ? {
            appBaseline: {
              profile: "app-maker-checker.v1" as const,
              status: "passed" as const,
              tests: {
                status: "passed" as const,
                command: ["npm", "test"] as ["npm", "test"],
                detail: "Tests passed.",
              },
              docs: {
                status: "passed" as const,
                paths: ["docs/design.md"],
                findings: [],
                provenanceDigest,
              },
              productLook: { status: "passed" as const, detail: "Product look passed." },
            },
          }
        : {}),
    },
    screenshots: [
      { scenarioId: "wide", width: 1280, height: 800, png: widePng },
      { scenarioId: "compact", width: 390, height: 844, png: compactPng },
    ],
  };
}

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function validPng(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height, 255);
  for (let row = 0; row < height; row += 1) rows[row * (width * 4 + 1)] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return result;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
