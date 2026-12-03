import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "../execution/agent-host.shared";
import { createFactoryRuntime } from "../factory-runtime.server";
import { FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { prepareOwnedReviewWorkspace } from "../recovery/owned-review-workspace.server";
import { saveMachineSettings } from "./machine-instances.server";
const execFileAsync = promisify(execFile);
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
class PausingAgent implements HostedAgent {
  private finish!: (result: AgentTurnResult) => void;
  private readonly finished = new Promise<AgentTurnResult>((resolve) => {
    this.finish = resolve;
  });
  private snapshot: HostedAgentSnapshot;

  constructor(
    readonly id: string,
    request: AgentCreateRequest,
  ) {
    this.snapshot = {
      id,
      status: "initializing",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot = { ...this.snapshot, status: "running" };
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    return this.finished;
  }

  async cancel(): Promise<void> {
    this.snapshot = { ...this.snapshot, status: "closed" };
    this.finish({ status: "error", error: "canceled", lastMessage: null, usage: null });
  }

  async archive(): Promise<void> {
    await this.cancel();
  }

  async refresh(): Promise<HostedAgentSnapshot> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot {
    return this.snapshot;
  }
}

class RecordingHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  private readonly agents = new Map<string, PausingAgent>();

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const agent = new PausingAgent(`agent_${this.creates.length}`, request);
    this.agents.set(agent.id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.current());
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }
}

class SlowGovernorHost extends RecordingHost {
  governorCreates = 0;
  private signalFirstGovernor!: () => void;
  readonly firstGovernor = new Promise<void>((resolve) => {
    this.signalFirstGovernor = resolve;
  });
  private stopGovernor!: (error: Error) => void;
  private readonly governorGate = new Promise<void>((_resolve, reject) => {
    this.stopGovernor = reject;
  });

  constructor() {
    super();
    void this.governorGate.catch(() => undefined);
  }

  close(): void {
    this.stopGovernor(new Error("Governor spawn canceled"));
  }

  override async create(request: AgentCreateRequest): Promise<HostedAgent> {
    if (request.labels[FACTORY_LABEL_ROLE] === "governor") {
      this.governorCreates += 1;
      this.signalFirstGovernor();
      await this.governorGate;
    }
    return super.create(request);
  }
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-runtime-concurrency-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}

async function drainDispatchStarts(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test("two PR factories from one repo acquire two slots in separate worktrees", async () => {
  const repo = await realpath(await gitRepo());
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "factory-pr-slots-home-")));
  directories.push(home);
  vi.stubEnv("OPENKALS_HOME", home);
  vi.stubEnv("OPENFACTORY_PARENT", home);
  const entries: Array<{ id: string; workspaceDirectory: string; projectId: string }> = [];
  const workspaceHost = {
    providers: {
      async snapshot() {
        return {
          entries: [
            { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt-5.4" }] },
            { provider: "claude", status: "ready", enabled: true, models: [{ id: "opus" }] },
          ],
        };
      },
    },
    workspaces: {
      async create(input: any) {
        const id = `workspace-${entries.length + 1}`;
        entries.push({ id, workspaceDirectory: input.source.path, projectId: "project-test" });
        return { id, directory: input.source.path };
      },
      async list() {
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id: string) {
        return { refresh: async () => entries.find((e) => e.id === id) };
      },
    },
  };
  const [first, second, third] = await Promise.all(
    ["pr101", "pr102", "pr103"].map((requestId) =>
      prepareOwnedReviewWorkspace({
        sourceCwd: repo,
        requestId,
        host: workspaceHost,
        title: requestId,
      }),
    ),
  );
  const firstCwd = first.cwd,
    secondCwd = second.cwd;
  await saveMachineSettings({ maxParallelInstances: 2, slots: [] });
  const host = new SlowGovernorHost();
  const runtime = createFactoryRuntime({
    host,
    openkals: workspaceHost as never,
    skipLiveModes: true,
    enforceParallelLimit: true,
  });
  try {
    const [a, b] = await Promise.all(
      [firstCwd, secondCwd].map((cwd, i) =>
        runtime.start({
          cwd,
          workspaceId: [first, second][i]!.workspaceId,
          reviewWorkspaceOwnership: [first, second][i]!.ownership,
          reviewSource: { kind: "user_provided_issue", identifier: `PR-${101 + i}` },
          goal: `Work PR ${101 + i}`,
          packId: "pull-request.v1",
        }),
      ),
    );
    await Promise.all(
      [a, b].map((run, i) =>
        runtime.command({
          cwd: [firstCwd, secondCwd][i]!,
          workspaceId: [first, second][i]!.workspaceId,
          factoryId: run.factoryId,
          command: {
            id: `accept_${run.factoryId}`,
            expectedRevision: run.revision,
            kind: "accept_plan",
          },
        }),
      ),
    );
    for (let i = 0; i < 100 && host.governorCreates < 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.governorCreates).toBe(2);
    expect(firstCwd).not.toBe(secondCwd);
    const commonDirs = await Promise.all(
      [firstCwd, secondCwd].map(async (cwd) =>
        (await execFileAsync("git", ["rev-parse", "--git-common-dir"], { cwd })).stdout.trim(),
      ),
    );
    expect(commonDirs[0]).toBe(commonDirs[1]);
    expect((await runtime.occupyingState()).count).toBe(2);
    expect((await runtime.parallelCapacity()).ok).toBe(false);
    await expect(
      runtime.start({
        cwd: third.cwd,
        workspaceId: third.workspaceId,
        reviewWorkspaceOwnership: third.ownership,
        reviewSource: { kind: "user_provided_issue", identifier: "PR-103" },
        goal: "Work PR 103",
        packId: "pull-request.v1",
      }),
    ).rejects.toMatchObject({ code: "parallel_instance_limit" });
  } finally {
    host.close();
    await drainDispatchStarts();
    await runtime.shutdown();
    vi.unstubAllEnvs();
  }
}, 60000);
