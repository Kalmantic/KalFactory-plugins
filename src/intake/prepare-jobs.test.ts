import { withFactoryRequestAccess } from "../factory-request-access.server";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, mkdir, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import { expect, test, vi } from "vitest";
import {
  FactoryIntakePrepareV2InputSchema,
  type FactoryIntakePrepareV2Input,
  type FactoryIntakeResult,
} from "./contracts.shared";
import { createIntakePreparationJobs, readPreparationRegistry } from "./prepare-jobs.server";
import { tryPrepareLease } from "./prepare-lease.server";

const host = {} as openKalsApi;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const OWNER_A = digest("selected-host-a");
const OWNER_B = digest("selected-host-b");
async function fixture() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-preparation-job-"));
  execFileSync("git", ["init", "-q", cwd]);
  const input: FactoryIntakePrepareV2Input = {
    requestId: "first-request",
    title: "PR #40",
    project: {
      kind: "pull_request",
      cwd,
      projectId: "project",
      pullRequest: { number: 40, title: "Test PR", url: "https://github.com/example/repo/pull/40" },
    },
    workflow: { kind: "catalog", templateId: "pull-request-template.v1", revision: 1 },
  };
  return { cwd, input, close: () => rm(cwd, { recursive: true, force: true }) };
}
const success = (): FactoryIntakeResult => ({
  ok: true,
  code: null,
  message: null,
  workspaceId: "wks",
  cwd: "/synthetic/worktree",
  name: "test",
  intake: null,
});
const failure = (): FactoryIntakeResult => ({
  ok: false,
  code: "waiting_for_provider",
  message: "Provider unavailable",
  workspaceId: null,
  cwd: null,
  name: null,
  intake: null,
});

test("prepares an existing project in the background for a conversation", async () => {
  const f = await fixture();
  const prepare = vi.fn().mockResolvedValue(success());
  const jobs = createIntakePreparationJobs({ prepare });
  const input: FactoryIntakePrepareV2Input = {
    requestId: "conversation-run",
    title: "Build an app",
    shortGoal: "Build an app that tracks daily wins.",
    project: { kind: "existing", cwd: f.cwd },
  };

  const started = await jobs.start(input, host);
  expect(started.status).toBe("pending");
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  expect(prepare.mock.calls[0]?.[0]).toMatchObject({
    requestId: "conversation-run",
    project: { kind: "existing", cwd: f.cwd },
  });
  await vi.waitFor(async () => {
    const status = await jobs.status(f.cwd, "conversation-run", host);
    expect(status.status).toBe("complete");
  });
});

test("rejects an invalid selected-host owner identity before registering work", () => {
  const prepare = vi.fn().mockResolvedValue(success());
  expect(() =>
    createIntakePreparationJobs({ prepare }, { ownerDigest: "not-a-sha256-digest" }),
  ).toThrow("Invalid Factory preparation owner identity.");
  expect(prepare).not.toHaveBeenCalled();
});

test("different PRs from the same local repository prepare concurrently", async () => {
  const f = await fixture();
  const completions = new Map<string, (result: FactoryIntakeResult) => void>();
  const prepare = vi.fn(
    (input: FactoryIntakePrepareV2Input) =>
      new Promise<FactoryIntakeResult>((resolve) => completions.set(input.requestId, resolve)),
  );
  const jobs = createIntakePreparationJobs({ prepare });
  if (f.input.project.kind !== "pull_request") throw new Error("Expected PR fixture");
  const second = {
    ...f.input,
    requestId: "second-pr-request",
    title: "PR #41",
    project: {
      ...f.input.project,
      pullRequest: {
        number: 41,
        title: "Other PR",
        url: "https://github.com/example/repo/pull/41",
      },
    },
  };
  try {
    const [firstStart, secondStart] = await Promise.all([
      jobs.start(f.input, host),
      jobs.start(second, host),
    ]);
    expect(firstStart.status).toBe("pending");
    expect(secondStart.status).toBe("pending");
    // Neither worker resolves until both are running; serial execution would time out.
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    completions.get(f.input.requestId)?.({ ...success(), workspaceId: "wks-pr-40" });
    completions.get(second.requestId)?.({ ...success(), workspaceId: "wks-pr-41" });
    await vi.waitFor(async () => {
      expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "complete",
        result: { workspaceId: "wks-pr-40" },
      });
      expect(await jobs.status(f.cwd, second.requestId, host)).toMatchObject({
        status: "complete",
        result: { workspaceId: "wks-pr-41" },
      });
    });
  } finally {
    for (const resolve of completions.values()) resolve(failure());
    await f.close();
  }
});

