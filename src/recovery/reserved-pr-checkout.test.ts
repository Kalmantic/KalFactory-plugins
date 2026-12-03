import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { prepareReservedPrCheckout } from "./reserved-pr-checkout.server";

const roots: string[] = [];
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "factory-pr-reservation-")));
  roots.push(root);
  const repo = path.join(root, "repo");
  const checkout = path.join(root, "pr");
  await mkdir(repo);
  git(repo, "init", "-q");
  git(
    repo,
    "-c",
    "user.name=Factory Test",
    "-c",
    "user.email=factory@test.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "seed",
  );
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "worktree", "add", "--detach", checkout, head);
  const entries = [{ id: "workspace-pr", workspaceDirectory: checkout, projectId: "project-1" }];
  const host = {
    workspaces: {
      create: vi.fn(async () => ({ id: "unused", directory: checkout })),
      list: vi.fn(async () => ({ entries, pageInfo: { hasMore: false, nextCursor: null } })),
    },
  };
  const create = vi.fn(async () => ({
    workspaceId: "workspace-pr",
    cwd: checkout,
    name: "PR #12",
  }));
  return { repo, checkout, head, host, create, entries };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("persists the verified PR checkout and reuses it without another host creation", async () => {
  const f = await fixture();
  const input = {
    repositoryCwd: f.repo,
    requestId: "req-1",
    prNumber: 12,
    expectedBaseCommit: f.head,
    projectId: "project-1",
    host: f.host,
    create: f.create,
  };
  const first = await prepareReservedPrCheckout(input);
  expect(await prepareReservedPrCheckout(input)).toEqual(first);
  expect(f.create).toHaveBeenCalledTimes(1);
  await expect(prepareReservedPrCheckout({ ...input, prNumber: 13 })).rejects.toThrow(
    /different source data/,
  );
});

test("a lost host response retains the lock and never starts another checkout", async () => {
  const f = await fixture();
  const create = vi.fn(async (): Promise<{ workspaceId: string; cwd: string; name: string }> => {
    throw new Error("lost response");
  });
  const input = {
    repositoryCwd: f.repo,
    requestId: "req-2",
    prNumber: 12,
    expectedBaseCommit: f.head,
    projectId: "project-1",
    host: f.host,
    create,
  };
  await expect(prepareReservedPrCheckout(input)).rejects.toThrow("lost response");
  await expect(prepareReservedPrCheckout(input)).rejects.toThrow(/manual recovery/);
  expect(create).toHaveBeenCalledTimes(1);
});

test("rejects a wrong head or unrelated checkout and leaves ambiguous creation blocked", async () => {
  const f = await fixture();
  const input = {
    repositoryCwd: f.repo,
    requestId: "req-3",
    prNumber: 12,
    expectedBaseCommit: "f".repeat(40),
    projectId: "project-1",
    host: f.host,
    create: f.create,
  };
  await expect(prepareReservedPrCheckout(input)).rejects.toThrow(/verified source and head/);
  await expect(prepareReservedPrCheckout(input)).rejects.toThrow(/manual recovery/);
  expect(f.create).toHaveBeenCalledTimes(1);
});

test("rejects an unrelated clone even when its commit matches", async () => {
  const f = await fixture();
  const clone = path.join(path.dirname(f.repo), "unrelated-clone");
  git(path.dirname(f.repo), "clone", "-q", f.repo, clone);
  f.entries.splice(0, f.entries.length, {
    id: "workspace-pr",
    workspaceDirectory: clone,
    projectId: "project-1",
  });
  const create = vi.fn(async () => ({ workspaceId: "workspace-pr", cwd: clone, name: "PR #12" }));
  await expect(
    prepareReservedPrCheckout({
      repositoryCwd: f.repo,
      requestId: "other-repo",
      prNumber: 12,
      expectedBaseCommit: f.head,
      projectId: "project-1",
      host: f.host,
      create,
    }),
  ).rejects.toThrow(/verified source and head/);
});

test("rejects a checkout that aliases the original project root", async () => {
  const f = await fixture();
  f.entries.splice(0, f.entries.length, {
    id: "workspace-pr",
    workspaceDirectory: f.repo,
    projectId: "project-1",
  });
  const create = vi.fn(async () => ({ workspaceId: "workspace-pr", cwd: f.repo, name: "PR #12" }));
  await expect(
    prepareReservedPrCheckout({
      repositoryCwd: f.repo,
      requestId: "source-alias",
      prNumber: 12,
      expectedBaseCommit: f.head,
      projectId: "project-1",
      host: f.host,
      create,
    }),
  ).rejects.toThrow(/verified source and head/);
});

test("an incomplete reservation is never interpreted as absence", async () => {
  const f = await fixture();
  const common = await realpath(path.join(f.repo, ".git"));
  const key = createHash("sha256")
    .update(JSON.stringify([common, "partial"]))
    .digest("hex");
  await mkdir(path.join(common, "openfactory-pr-checkout-reservations", key), { recursive: true });
  const input = {
    repositoryCwd: f.repo,
    requestId: "partial",
    prNumber: 12,
    expectedBaseCommit: f.head,
    projectId: "project-1",
    host: f.host,
    create: f.create,
  };
  await expect(prepareReservedPrCheckout(input)).rejects.toThrow();
  expect(f.create).not.toHaveBeenCalled();
});

test("a concurrent retry cannot create a second host checkout", async () => {
  const f = await fixture();
  let release!: () => void;
  let started!: () => void;
  const start = new Promise<void>((resolve) => {
    started = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create = vi.fn(async () => {
    started();
    await wait;
    return f.create();
  });
  const input = {
    repositoryCwd: f.repo,
    requestId: "concurrent",
    prNumber: 12,
    expectedBaseCommit: f.head,
    projectId: "project-1",
    host: f.host,
    create,
  };
  const first = prepareReservedPrCheckout(input);
  await start;
  await expect(prepareReservedPrCheckout(input)).rejects.toThrow(/active or needs manual recovery/);
  release();
  await first;
  expect(create).toHaveBeenCalledTimes(1);
});

test("different PRs in one repository can reserve distinct worktrees concurrently", async () => {
  const f = await fixture();
  const secondCheckout = path.join(path.dirname(f.repo), "pr-13");
  git(f.repo, "worktree", "add", "--detach", secondCheckout, f.head);
  f.entries.push({
    id: "workspace-pr-13",
    workspaceDirectory: secondCheckout,
    projectId: "project-1",
  });
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started: number[] = [];
  const base = {
    repositoryCwd: f.repo,
    expectedBaseCommit: f.head,
    projectId: "project-1",
    host: f.host,
  };
  const first = prepareReservedPrCheckout({
    ...base,
    requestId: "parallel-pr-12",
    prNumber: 12,
    create: async () => {
      started.push(12);
      await barrier;
      return f.create();
    },
  });
  const second = prepareReservedPrCheckout({
    ...base,
    requestId: "parallel-pr-13",
    prNumber: 13,
    create: async () => {
      started.push(13);
      await barrier;
      return { workspaceId: "workspace-pr-13", cwd: secondCheckout, name: "PR #13" };
    },
  });
  try {
    await vi.waitFor(() => expect([...started].sort((a, b) => a - b)).toEqual([12, 13]));
    release();
    const [pr12, pr13] = await Promise.all([first, second]);
    expect(pr12.cwd).toBe(f.checkout);
    expect(pr13.cwd).toBe(secondCheckout);
    expect(pr12.workspaceId).not.toBe(pr13.workspaceId);
  } finally {
    release();
    await Promise.allSettled([first, second]);
  }
});
