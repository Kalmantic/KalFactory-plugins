import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { softwareApplicationPreset } from "./assemblies/presets.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { PendingDispatchAttempt } from "./execution/pending-dispatch.server";
import { startDispatch, type DispatchSession } from "./factory-dispatch.server";
import { createFactoryService, type FactoryService } from "./factory-service.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "./harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import type { KnowledgeProvider } from "./ports.shared";

const execFileAsync = promisify(execFile);
const noExternalKnowledge: KnowledgeProvider = {
  async generate() {
    throw new Error("No external knowledge generation in status handoff contract");
  },
  async list() {
    return [];
  },
  async read() {
    throw new Error("No external knowledge reads in status handoff contract");
  },
};
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function bounded<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Owned integration operation did not settle; repository retained")),
          10_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("archive during real engine-started status await retains provisional ownership and cannot publish a session", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-pending-status-"));
  const releaseStatus = gate<void>(),
    statusEntered = gate<void>(),
    stationWaiting = gate<void>();
  const creates: AgentCreateRequest[] = [],
    agents: HostedAgent[] = [];
  let service: FactoryService | undefined, running: Promise<unknown> | undefined;
  let stopped: DispatchSession | undefined,
    published = false,
    complete = false;
  const owner = new PendingDispatchAttempt(() => true);
  try {
    await execFileAsync("git", ["init"], { cwd });
    await execFileAsync("git", ["config", "core.hooksPath", "/dev/null"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "Controlled real dispatch status handoff.\n");
    await execFileAsync("git", ["add", "README.md"], { cwd });
    await execFileAsync(
      "git",
      ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "init"],
      { cwd },
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "claude/opus",
      documentationProvider: "claude/opus",
      providerPool: ["claude/opus", "codex/gpt-5.5"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const gitCommonDir = await resolveGitCommonDir(cwd);
    service = createFactoryService({ cwd, gitCommonDir, holderId: "pending-status-integration" });
    const formed = await service.start({
      cwd,
      goal: "Preserve this README",
      packId: "software-application.v1",
      assembly,
      bindings: [
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
        { provider: "codex/gpt-5.5", independenceClass: "openai-codex", healthy: true },
      ],
    });
    await service.command(formed.factoryId, {
      id: "accept-status-integration",
      kind: "accept_plan",
      expectedRevision: formed.revision,
    });
    const plan = (await service.ledger(formed.factoryId)).plan!;
    const host: AgentHost = {
      async create(request) {
        creates.push(request);
        const role = request.labels[FACTORY_LABEL_ROLE],
          result = gate<AgentTurnResult>();
        let archived = false;
        const snapshot: HostedAgentSnapshot = {
          id: `status-agent-${creates.length}`,
          provider: request.provider,
          labels: request.labels,
          status: "running",
          attentionReason: null,
        };
        const agent: HostedAgent = {
          id: snapshot.id,
          async send() {},
          async waitForFinish() {
            if (role === "governor")
              return {
                status: "idle",
                error: null,
                lastMessage: JSON.stringify(plan),
                usage: null,
              };
            stationWaiting.resolve();
            return result.promise;
          },
          async cancel() {
            result.resolve({
              status: "error",
              error: "Controlled Stop",
              lastMessage: null,
              usage: null,
            });
            snapshot.status = "closed";
          },
          async archive() {
            archived = true;
            snapshot.status = "closed";
          },
          async refresh() {
            return archived ? null : snapshot;
          },
          current() {
            return archived ? null : snapshot;
          },
        };
        agents.push(agent);
        return agent;
      },
      async list() {
        return agents
          .map((agent) => agent.current())
          .filter((snapshot): snapshot is HostedAgentSnapshot => snapshot !== null);
      },
      ref(id) {
        const agent = agents.find((agent) => agent.id === id);
        if (!agent) throw new Error("Unknown controlled status agent");
        return agent;
      },
    };
    const actualService = service;
    const gatedService: FactoryService = {
      ...actualService,
      async updateStatus(id, status, kind) {
        if (kind === "engine_started") {
          statusEntered.resolve();
          await releaseStatus.promise;
        }
        return actualService.updateStatus(id, status, kind);
      },
    };
    running = (async () => {
      try {
        await startDispatch({
          service: gatedService,
          factoryId: formed.factoryId,
          cwd,
          host,
          pack,
          lease: owner,
          knowledge: noExternalKnowledge,
          skipLiveModes: true,
          onPendingStopped: async (session) => {
            stopped = session;
          },
        });
        published = true;
      } finally {
        try {
          await owner.cleanupResources();
        } finally {
          owner.finish();
        }
      }
    })();
    void running.catch(() => undefined);
    await bounded(statusEntered.promise);
    await bounded(stationWaiting.promise);
    const root = factoryRoot(gitCommonDir, formed.factoryId);
    expect(
      JSON.parse(await readFile(path.join(root, "engine-checkpoint.json"), "utf8")).factoryId,
    ).toBe(formed.factoryId);
    const current = await service.snapshot(formed.factoryId);
    expect(
      (
        await service.command(formed.factoryId, {
          id: "archive-status-gap",
          kind: "archive",
          expectedRevision: current.revision,
        })
      ).status,
    ).toBe("archived");
    owner.cancel("archive", Date.now() + 1_000);
    const admittedBeforeStop = creates.length;
    expect(await owner.drain(Date.now() + 20)).toBe(false);
    expect(owner.safe).toBe(false);
    expect(published).toBe(false);
    releaseStatus.resolve();
    await expect(bounded(running)).rejects.toBe(owner.signal.reason);
    expect(await owner.drain(Date.now() + 1_000)).toBe(true);
    expect(stopped?.abandoned).toBe(true);
    expect(stopped?.preservationFailed).toBe(false);
    expect(published).toBe(false);
    expect(creates).toHaveLength(admittedBeforeStop);
    expect((await service.ledger(formed.factoryId)).status).toBe("archived");
    // Pending disposal cancels admitted stations; public archive owns their later
    // archival. This dispatcher/service contract does not invoke that wrapper.
    expect((await host.list()).every((agent) => agent.status === "closed")).toBe(true);
  } finally {
    releaseStatus.resolve();
    owner.cancel("shutdown", Date.now() + 10_000);
    if (running) await bounded(Promise.allSettled([running]));
    expect(await owner.drain(Date.now() + 10_000)).toBe(true);
    await service?.shutdown();
    complete = true;
    if (complete) await rm(cwd, { recursive: true, force: true });
  }
}, 30_000);