test("starts promptly, coalesces pending inputs and keeps result across service instances", async () => {
  const f = await fixture();
  try {
    let settle!: (result: FactoryIntakeResult) => void;
    const prepare = vi.fn(
      () =>
        new Promise<FactoryIntakeResult>((resolve) => {
          settle = resolve;
        }),
    );
    const jobs = createIntakePreparationJobs({ prepare });
    expect(await jobs.start(f.input, host)).toMatchObject({ ok: true, status: "pending" });
    const alias = { ...f.input, requestId: "second-request" };
    expect(await jobs.start(alias, host)).toMatchObject({ ok: true, status: "pending" });
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    settle(success());
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, alias.requestId, host)).toMatchObject({
        status: "complete",
        result: { workspaceId: "wks" },
      }),
    );
    const reopened = createIntakePreparationJobs({ prepare });
    expect(await reopened.status(f.cwd, f.input.requestId, host)).toMatchObject({
      status: "complete",
      result: { workspaceId: "wks" },
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    const newRun = { ...f.input, requestId: "intentional-new-review" };
    expect(await reopened.start(newRun, host)).toMatchObject({ status: "pending" });
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    settle(success());
    await vi.waitFor(async () =>
      expect(await reopened.status(f.cwd, newRun.requestId, host)).toMatchObject({
        status: "complete",
      }),
    );
  } finally {
    await f.close();
  }
});

test("persists failures and explicit retry runs the same immutable request", async () => {
  const f = await fixture();
  try {
    const prepare = vi.fn().mockResolvedValueOnce(failure()).mockResolvedValueOnce(success());
    const jobs = createIntakePreparationJobs({ prepare });
    await jobs.start(f.input, host);
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "failed",
        result: { code: "waiting_for_provider" },
      }),
    );
    expect(prepare).toHaveBeenCalledTimes(1);
    await jobs.start(f.input, host);
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "complete",
      }),
    );
    expect(prepare).toHaveBeenCalledTimes(2);
    await expect(jobs.start({ ...f.input, shortGoal: "changed" }, host)).rejects.toThrow(
      /different PR details/,
    );
  } finally {
    await f.close();
  }
});

test("explicitly reopening a completed request revalidates PR source and coalesces viewers", async () => {
  const f = await fixture();
  try {
    let finishRecheck!: (result: FactoryIntakeResult) => void;
    const prepare = vi
      .fn()
      .mockResolvedValueOnce(success())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRecheck = resolve;
          }),
      );
    const jobs = createIntakePreparationJobs({ prepare });
    await jobs.start(f.input, host);
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "complete",
      }),
    );
    // Polling a completed job is read-only and never triggers a recheck.
    await jobs.status(f.cwd, f.input.requestId, host);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(await jobs.start(f.input, host)).toMatchObject({ status: "pending" });
    await jobs.start({ ...f.input, requestId: "other-viewer" }, host);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    finishRecheck({
      ...failure(),
      code: "intake_pr_changed",
      message: "The PR changed during planning.",
    });
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "failed",
        result: { code: "intake_pr_changed" },
      }),
    );
    expect(await jobs.status(f.cwd, "other-viewer", host)).toMatchObject({
      status: "failed",
      result: { code: "intake_pr_changed" },
    });
    expect(prepare).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
  }
});

test("a coalesced request can retry a failed original without duplicating the request", async () => {
  const f = await fixture();
  try {
    let settle!: (result: FactoryIntakeResult) => void;
    const prepare = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      )
      .mockResolvedValueOnce(success());
    const jobs = createIntakePreparationJobs({ prepare });
    await jobs.start(f.input, host);
    const alias = { ...f.input, requestId: "aliased-retry" };
    await jobs.start(alias, host);
    settle(failure());
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, alias.requestId, host)).toMatchObject({ status: "failed" }),
    );
    await jobs.start(alias, host);
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, alias.requestId, host)).toMatchObject({ status: "complete" }),
    );
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare.mock.calls[1]![0].requestId).toBe(f.input.requestId);
  } finally {
    await f.close();
  }
});

