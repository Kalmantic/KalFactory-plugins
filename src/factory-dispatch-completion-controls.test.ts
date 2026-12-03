import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
import type { KnowledgeProvider } from "./ports.shared";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";

const execFileAsync = promisify(execFile);
const noExternalKnowledge: KnowledgeProvider = {
  async generate() {
    throw new Error("No external knowledge generation in pending completion regression");
  },
  async list() {
    return [];
  },
  async read() {
    throw new Error("No external knowledge reads in pending completion regression");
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
            reject(
              new Error("Pending completion fixture did not settle; owned repository retained"),
            ),
          10_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test.each(["transfer", "no lease"] as const)(
  "actual %s completion admits delivery and its real rejection handler",
  async (mode) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-completion-control-"));
    const owner = new PendingDispatchAttempt(() => true),
      agents: HostedAgent[] = [],
      creates: AgentCreateRequest[] = [];
    let service: FactoryService | undefined,
      session: DispatchSession | undefined,
      doneSettled = false;
    let armed = false;
    const attempted: string[] = [];
    try {
      await execFileAsync("git", ["init"], { cwd });
      await execFileAsync("git", ["config", "core.hooksPath", "/dev/null"], { cwd });
      await writeFile(
        path.join(cwd, "README.md"),
        "Controlled pending completion admission regression.\n",
      );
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
      service = createFactoryService({
        cwd,
        gitCommonDir: await resolveGitCommonDir(cwd),
        holderId: "pending-completion-regression",
      });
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
        id: "accept-pending-completion",
        kind: "accept_plan",
        expectedRevision: formed.revision,
      });
      const plan = (await service.ledger(formed.factoryId)).plan!;
      const host: AgentHost = {
        async create(request) {
          creates.push(request);
          const result = gate<AgentTurnResult>();
          const snapshot: HostedAgentSnapshot = {
            id: `completion-agent-${creates.length}`,
            labels: request.labels,
            provider: request.provider,
            status: "running",
            attentionReason: null,
          };
          let archived = false;
          const agent: HostedAgent = {
            id: snapshot.id,
            async send() {},
            async waitForFinish() {
              if (request.labels[FACTORY_LABEL_ROLE] === "governor")
                return {
                  status: "idle",
                  error: null,
                  lastMessage: JSON.stringify(plan),
                  usage: null,
                };
              return result.promise;
            },
            async cancel() {
              snapshot.status = "closed";
              result.resolve({
                status: "error",
                error: "Controlled engine abort",
                lastMessage: null,
                usage: null,
              });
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
          if (!agent) throw new Error("Unknown controlled completion agent");
          return agent;
        },
      };
      const actualService = service;
      const guardedService: FactoryService = {
        ...actualService,
        async ledger(id) {
          if (armed) {
            attempted.push("ledger");
            throw new Error("Fail-closed controlled completion ledger admission");
          }
          return actualService.ledger(id);
        },
        async updateStatus(id, status, kind) {
          if (armed) {
            attempted.push(`status:${kind}`);
            throw new Error("Fail-closed controlled completion status admission");
          }
          return actualService.updateStatus(id, status, kind);
        },
      };
      const started = await bounded(
        startDispatch({
          service: guardedService,
          factoryId: formed.factoryId,
          cwd,
          host,
          pack,
          lease: mode === "transfer" ? owner : undefined,
          knowledge: noExternalKnowledge,
          skipLiveModes: true,
        }),
      );
      if (!("handle" in started))
        throw new Error("Fixture did not obtain actual native dispatch session");
      session = started;
      // Record and reject before delegation: observe actual delivery/catch entry
      // without permitting report, status, host or model work.
      armed = true;
      await bounded(
        session.handle.command({
          id: "complete-before-transfer",
          kind: "abort",
          expectedRevision: session.handle.snapshot().revision,
        }),
      );
      await bounded(session.handle.done);
      doneSettled = true;
      if (mode === "transfer") {
        expect(attempted).toEqual([]);
        owner.transfer();
      }
      // The production completion reaction was registered before this test's done
      // await. Observe its real service boundary; do not reproduce delivery logic.
      await bounded(session.finished);
      expect(attempted).toEqual(["ledger", "ledger"]);
    } finally {
      owner.cancel("shutdown", Date.now() + 10_000);
      owner.finish();
      expect(await owner.drain(Date.now() + 10_000)).toBe(true);
      // This specific engine was explicitly aborted and its real done settled.
      // Generic pending cleanup must never await a potentially detached done.
      if (session && doneSettled) await bounded(session.finished);
      for (const agent of agents) {
        await bounded(agent.cancel());
        await bounded(agent.archive());
      }
      if (session) {
        await bounded(session.handle.dispose());
        await bounded(session.artifacts.disposeFactory(session.factoryId));
      }
      await service?.shutdown();
      await rm(cwd, { recursive: true, force: true });
      console.info(
        "permitted-completion-cleanup",
        JSON.stringify({
          doneSettled,
          ownerSafe: owner.safe,
          exactAgentsStopped: agents.length,
          ownedRepositoryRemoved: true,
          attempted,
        }),
      );
    }
  },
  30_000,
);
