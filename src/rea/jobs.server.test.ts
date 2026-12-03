import {
  mkdtemp,
  chmod,
  mkdir,
  readFile,
  writeFile,
  lstat,
  rm,
  realpath,
  rename,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  createReaJobStore,
  createOwnedReaJob,
  retainJobReadFiles,
  REA_PREREQUISITE_LABEL,
  type OwnedJobInput,
} from "./jobs.server";
async function fixture() {
  const home = await mkdtemp(path.join(await realpath(os.tmpdir()), "rea-store-owned-"));
  await chmod(home, 0o700);
  const host = {
    home,
    serverId: "host",
    pluginId: "software-factory",
    installationId: "software-factory",
    packagedRuntime: null,
  };
  const clock = { now: () => 1000, wait: async <T>(original: Promise<T>) => original };
  const input: OwnedJobInput = {
    kind: "prerequisite_verification",
    jobId: randomUUID(),
    requestId: randomUUID(),
    owner: { hostId: host.serverId, installId: host.installationId, workspaceId: "workspace" },
    cwd: "/owned/workspace",
    relativeDirectory: REA_PREREQUISITE_LABEL,
    originalEnd: 91000,
    workEnd: 81000,
    expectedResourceDigest: null,
    cancelled: () => false,
    onState: () => undefined,
  };
  const admission = {
    schemaVersion: 1,
    kind: input.kind,
    jobId: input.jobId,
    requestId: input.requestId,
    nonce: randomUUID(),
    owner: input.owner,
    cwd: input.cwd,
    relativeDirectory: input.relativeDirectory,
    originalEnd: input.originalEnd,
    workEnd: input.workEnd,
  };
  return { home, host, clock, input, admission, store: createReaJobStore(host, clock) };
}
test("exclusive private journals recover safe data but never manufacture runtime readiness", async () => {
  const f = await fixture();
  try {
    expect(await f.store.recover(81000)).toEqual({ jobs: [], quarantined: false });
    await f.store.create(f.input, f.admission);
    const job = {
      jobId: f.input.jobId,
      state: "verified" as const,
      cleanupComplete: true,
      code: null,
      report: null,
    };
    await f.store.terminal(f.input, job, "a".repeat(64));
    expect(await f.store.join(91000)).toBe(true);
    const root = f.store.jobRoot(f.input.jobId);
    expect((await lstat(root)).mode & 0o777).toBe(0o700);
    expect((await lstat(path.join(root, "terminal.json"))).mode & 0o777).toBe(0o600);
    expect((await lstat(path.join(root, "terminal.json"))).nlink).toBe(1);
    await expect(lstat(path.join(root, "terminal.stage"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const fresh = createReaJobStore(f.host, f.clock),
      recovered = await fresh.recover(81000);
    expect(recovered.quarantined).toBe(false);
    expect(recovered.jobs).toMatchObject([{ jobId: f.input.jobId, owner: f.input.owner, job }]);
    expect(await fresh.join(91000)).toBe(true);
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});
test("a nonterminal durable admission quarantines after restart without PID recovery", async () => {
  const f = await fixture();
  try {
    await f.store.create(f.input, f.admission);
    const recovered = await createReaJobStore(f.host, f.clock).recover(81000);
    expect(recovered.quarantined).toBe(true);
    expect(recovered.jobs[0].job).toMatchObject({
      state: "cleanup_incomplete",
      cleanupComplete: false,
      report: null,
    });
    expect(JSON.stringify(recovered)).not.toContain('"pid"');
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});
test("unfinished publication or sticky quarantine cannot be cleared by a clean terminal file", async () => {
  for (const marker of ["terminal.stage", "quarantine.json"]) {
    const f = await fixture();
    try {
      await f.store.create(f.input, f.admission);
      await f.store.terminal(
        f.input,
        {
          jobId: f.input.jobId,
          state: "verified",
          cleanupComplete: true,
          code: null,
          report: null,
        },
        "a".repeat(64),
      );
      await writeFile(path.join(f.store.jobRoot(f.input.jobId), marker), "{}", { mode: 0o600 });
      const recovered = await createReaJobStore(f.host, f.clock).recover(81000);
      expect(recovered.quarantined).toBe(true);
      expect(recovered.jobs[0].job?.state).toBe("cleanup_incomplete");
    } finally {
      await rm(f.home, { recursive: true, force: true });
    }
  }
});
test("a replaced owned directory is not adopted for a subsequent write", async () => {
  const f = await fixture();
  try {
    await f.store.create(f.input, f.admission);
    const root = f.store.jobRoot(f.input.jobId);
    await rename(root, `${root}-held`);
    await mkdir(root, { mode: 0o700 });
    await expect(
      f.store.write(f.input.jobId, "job.json", Buffer.from("{}"), 81000),
    ).rejects.toThrow();
    await expect(readFile(path.join(root, "job.json"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});
test("prelatched cancellation owns and closes durable admission but acquires no packaged runtime", async () => {
  const f = await fixture();
  try {
    const owned = createOwnedReaJob(
      f.host,
      { ...f.input, cancelled: () => true },
      f.clock,
      f.store,
    );
    await owned.admitted;
    expect(await owned.scope.completion).toMatchObject({
      admitted: true,
      resourceDigest: null,
      job: { state: "cancelled", cleanupComplete: true, code: "cancelled" },
    });
    expect(await owned.scope.dispose(91000)).toEqual({ cleaned: true });
    await expect(
      lstat(path.join(f.store.jobRoot(f.input.jobId), "job.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(f.store.receipt()).toMatchObject({ pendingIO: 0, openFD: 0, uncertain: false });
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});

test("FD-owning read original and receiver survive a rejected wait view until actual settlement", async () => {
  const { Operations } = await import("./runtime.server");
  const io = new Operations();
  let resolve!: (bytes: Buffer) => void;
  const original = new Promise<Buffer>((r) => {
    resolve = r;
  });
  const source = {
    read() {
      expect(this).toBe(source);
      return original;
    },
    directory: async () => undefined,
    list: async () => [],
  };
  const reader = retainJobReadFiles(
    {
      now: () => 1000,
      wait: async () => {
        throw Error("view-expired");
      },
    },
    io,
    source,
  );
  const returned = reader.read("/owned/file", 32, 81000);
  expect(returned).toBe(original);
  await expect(
    io.bounded(
      {
        now: () => 1000,
        wait: async () => {
          throw Error("view-expired");
        },
      },
      returned,
      81000,
    ),
  ).rejects.toThrow("view-expired");
  expect(io.pending.has(original)).toBe(true);
  resolve(Buffer.from("owned"));
  await original;
  await Promise.resolve();
  expect(io.pending.size).toBe(0);
});
test("unknown original FD close remains sticky after rejection and expiry admits no read", async () => {
  const { Operations, UncertainIO } = await import("./runtime.server");
  const io = new Operations();
  let calls = 0;
  const source = {
    read: async () => {
      calls++;
      throw new UncertainIO();
    },
    directory: async () => undefined,
    list: async () => [],
  };
  const reader = retainJobReadFiles({ now: () => 1000, wait: async (p) => p }, io, source);
  await expect(reader.read("/owned/file", 32, 81000)).rejects.toBeInstanceOf(UncertainIO);
  expect(io.uncertain).toBe(true);
  expect(io.pending.size).toBe(0);
  const expired = retainJobReadFiles(
    { now: () => 81000, wait: async (p) => p },
    new Operations(),
    source,
  );
  expect(() => expired.read("/owned/file", 32, 81000)).toThrow();
  expect(calls).toBe(1);
});

test("cancellation after the untrusted manifest hint prevents descriptor and bootstrap acquisition", async () => {
  const f = await fixture();
  let cancelled = false;
  try {
    const resourcesPath = path.join(f.home, "Untrusted.app/Contents/Resources");
    await mkdir(path.join(resourcesPath, "rea"), { recursive: true });
    await writeFile(path.join(resourcesPath, "rea/runtime-manifest.json"), "{}");
    const host = {
      ...f.host,
      packagedRuntime: {
        resourcesPath,
        nodeExecPath: path.join(f.home, "Untrusted.app/Contents/Frameworks/untrusted"),
      },
    };
    const store = {
      ...f.store,
      readHint: async (file: string, end: number) => {
        const bytes = await f.store.readHint(file, end);
        cancelled = true;
        return bytes;
      },
    };
    const owned = createOwnedReaJob(
      host,
      { ...f.input, cancelled: () => cancelled },
      f.clock,
      store,
    );
    await owned.admitted;
    expect(await owned.scope.completion).toMatchObject({
      admitted: true,
      resourceDigest: null,
      job: { state: "cancelled", cleanupComplete: true },
    });
    await expect(
      lstat(path.join(f.store.jobRoot(f.input.jobId), "job.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await owned.scope.dispose(91000)).toEqual({ cleaned: true });
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});