test("stores private records and rejects a symlinked preparation directory", async () => {
  const f = await fixture();
  const other = await mkdtemp(path.join(tmpdir(), "factory-preparation-target-"));
  try {
    const jobs = createIntakePreparationJobs({ prepare: async () => success() });
    await jobs.start(f.input, host);
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "complete",
      }),
    );
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    if (process.platform !== "win32")
      expect((await lstat(path.join(root, "registry.json"))).mode & 0o777).toBe(0o600);
    await rm(root, { recursive: true });
    await symlink(other, root);
    await expect(jobs.start({ ...f.input, requestId: "second" }, host)).rejects.toThrow(/not safe/);
  } finally {
    await f.close();
    await rm(other, { recursive: true, force: true });
  }
});

test("recovers a pending job after restart without changing its request identity", async () => {
  const f = await fixture();
  try {
    const { requestId, ...logical } = FactoryIntakePrepareV2InputSchema.parse(f.input);
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "registry.json"),
      JSON.stringify({
        version: 1,
        jobs: {
          [digest(requestId)]: {
            requestId,
            version: 1,
            fingerprint: digest(JSON.stringify(logical)),
            ownerDigest: OWNER_A,
            input: f.input,
            status: "pending",
            result: null,
          },
        },
        pending: {},
      }),
    );
    const prepare = vi.fn().mockResolvedValue(success());
    const jobs = createIntakePreparationJobs({ prepare }, { ownerDigest: OWNER_A });
    expect(
      await withFactoryRequestAccess(
        {
          caller: {
            sessionId: "observer",
            clientId: "observer",
            identity: null,
            isOwner: false,
            canSteer: false,
          },
        },
        () => jobs.status(f.cwd, requestId, host),
      ),
    ).toMatchObject({ status: "pending" });
    expect(prepare).not.toHaveBeenCalled();
    expect(await jobs.status(f.cwd, requestId, host)).toMatchObject({ status: "pending" });
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, requestId, host)).toMatchObject({ status: "complete" }),
    );
    expect(prepare).toHaveBeenCalledWith(f.input, host);
    const stored = JSON.parse(await readFile(path.join(root, "registry.json"), "utf8")).jobs[
      digest(requestId)
    ];
    expect(stored.requestId).toBe(requestId);
    expect(stored.result.intake).toBeNull();
  } finally {
    await f.close();
  }
});

