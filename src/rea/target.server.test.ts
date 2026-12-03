import {
  mkdtemp,
  mkdir,
  writeFile,
  chmod,
  stat,
  readFile,
  rm,
  realpath,
  open,
  rename,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { expect, test, vi } from "vitest";
import { createDirectorySnapshot, type SourceHandle } from "./target.server";
import { snapshotFileListDigest } from "./runner-runtime/protocol.server.mjs";
async function fixture() {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), "rea-snapshot-owned-"));
  const workspaceRoot = path.join(root, "workspace"),
    jobDirectory = path.join(root, "job");
  await mkdir(workspaceRoot, { mode: 0o700 });
  await mkdir(jobDirectory, { mode: 0o700 });
  await mkdir(path.join(workspaceRoot, "src"), { mode: 0o700 });
  await writeFile(path.join(workspaceRoot, "src/main.js"), "const value = 1;\n");
  return {
    root,
    jobDirectory,
    input: {
      workspaceId: "workspace",
      workspaceRoot,
      jobDirectory,
      relativeDirectory: "src",
      originalEnd: 91000,
      workEnd: 81000,
    },
    clock: { now: () => 1000, wait: async <T>(original: Promise<T>) => original },
  };
}
test("real capture uses one canonical protocol snapshot with immutable files and directory", async () => {
  const f = await fixture();
  try {
    const scope = createDirectorySnapshot(f.input, f.clock, () => false);
    const result = await scope.completion;
    expect(result.files.map((row) => row.path)).toEqual(["main.js"]);
    expect(result.source.snapshotDigest).toBe(snapshotFileListDigest(result.files));
    expect(
      JSON.parse(await readFile(path.join(f.jobDirectory, "snapshot-manifest.json"), "utf8")),
    ).toEqual(result.files);
    expect((await stat(result.inputDirectory)).mode & 0o777).toBe(0o500);
    expect((await stat(path.join(result.inputDirectory, "main.js"))).mode & 0o777).toBe(0o400);
    expect(await scope.join(91000)).toMatchObject({ joined: true, pendingIO: 0, openFD: 0 });
  } finally {
    await chmod(path.join(f.jobDirectory, "snapshot"), 0o700).catch(() => undefined);
    await rm(f.root, { recursive: true, force: true });
  }
});
test("prelatched cancellation admits no source handle or destination snapshot", async () => {
  const f = await fixture(),
    openSource = vi.fn();
  try {
    const scope = createDirectorySnapshot(f.input, f.clock, () => true, { openSource });
    await expect(scope.completion).rejects.toThrow();
    expect(openSource).not.toHaveBeenCalled();
    expect(await scope.join(91000)).toMatchObject({ joined: true, openFD: 0 });
    await expect(stat(path.join(f.jobDirectory, "snapshot"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
test("failed original close is retained once and prevents clean capture join", async () => {
  const f = await fixture();
  let native: Awaited<ReturnType<typeof open>> | undefined;
  const close = vi.fn(async () => {
    throw Error("close-refused");
  });
  try {
    const scope = createDirectorySnapshot(f.input, f.clock, () => false, {
      openSource: async (file): Promise<SourceHandle> => {
        native = await open(file, "r");
        return { stat: () => native!.stat(), read: async () => native!.readFile(), close };
      },
    });
    await expect(scope.completion).rejects.toThrow();
    expect(await scope.join(91000)).toMatchObject({ joined: false, openFD: 1 });
    expect(close).toHaveBeenCalledTimes(1);
    expect(scope.receipt().uncertain).toBe(true);
  } finally {
    await native?.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
test("reserved source names are refused without deleting the durable job", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.input.workspaceRoot, "src/.env"), "fixture-only");
    const scope = createDirectorySnapshot(f.input, f.clock, () => false);
    await expect(scope.completion).rejects.toMatchObject({ code: "invalid_target" });
    expect(await scope.join(91000)).toMatchObject({ joined: true });
    expect((await stat(f.jobDirectory)).isDirectory()).toBe(true);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

for (const replacement of ["symlink", "directory"] as const) {
  test(`source read cannot redirect a snapshot write through a replaced ${replacement}`, async () => {
    const f = await fixture();
    const destination = path.join(f.jobDirectory, "snapshot");
    const outside = path.join(f.root, "outside");
    await mkdir(outside, { mode: 0o700 });
    let swapped = false;
    try {
      const scope = createDirectorySnapshot(f.input, f.clock, () => false, {
        openSource: async (file) => {
          const fd = await open(file, "r");
          return {
            stat: () => fd.stat(),
            close: () => fd.close(),
            read: async () => {
              if (!swapped) {
                swapped = true;
                await rename(destination, destination + ".original");
                if (replacement === "symlink") await symlink(outside, destination);
                else await mkdir(destination, { mode: 0o700 });
              }
              return fd.readFile();
            },
          };
        },
      });
      await expect(scope.completion).rejects.toThrow();
      expect(await scope.join(91000)).toMatchObject({ joined: true, openFD: 0 });
      await expect(stat(path.join(outside, "main.js"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(path.join(destination, "main.js"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await chmod(destination, 0o700).catch(() => undefined);
      await chmod(outside, 0o700).catch(() => undefined);
      await rm(f.root, { recursive: true, force: true });
    }
  });
}
