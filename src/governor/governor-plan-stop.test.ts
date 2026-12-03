import { expect, test } from "vitest";
import { softwarePrPreset } from "../assemblies/presets.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "../execution/agent-host.shared";
import { PendingDispatchAttempt } from "../execution/pending-dispatch.server";
import { formTeam } from "../formation/form-team.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { emitGovernorPlan } from "./governor-agent.server";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class PlanAgent implements HostedAgent {
  readonly id = "controlled-plan-governor";
  readonly waitEntered = deferred<void>();
  readonly cancelEntered = deferred<void>();
  readonly releaseCancel = deferred<void>();
  readonly result = deferred<AgentTurnResult>();
  sends = 0;
  cancels = 0;
  archives = 0;
  failSend = false;
  holdCancel = false;
  onCancel?: () => void;
  async send() {
    this.sends += 1;
    if (this.failSend) throw new Error("Controlled ordinary send failure");
  }
  async waitForFinish() {
    this.waitEntered.resolve();
    return this.result.promise;
  }
  async cancel() {
    this.cancels += 1;
    this.cancelEntered.resolve();
    this.onCancel?.();
    if (this.holdCancel) await this.releaseCancel.promise;
  }
  async archive() {
    this.archives += 1;
  }
  async refresh(): Promise<HostedAgentSnapshot | null> {
    return null;
  }
  current(): HostedAgentSnapshot | null {
    return null;
  }
}

async function fixture(agent: PlanAgent, failFirstCreate = false) {
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "claude/opus",
    documentationProvider: "claude/opus",
    providerPool: ["claude/opus", "codex/gpt-5.5"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const formed = formTeam({
    pack: pack.pack,
    assembly,
    bindings: [
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      { provider: "codex/gpt-5.5", independenceClass: "openai-codex", healthy: true },
    ],
  });
  const creates: AgentCreateRequest[] = [];
  const host: AgentHost = {
    async create(request) {
      creates.push(request);
      if (failFirstCreate && creates.length === 1)
        throw new Error("Controlled ordinary launch failure");
      if (creates.length > (failFirstCreate ? 2 : 1))
        throw new Error("Forbidden fallback after cancellation");
      return agent;
    },
    async list() {
      return [];
    },
    ref(id) {
      if (id !== agent.id) throw new Error("Unknown controlled governor");
      return agent;
    },
  };
  const owner = new PendingDispatchAttempt(() => true);
  const start = () =>
    emitGovernorPlan({
      host,
      lease: owner,
      factoryId: "controlled_factory",
      cwd: "/controlled/no-filesystem-use",
      assembly,
      pack: pack.pack,
      goal: "Keep current product",
      formed: formed.plan,
    }).finally(() => owner.finish());
  const valid: AgentTurnResult = {
    status: "idle",
    error: null,
    lastMessage: JSON.stringify(formed.plan),
    usage: null,
  };
  return { owner, creates, start, valid };
}

test.each(["canceled wait", "late valid plan"] as const)(
  "%s after Stop is terminal rather than fallback or formed-plan success",
  async (variant) => {
    const agent = new PlanAgent(),
      f = await fixture(agent);
    agent.onCancel = () =>
      agent.result.resolve(
        variant === "late valid plan"
          ? f.valid
          : { status: "error", error: "canceled", lastMessage: null, usage: null },
      );
    const running = f.start();
    void running.catch(() => undefined);
    try {
      await agent.waitEntered.promise;
      f.owner.cancel("archive", Date.now() + 1_000);
      await expect(running).rejects.toBe(f.owner.signal.reason);
      expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
      expect(f.creates.map((request) => request.provider)).toEqual(["claude/opus"]);
      expect(agent.sends).toBe(1);
      expect(agent.cancels).toBe(1);
      expect(agent.archives).toBe(1);
    } finally {
      agent.releaseCancel.resolve();
      agent.result.resolve(f.valid);
      f.owner.cancel("shutdown", Date.now() + 1_000);
      await Promise.allSettled([running]);
      expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
    }
  },
);

test("ordinary failure cancel held across Stop is shared by governor and owner", async () => {
  const agent = new PlanAgent();
  agent.failSend = true;
  agent.holdCancel = true;
  const f = await fixture(agent),
    running = f.start();
  void running.catch(() => undefined);
  try {
    await agent.cancelEntered.promise;
    f.owner.cancel("archive", Date.now() + 1_000);
    expect(agent.cancels).toBe(1);
    agent.releaseCancel.resolve();
    await expect(running).rejects.toBe(f.owner.signal.reason);
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
    expect(f.creates).toHaveLength(1);
    expect(agent.cancels).toBe(1);
    expect(agent.archives).toBe(1);
  } finally {
    agent.releaseCancel.resolve();
    f.owner.cancel("shutdown", Date.now() + 1_000);
    await Promise.allSettled([running]);
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
  }
});

test("without Stop an ordinary launch failure still selects the next healthy binding", async () => {
  const agent = new PlanAgent(),
    f = await fixture(agent, true);
  agent.result.resolve(f.valid);
  try {
    const result = await f.start();
    expect(f.creates.map((request) => request.provider)).toEqual(["claude/opus", "codex/gpt-5.5"]);
    expect(result.binding).toBe("codex/gpt-5.5");
    expect(result.agentId).toBe(agent.id);
  } finally {
    f.owner.cancel("shutdown", Date.now() + 1_000);
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
  }
});