test("a live worker cannot be replaced but a provably dead worker can be recovered", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "factory-preparation-lease-"));
  const lock = path.join(dir, "job.lock");
  try {
    const release = await tryPrepareLease(lock);
    expect(release).not.toBeNull();
    expect(await tryPrepareLease(lock)).toBeNull();
    await release!();
    await mkdir(lock);
    await writeFile(
      path.join(lock, "owner.json"),
      JSON.stringify({ pid: 99999999, token: "dead" }),
    );
    expect(await tryPrepareLease(lock)).toBeNull();
    const recovered = await tryPrepareLease(lock);
    expect(recovered).not.toBeNull();
    await recovered!();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("release waits for the recovery guard and never exposes ownerless ownership", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "factory-preparation-release-"));
  const lock = path.join(dir, "job.lock");
  try {
    const release = await tryPrepareLease(lock);
    expect(release).not.toBeNull();
    await mkdir(path.join(lock, "reaper"));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await tryPrepareLease(lock)).toBeNull();
    let done = false;
    const pending = release!().then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(done).toBe(false);
    expect(JSON.parse(await readFile(path.join(lock, "owner.json"), "utf8")).pid).toBe(process.pid);
    await rm(path.join(lock, "reaper"), { recursive: true });
    await pending;
    expect(done).toBe(true);
    const next = await tryPrepareLease(lock);
    expect(next).not.toBeNull();
    await next!();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.each(["ownerless", "interrupted recovery"])(
  "%s ownership fails visibly rather than remaining pending",
  async (kind) => {
    const f = await fixture();
    try {
      const { requestId, ...logical } = FactoryIntakePrepareV2InputSchema.parse(f.input);
      const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
      await mkdir(root, { recursive: true });
      await writeFile(
        path.join(root, "registry.json"),
        JSON.stringify({
          version: 1,
          jobs: {
            [digest(requestId)]: {
              version: 1,
              requestId,
              fingerprint: digest(JSON.stringify(logical)),
              input: f.input,
              status: "pending",
              result: null,
            },
          },
          pending: { [digest(JSON.stringify(logical))]: requestId },
        }),
      );
      const lock = path.join(root, "locks", `job-${digest(requestId)}`);
      await mkdir(lock, { recursive: true });
      if (kind === "interrupted recovery") {
        await writeFile(
          path.join(lock, "owner.json"),
          JSON.stringify({ pid: 99999999, token: "dead" }),
        );
        await mkdir(path.join(lock, "reaper"));
      }
      const prepare = vi.fn().mockResolvedValue(success());
      const jobs = createIntakePreparationJobs({ prepare }, { ownerDigest: OWNER_A });
      await jobs.status(f.cwd, requestId, host);
      await vi.waitFor(async () =>
        expect(await jobs.status(f.cwd, requestId, host)).toMatchObject({
          status: "failed",
          result: { code: "intake_prepare_recovery_required" },
        }),
      );
      expect(prepare).not.toHaveBeenCalled();
      const file = path.join(root, "registry.json");
      await vi.waitFor(async () =>
        expect(JSON.parse(await readFile(file, "utf8")).jobs[digest(requestId)].status).toBe(
          "failed",
        ),
      );
      vi.resetModules();
      const independent = await import("./prepare-jobs.server");
      const reopened = independent.createIntakePreparationJobs(
        { prepare },
        { ownerDigest: OWNER_A },
      );
      expect(await reopened.start(f.input, host)).toMatchObject({
        status: "failed",
        result: { code: "intake_prepare_recovery_required" },
      });
      const newRequest = { ...f.input, requestId: "different-id-after-restart" };
      expect(await reopened.start(newRequest, host)).toMatchObject({
        status: "failed",
        result: { code: "intake_prepare_recovery_required" },
      });
      expect(await reopened.status(f.cwd, newRequest.requestId, host)).toMatchObject({
        status: "missing",
        result: null,
      });
      const repeatedRequest = { ...f.input, requestId: "another-id-after-restart" };
      expect(await reopened.start(repeatedRequest, host)).toMatchObject({
        status: "failed",
        result: { code: "intake_prepare_recovery_required" },
      });
      expect(prepare).not.toHaveBeenCalled();
      const registry = JSON.parse(await readFile(file, "utf8"));
      expect(registry.jobs[digest(newRequest.requestId)]).toBeUndefined();
      expect(registry.aliases?.[digest(newRequest.requestId)]).toBeUndefined();
      expect(registry.jobs[digest(repeatedRequest.requestId)]).toBeUndefined();
      expect(registry.aliases?.[digest(repeatedRequest.requestId)]).toBeUndefined();

      if (f.input.project.kind !== "pull_request") throw new Error("Expected PR fixture");
      const unrelated = {
        ...f.input,
        requestId: "different-logical-input",
        project: {
          ...f.input.project,
          pullRequest: {
            number: 41,
            title: "Different PR",
            url: "https://github.com/example/repo/pull/41",
          },
        },
      };
      expect(await reopened.start(unrelated, host)).toMatchObject({ status: "pending" });
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () =>
        expect(await reopened.status(f.cwd, unrelated.requestId, host)).toMatchObject({
          status: "complete",
        }),
      );
    } finally {
      await f.close();
    }
  },
);

