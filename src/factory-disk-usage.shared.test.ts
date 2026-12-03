import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  factoryDiskCategory,
  measureFactoryDisk,
  summarizeFactoryDisk,
} from "./factory-disk-usage.shared";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "factory-disk-"));
  roots.push(root);
  return root;
}

describe("factoryDiskCategory", () => {
  it("separates product files, worktrees, evidence, and other Factory data", () => {
    expect(factoryDiskCategory("src/app.ts")).toBe("product");
    expect(factoryDiskCategory(".openfactory/worktrees/pr-1/file")).toBe("worktree");
    expect(factoryDiskCategory("test-evidence/wide.png")).toBe("evidence");
    expect(factoryDiskCategory(".openfactory/intent-contract.v1.json")).toBe("other");
  });
});

describe("measureFactoryDisk", () => {
  it("does not follow a symlink out of the Factory root", async () => {
    const root = await tempDir();
    const outside = await tempDir();
    await writeFile(path.join(outside, "secret.bin"), Buffer.alloc(50_000, 1));
    await writeFile(path.join(root, "readme.txt"), "hello");
    await symlink(outside, path.join(root, "outside-link"));
    const usage = await measureFactoryDisk(root);
    expect(usage.state).toBe("ready");
    expect(usage.estimate).toBe(false);
    expect(usage.productBytes).toBeLessThan(10_000);
    expect(usage.totalBytes).toBe(usage.productBytes);
  });

  it("stops when the measurement is cancelled", async () => {
    const root = await tempDir();
    await writeFile(path.join(root, "readme.txt"), "hello");
    const controller = new AbortController();
    controller.abort();
    const usage = await measureFactoryDisk(root, controller.signal);
    expect(usage.state).toBe("cancelled");
    expect(usage.estimate).toBe(true);
  });

  it("reports an unreadable root as unavailable", async () => {
    const usage = await measureFactoryDisk(path.join(tmpdir(), "factory-disk-missing"));
    expect(usage.state).toBe("unavailable");
    expect(usage.totalBytes).toBeNull();
  });
});

describe("summarizeFactoryDisk", () => {
  it("keeps known categories when one category cannot be read", () => {
    const usage = summarizeFactoryDisk({
      bytes: { product: 40, worktree: 0, evidence: 0, other: 10 },
      unreadable: new Set(["evidence"]),
      cancelled: false,
      unavailable: false,
    });
    expect(usage.state).toBe("incomplete");
    expect(usage.productBytes).toBe(40);
    expect(usage.evidenceBytes).toBeNull();
    expect(usage.totalBytes).toBeNull();
    expect(usage.estimate).toBe(true);
  });
});
