import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { WebSocket } from "ws";
import type { WebSocketLike } from "@openkals/client/internal/daemon-client";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";
import {
  prepareOwnedReviewWorkspace,
  verifyOwnedReviewWorkspace,
} from "./owned-review-workspace.server";

// Opt-in paired-source test: OPENKALS_ROOT overrides the standard sibling
// openKals checkout and also supports paired worktrees with suffixes.
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
if (!hostRoot) throw new Error("Set OPENKALS_ROOT to the openKals source checkout");
type ReviewHost = Parameters<typeof prepareOwnedReviewWorkspace>[0]["host"] & {
  workspaces: {
    ref(id: string): {
      agents: {
        create(input: { config: { provider: string } }): Promise<{
          cwd: string | null;
          workspaceId: string | null;
          run(prompt: string, options: { timeoutMs: number }): Promise<unknown>;
        }>;
      };
    };
  };
};
const [sdk, driver, harness] = await Promise.all([
  import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/index.ts")) as Promise<{
    createopenKalsApi(client: unknown): ReviewHost;
  }>,
  import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/daemon-client.ts")) as Promise<
    typeof import("@openkals/client/internal/daemon-client")
  >,
  import(
    /* @vite-ignore */ path.join(
      hostRoot,
      "packages/server/src/server/test-utils/openkals-daemon.ts",
    )
  ) as Promise<{
    createTestopenKalsDaemon(options: {
      mcpEnabled: boolean;
      cleanup: boolean;
      openkalsHomeRoot: string;
      staticDir: string;
    }): Promise<{ port: number; close(): Promise<void> }>;
  }>,
]);
const { createopenKalsApi } = sdk;
const { DaemonClient } = driver;
const { createTestopenKalsDaemon } = harness;

test("owned review workspace registers with a real isolated host and preserves the source checkout", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-owned-real-host-")));
  const repo = path.join(root, "source");
  const projectDir = path.join(repo, "packages", "app");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  await mkdir(projectDir, { recursive: true });
  git("init", "-b", "main");
  git("config", "user.email", "factory-test@example.invalid");
  git("config", "user.name", "Factory Test");
  await writeFile(path.join(projectDir, "file.txt"), "committed\n");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-m", "initial");
  await writeFile(path.join(projectDir, "file.txt"), "staged\n");
  git("add", "packages/app/file.txt");
  await writeFile(path.join(projectDir, "file.txt"), "unstaged\n");
  await writeFile(path.join(projectDir, "untracked.txt"), "untracked\n");
  const before = {
    head: git("rev-parse", "HEAD"),
    status: git("status", "--porcelain=v1"),
    index: await readFile(path.join(repo, ".git", "index")),
    file: await readFile(path.join(projectDir, "file.txt")),
    untracked: await readFile(path.join(projectDir, "untracked.txt")),
  };
  const previousParent = process.env.OPENFACTORY_PARENT;
  process.env.OPENFACTORY_PARENT = path.join(root, "factory-parent");
  const daemonOptions = {
    mcpEnabled: false,
    cleanup: false,
    openkalsHomeRoot: path.join(root, "host-state"),
    staticDir: path.join(root, "static"),
  };
  await mkdir(daemonOptions.staticDir);
  let daemon: Awaited<ReturnType<typeof createTestopenKalsDaemon>> | undefined;
  let client: InstanceType<typeof DaemonClient> | undefined;
  try {
    daemon = await createTestopenKalsDaemon(daemonOptions);
    client = makeClient(daemon.port);
    await client.connect();
    const added = await client.addProject(repo);
    expect(added.error).toBeNull();
    expect(added.project).not.toBeNull();
    const projectId = added.project!.projectId;
    const host = createopenKalsApi(client);
    const result = await prepareOwnedReviewWorkspace({
      sourceCwd: projectDir,
      requestId: "real-host-review",
      expectedBaseCommit: before.head.trim(),
      title: "Factory review",
      projectId,
      host,
    });
    expect(result.cwd).not.toBe(projectDir);
    await verifyOwnedReviewWorkspace({ cwd: result.cwd, ownership: result.ownership });
    const listed = await client.fetchWorkspaces();
    expect(listed.entries).toContainEqual(
      expect.objectContaining({
        id: result.workspaceId,
        projectId,
        workspaceDirectory: result.cwd,
      }),
    );
    const projects = await client.listProjects();
    expect(projects.projects).toContainEqual(expect.objectContaining({ projectId }));
    const agent = await host.workspaces.ref(result.workspaceId).agents.create({
      config: { provider: "codex/test" },
    });
    expect(agent.cwd).toBe(result.cwd);
    expect(agent.workspaceId).toBe(result.workspaceId);
    await agent.run("Inspect this workspace", { timeoutMs: 10_000 });
    await writeFile(path.join(result.cwd, "file.txt"), "isolated worktree modification\n");
    expect(git("worktree", "list", "--porcelain")).toContain(result.ownership.worktreeRoot);
    expect(git("rev-parse", "HEAD")).toBe(before.head);
    expect(git("status", "--porcelain=v1")).toBe(before.status);
    expect(await readFile(path.join(repo, ".git", "index"))).toEqual(before.index);
    expect(await readFile(path.join(projectDir, "file.txt"))).toEqual(before.file);
    expect(await readFile(path.join(projectDir, "untracked.txt"))).toEqual(before.untracked);
    const retry = await prepareOwnedReviewWorkspace({
      sourceCwd: projectDir,
      requestId: "real-host-review",
      expectedBaseCommit: before.head.trim(),
      title: "Factory review",
      projectId,
      host,
    });
    await client.close();
    await daemon.close();
    daemon = await createTestopenKalsDaemon(daemonOptions);
    client = makeClient(daemon.port);
    await client.connect();
    const afterRestartRetry = await prepareOwnedReviewWorkspace({
      sourceCwd: projectDir,
      requestId: "real-host-review",
      expectedBaseCommit: before.head.trim(),
      title: "Factory review",
      projectId,
      host: createopenKalsApi(client),
    });
    const afterRestart = await client.fetchWorkspaces();
    expect(afterRestart.entries).toContainEqual(
      expect.objectContaining({
        id: result.workspaceId,
        projectId,
        workspaceDirectory: result.cwd,
      }),
    );
    expect(retry.workspaceId).toBe(result.workspaceId);
    expect(afterRestartRetry.workspaceId).toBe(result.workspaceId);
    expect(
      afterRestart.entries.filter((entry) => entry.workspaceDirectory === result.cwd),
    ).toHaveLength(1);
    const worktreeScan = await client.getopenKalsWorktreeList({ cwd: repo });
    expect(worktreeScan.error).toBeNull();
    // This scanner controls openKals-owned worktree lifecycle and must not
    // claim Factory's independently owned tree. Its registered workspace is
    // discoverable through fetchWorkspaces, checked above and after restart.
    expect(worktreeScan.worktrees.map((entry) => entry.worktreePath)).not.toContain(
      result.ownership.worktreeRoot,
    );
  } finally {
    await client?.close().catch(() => undefined);
    await daemon?.close();
    if (previousParent === undefined) delete process.env.OPENFACTORY_PARENT;
    else process.env.OPENFACTORY_PARENT = previousParent;
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

function makeClient(port: number): InstanceType<typeof DaemonClient> {
  return new DaemonClient({
    url: `ws://127.0.0.1:${port}/ws`,
    clientId: "factory-owned-review-test",
    appVersion: "0.4.0",
    webSocketFactory: (url, options) =>
      new WebSocket(url, options?.protocols, {
        headers: options?.headers,
      }) as unknown as WebSocketLike,
  });
}
