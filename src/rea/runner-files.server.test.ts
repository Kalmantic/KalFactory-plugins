import { mkdtemp, writeFile, chmod, link, symlink, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createStableReadFiles, createIntentAuthority, decodeJSON } from "./runner-files.server";
import { createRuntimeAuthority } from "./runtime.server";
test("owned stable FD reads full EOF and rejects size, symlink, hardlink, nonprivate and mutable-readonly inputs", async () => {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), "rea-parent-files-"));
  await chmod(root, 0o700);
  const reader = createStableReadFiles({
    uid: process.getuid!(),
    now: () => 1000,
    wait: async (promise) => promise,
  });
  const file = path.join(root, "owned");
  await writeFile(file, "owned", { mode: 0o600 });
  try {
    expect((await reader.read(file, 5, 91000))?.toString()).toBe("owned");
    await expect(reader.read(file, 4, 91000)).rejects.toThrow();
    await symlink(file, path.join(root, "symlink"));
    await expect(reader.read(path.join(root, "symlink"), 5, 91000)).rejects.toThrow();
    await link(file, path.join(root, "hardlink"));
    await expect(reader.read(file, 5, 91000)).rejects.toThrow();
    await rm(path.join(root, "hardlink"));
    await chmod(file, 0o644);
    await expect(reader.read(file, 5, 91000)).rejects.toThrow();
    await chmod(file, 0o600);
    await expect(reader.read(file, 5, 91000, true)).rejects.toThrow();
    await chmod(file, 0o400);
    expect((await reader.read(file, 5, 91000, true))?.toString()).toBe("owned");
    await chmod(file, 0o444);
    expect((await reader.read(file, 5, 91000, true))?.toString()).toBe("owned");
    expect(await reader.read(path.join(root, "absent"), 5, 91000)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("unsettled admitted original IO has no brand, is retained and permanently quarantines adapter preparation", async () => {
  const verify = vi.fn(() => ({ originalEnd: 91000, completion: new Promise<null>(() => {}) }));
  const authority = createIntentAuthority({
    now: () => 1000,
    wait: async () => {
      throw Error("PRIVATE_SENTINEL");
    },
    verifyAdmittedIntent: verify,
    readFiles: { read: async () => null, directory: async () => undefined, list: async () => [] },
  });
  const first = await authority.prepareIntent({});
  expect(first).toEqual({
    ok: false,
    code: "intent_cleanup_incomplete",
    acquisition: "unknown",
    quarantined: true,
    retryAllowed: false,
  });
  expect(authority.lookup({})).toBeNull();
  expect(await authority.prepareIntent({})).toEqual(first);
  expect(verify).toHaveBeenCalledTimes(1);
  expect(authority.hasQuarantine()).toBe(true);
  expect(JSON.stringify(first)).not.toContain("PRIVATE_SENTINEL");
});
test("runtime throwing verifier never leaks error or manufactures a brand", async () => {
  const authority = createRuntimeAuthority({
    now: () => 1000,
    wait: async (promise) => promise,
    resolveVerifiedRuntime: () => {
      throw Error("PRIVATE_SENTINEL");
    },
  });
  const result = await authority.resolveRuntime();
  expect(result).toEqual({ ok: false, code: "runtime_invalid", retryAllowed: false });
  expect(authority.lookup({})).toBeNull();
  expect(JSON.stringify(result)).not.toContain("PRIVATE_SENTINEL");
});
test("parent bounded JSON rejects duplicate parameter keys, BOM, invalid UTF8, deep and truncated objects", () => {
  for (const bytes of [
    Buffer.from('{"a":1,"a":2}'),
    Buffer.from("\ufeff{}"),
    Buffer.from([255]),
    Buffer.from("[".repeat(33) + "0" + "]".repeat(33)),
    Buffer.from('{"a":'),
  ])
    expect(() => decodeJSON(bytes, 2097152)).toThrow();
});

test("original operation wait refuses already expired values and late settlement after scheduling delay", async () => {
  const { Operations } = await import("./runtime.server");
  let now = 91000;
  const waited = vi.fn();
  const wait = async <T>(value: Promise<T>): Promise<T> => {
    waited();
    return value;
  };
  const io = new Operations();
  await expect(
    io.bounded({ now: () => now, wait }, Promise.resolve("already-settled"), 91000),
  ).rejects.toThrow();
  expect(waited).not.toHaveBeenCalled();
  now = 1000;
  await expect(
    io.bounded(
      {
        now: () => now,
        wait: async <T>(value: Promise<T>) => {
          const result = await value;
          now = 91000;
          return result;
        },
      },
      Promise.resolve("late"),
      91000,
    ),
  ).rejects.toThrow();
  const call = vi.fn(async () => true);
  expect(() => io.invoke({ now: () => now, wait }, 91000, call)).toThrow();
  expect(call).not.toHaveBeenCalled();
});

test("canonical future private intent accepts actual readonly tree and private mutable descriptor without target recapture", async () => {
  const { fixture } = await import("./runner-test-fixtures.server");
  const { sha256 } = await import("./runtime.server");
  const { snapshotFileListDigest } = await import("./runner-runtime/protocol.server.mjs");
  const { mkdir } = await import("node:fs/promises");
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), "rea-canonical-intent-"));
  await chmod(root, 0o700);
  const target = Buffer.from("const a=1;");
  const rows = [{ path: "main.js", bytes: target.length, sha256: sha256(target) }];
  const base = fixture();
  const descriptor = {
    ...base.descriptor,
    snapshot: { fileListDigest: snapshotFileListDigest(rows), files: 1, totalBytes: target.length },
  };
  const descriptorBytes = Buffer.from(JSON.stringify(descriptor));
  try {
    await writeFile(path.join(root, "job.json"), descriptorBytes, { mode: 0o600 });
    await writeFile(path.join(root, "snapshot-manifest.json"), JSON.stringify(rows), {
      mode: 0o400,
    });
    await mkdir(path.join(root, "snapshot"), { mode: 0o700 });
    await writeFile(path.join(root, "snapshot/main.js"), target, { mode: 0o444 });
    await chmod(path.join(root, "snapshot"), 0o500);
    const clock = { now: () => 1000, wait: async <T>(promise: Promise<T>): Promise<T> => promise };
    const authority = createIntentAuthority({
      ...clock,
      readFiles: createStableReadFiles({ ...clock, uid: process.getuid!() }),
      verifyAdmittedIntent: () => ({
        originalEnd: 91000,
        completion: Promise.resolve({
          jobRoot: root,
          descriptorBytes,
          owner: descriptor.owner,
          consent: true as const,
          source: {
            workspaceId: "workspace",
            label: "owned",
            snapshotDigest: descriptor.snapshot.fileListDigest,
            fileCount: 1,
            bytes: target.length,
          },
        }),
      }),
    });
    const result = await authority.prepareIntent({});
    expect(result.ok).toBe(true);
    if (result.ok) expect(authority.lookup(result.intent)?.jobRoot).toBe(root);
  } finally {
    await chmod(path.join(root, "snapshot"), 0o700).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