test("a completed ownerless preparation does not quarantine later work", async () => {
  const f = await fixture();
  try {
    const { requestId, ...logical } = FactoryIntakePrepareV2InputSchema.parse(f.input);
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "registry.json"),
      JSON.stringify({
        version: 1,
        jobs: {
          [digest(requestId)]: {
            version: 1,
            requestId,
            fingerprint: digest(JSON.stringify(logical)),
            input: f.input,
            status: "complete",
            result: success(),
          },
        },
        pending: {},
      }),
    );
    const prepare = vi.fn().mockResolvedValue({ ...success(), workspaceId: "new-workspace" });
    const jobs = createIntakePreparationJobs({ prepare }, { ownerDigest: OWNER_A });
    const next = { ...f.input, requestId: "after-completed-ownerless" };

    expect(await jobs.start(next, host)).toMatchObject({ status: "pending" });
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, next.requestId, host)).toMatchObject({
        status: "complete",
        result: { workspaceId: "new-workspace" },
      }),
    );
  } finally {
    await f.close();
  }
});

test("independent plugin instances coalesce a pending request through durable leases", async () => {
  const f = await fixture();
  try {
    let settle!: (result: FactoryIntakeResult) => void;
    const firstPrepare = vi.fn(
      () =>
        new Promise<FactoryIntakeResult>((resolve) => {
          settle = resolve;
        }),
    );
    const first = createIntakePreparationJobs({ prepare: firstPrepare });
    await first.start(f.input, host);
    await vi.waitFor(() => expect(firstPrepare).toHaveBeenCalledTimes(1));
    vi.resetModules();
    const independent = await import("./prepare-jobs.server");
    const secondPrepare = vi.fn().mockResolvedValue(success());
    const second = independent.createIntakePreparationJobs({ prepare: secondPrepare });
    const alias = { ...f.input, requestId: "other-plugin-instance" };
    expect(await second.start(alias, host)).toMatchObject({ status: "pending" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(secondPrepare).not.toHaveBeenCalled();
    settle(success());
    await vi.waitFor(async () =>
      expect(await second.status(f.cwd, alias.requestId, host)).toMatchObject({
        status: "complete",
      }),
    );
    expect(secondPrepare).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("a stale worker rechecks the durable result after acquiring its lease", async () => {
  const f = await fixture();
  try {
    let grant!: (release: () => Promise<void>) => void;
    const waitForLease = new Promise<() => Promise<void>>((resolve) => {
      grant = resolve;
    });
    const prepare = vi.fn().mockResolvedValue(success());
    const jobs = createIntakePreparationJobs(
      { prepare },
      { acquireJobLease: async () => waitForLease },
    );
    await jobs.start(f.input, host);
    const file = path.join(f.cwd, ".git", "openkals", "intake-preparations", "registry.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    saved.jobs[digest(f.input.requestId)] = {
      ...saved.jobs[digest(f.input.requestId)],
      status: "complete",
      result: success(),
    };
    await writeFile(file, JSON.stringify(saved));
    let released = false;
    grant(async () => {
      released = true;
    });
    await vi.waitFor(() => expect(released).toBe(true));
    expect(prepare).not.toHaveBeenCalled();
    expect(await jobs.status(f.cwd, f.input.requestId, host)).toMatchObject({ status: "complete" });
  } finally {
    await f.close();
  }
});

test("an orphaned pending record is coalesced if a newer request already owns its fingerprint", async () => {
  const f = await fixture();
  try {
    const { requestId, ...logical } = FactoryIntakePrepareV2InputSchema.parse(f.input);
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "registry.json"),
      JSON.stringify({
        version: 1,
        jobs: {
          [digest(requestId)]: {
            version: 1,
            requestId,
            fingerprint: digest(JSON.stringify(logical)),
            ownerDigest: OWNER_A,
            input: f.input,
            status: "pending",
            result: null,
          },
        },
        pending: {},
      }),
    );
    let settle!: (value: FactoryIntakeResult) => void;
    const prepare = vi.fn(
      () =>
        new Promise<FactoryIntakeResult>((resolve) => {
          settle = resolve;
        }),
    );
    const jobs = createIntakePreparationJobs({ prepare }, { ownerDigest: OWNER_A });
    const newer = { ...f.input, requestId: "newer" };
    await jobs.start(newer, host);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    await jobs.status(f.cwd, requestId, host);
    expect(prepare).toHaveBeenCalledTimes(1);
    settle(success());
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, requestId, host)).toMatchObject({ status: "complete" }),
    );
    expect(prepare).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

test("a corrupt pending index fails closed instead of launching a duplicate", async () => {
  const f = await fixture();
  try {
    const { requestId: _id, ...logical } = FactoryIntakePrepareV2InputSchema.parse(f.input);
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "registry.json"),
      JSON.stringify({
        version: 1,
        jobs: {},
        pending: { [digest(JSON.stringify(logical))]: "missing" },
      }),
    );
    const prepare = vi.fn().mockResolvedValue(success());
    const jobs = createIntakePreparationJobs({ prepare });
    await expect(jobs.start(f.input, host)).rejects.toThrow(/could not be read safely/);
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("oversized input and oversized existing history are rejected without starting or deleting work", async () => {
  const f = await fixture();
  try {
    const prepare = vi.fn().mockResolvedValue(success());
    const jobs = createIntakePreparationJobs({ prepare });
    await expect(
      jobs.start({ ...f.input, shortGoal: "x".repeat(128 * 1024) }, host),
    ).rejects.toThrow(/too large/);
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    const file = path.join(root, "registry.json");
    await writeFile(file, Buffer.alloc(16 * 1024 * 1024 + 1, 120));
    await expect(jobs.start(f.input, host)).rejects.toThrow(/could not be read safely/);
    expect((await lstat(file)).size).toBe(16 * 1024 * 1024 + 1);
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("registry disappearance or symlink replacement during open fails closed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-registry-race-"));
  const file = path.join(root, "registry.json");
  try {
    const valid = JSON.stringify({ version: 1, jobs: {}, pending: {} });
    await writeFile(file, valid);
    const disappearingOpen = (async (...args: Parameters<typeof open>) => {
      await rm(file);
      return await open(...args);
    }) as typeof open;
    await expect(readPreparationRegistry(root, { lstat, open: disappearingOpen })).rejects.toThrow(
      /could not be read safely/,
    );
    const target = path.join(root, "target");
    await writeFile(target, valid);
    await writeFile(file, valid);
    const replacingOpen = (async (...args: Parameters<typeof open>) => {
      await rm(file);
      await symlink(target, file);
      return await open(...args);
    }) as typeof open;
    await expect(readPreparationRegistry(root, { lstat, open: replacingOpen })).rejects.toThrow(
      /could not be read safely/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("near-full history rejects a new worker before side effects, reserving terminal-result space", async () => {
  const f = await fixture();
  try {
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    const registry: {
      version: number;
      jobs: Record<string, unknown>;
      pending: Record<string, string>;
    } = { version: 1, jobs: {}, pending: {} };
    for (let i = 0; i < 138; i++) {
      const input = FactoryIntakePrepareV2InputSchema.parse({
        ...f.input,
        requestId: `filler-${i}`,
        shortGoal: "x".repeat(120000),
      });
      const { requestId, ...logical } = input;
      registry.jobs[digest(requestId)] = {
        version: 1,
        requestId,
        fingerprint: digest(JSON.stringify(logical)),
        input,
        status: "complete",
        result: success(),
      };
    }
    const max = 16 * 1024 * 1024;
    const room = max - Buffer.byteLength(JSON.stringify(registry), "utf8") - 12 * 1024;
    expect(room).toBeGreaterThan(500);
    expect(room).toBeLessThan(128 * 1024);
    const input = FactoryIntakePrepareV2InputSchema.parse({
      ...f.input,
      requestId: "last-filler",
      shortGoal: "y".repeat(room - 500),
    });
    const { requestId, ...logical } = input;
    registry.jobs[digest(requestId)] = {
      version: 1,
      requestId,
      fingerprint: digest(JSON.stringify(logical)),
      input,
      status: "complete",
      result: success(),
    };
    const file = path.join(root, "registry.json");
    const before = JSON.stringify(registry);
    expect(Buffer.byteLength(before, "utf8")).toBeLessThan(max);
    await writeFile(file, before);
    const prepare = vi.fn().mockResolvedValue(success());
    await expect(createIntakePreparationJobs({ prepare }).start(f.input, host)).rejects.toThrow(
      /history is full/,
    );
    expect(prepare).not.toHaveBeenCalled();
    expect((await lstat(file)).size).toBe(Buffer.byteLength(before, "utf8"));
  } finally {
    await f.close();
  }
});

test("recovering an unindexed pending record claims its fingerprint before starting", async () => {
  const f = await fixture();
  try {
    const { requestId, ...logical } = FactoryIntakePrepareV2InputSchema.parse(f.input);
    const root = path.join(f.cwd, ".git", "openkals", "intake-preparations");
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "registry.json"),
      JSON.stringify({
        version: 1,
        jobs: {
          [digest(requestId)]: {
            version: 1,
            requestId,
            fingerprint: digest(JSON.stringify(logical)),
            ownerDigest: OWNER_A,
            input: f.input,
            status: "pending",
            result: null,
          },
        },
        pending: {},
      }),
    );
    let settle!: (value: FactoryIntakeResult) => void;
    const prepare = vi.fn(
      () =>
        new Promise<FactoryIntakeResult>((resolve) => {
          settle = resolve;
        }),
    );
    const jobs = createIntakePreparationJobs({ prepare }, { ownerDigest: OWNER_A });
    await jobs.status(f.cwd, requestId, host);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    await jobs.start({ ...f.input, requestId: "new-after-restart" }, host);
    expect(prepare).toHaveBeenCalledTimes(1);
    settle(success());
    await vi.waitFor(async () =>
      expect(await jobs.status(f.cwd, "new-after-restart", host)).toMatchObject({
        status: "complete",
      }),
    );
  } finally {
    await f.close();
  }
});

test("a different selected host cannot observe or resume another host's durable job", async () => {
  const f = await fixture();
  try {
    let settle!: (result: FactoryIntakeResult) => void;
    const prepareA = vi.fn(
      () =>
        new Promise<FactoryIntakeResult>((resolve) => {
          settle = resolve;
        }),
    );
    const prepareB = vi.fn().mockResolvedValue(success());
    const jobsA = createIntakePreparationJobs({ prepare: prepareA }, { ownerDigest: OWNER_A });
    const jobsB = createIntakePreparationJobs({ prepare: prepareB }, { ownerDigest: OWNER_B });

    expect(await jobsA.start(f.input, host)).toMatchObject({ status: "pending" });
    await vi.waitFor(() => expect(prepareA).toHaveBeenCalledTimes(1));
    expect(await jobsB.status(f.cwd, f.input.requestId, host)).toMatchObject({
      ok: false,
      status: "missing",
      result: null,
    });
    expect(prepareB).not.toHaveBeenCalled();

    settle(success());
    await vi.waitFor(async () =>
      expect(await jobsA.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "complete",
      }),
    );
    expect(await jobsB.status(f.cwd, f.input.requestId, host)).toMatchObject({
      ok: false,
      status: "missing",
      result: null,
    });
    expect(prepareB).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("different selected hosts do not alias the same logical preparation", async () => {
  const f = await fixture();
  try {
    const prepareA = vi.fn().mockResolvedValue({ ...success(), workspaceId: "wks-a" });
    const prepareB = vi.fn().mockResolvedValue({ ...success(), workspaceId: "wks-b" });
    const jobsA = createIntakePreparationJobs({ prepare: prepareA }, { ownerDigest: OWNER_A });
    const jobsB = createIntakePreparationJobs({ prepare: prepareB }, { ownerDigest: OWNER_B });
    const inputB = { ...f.input, requestId: "selected-host-b-request" };

    expect(await jobsA.start(f.input, host)).toMatchObject({ status: "pending" });
    expect(await jobsB.start(inputB, host)).toMatchObject({ status: "pending" });
    await vi.waitFor(() => {
      expect(prepareA).toHaveBeenCalledTimes(1);
      expect(prepareB).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(async () => {
      expect(await jobsA.status(f.cwd, f.input.requestId, host)).toMatchObject({
        status: "complete",
        result: { workspaceId: "wks-a" },
      });
      expect(await jobsB.status(f.cwd, inputB.requestId, host)).toMatchObject({
        status: "complete",
        result: { workspaceId: "wks-b" },
      });
    });
  } finally {
    await f.close();
  }
});
