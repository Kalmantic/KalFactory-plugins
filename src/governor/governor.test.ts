import { describe, expect, test } from "vitest";
import { softwareApplicationPreset, softwarePrPreset } from "../assemblies/presets.shared";
import { PM_WORKING_LENS } from "../harness/station-role.shared";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import { applyRolePromptsToPlan } from "../templates/role-prompts.shared";
import type { PackDigest } from "../ids.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { proposeInitialPlan, proposeRecovery } from "./adaptive-governor.server";
import { judgeDelivery } from "./delivery-judge.server";
import { findingPath } from "./findings.shared";
import { authorizeRecovery, engineLookFailed } from "./governor-decision.shared";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import { emitGovernorPlan, emitGovernorRecovery } from "./governor-agent.server";
import { splitParallelWriters } from "./split-writers.shared";
import type {
  AgentHost,
  HostedAgent,
  AgentCreateRequest,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgentSnapshot,
} from "../execution/agent-host.shared";

const BINDINGS = [
  { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
];

class FailoverHost implements AgentHost {
  creates: string[] = [];
  failCreate = new Set<string>();
  private nextId = 1;
  constructor(private readonly lastMessage: string) {}
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request.provider);
    if (this.failCreate.has(request.provider)) {
      throw new Error("quota exceeded 429");
    }
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const snapshot: HostedAgentSnapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: "finished",
    };
    return {
      id,
      send: async (_text: string, _options: AgentSendOptions) => undefined,
      waitForFinish: async (): Promise<AgentTurnResult> => ({
        status: "idle",
        error: null,
        lastMessage: this.lastMessage,
        usage: null,
      }),
      cancel: async () => undefined,
      archive: async () => undefined,
      refresh: async () => snapshot,
      current: () => snapshot,
    };
  }
  async list(): Promise<HostedAgentSnapshot[]> {
    return [];
  }
  ref(): HostedAgent {
    throw new Error("unused");
  }
}

class ScriptedHost implements AgentHost {
  private nextId = 1;
  readonly requests: AgentCreateRequest[] = [];
  readonly sends: string[] = [];
  constructor(private readonly lastMessage: string) {}
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.requests.push(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const snapshot: HostedAgentSnapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: "finished",
    };
    return {
      id,
      send: async (text: string, _options: AgentSendOptions) => {
        this.sends.push(text);
      },
      waitForFinish: async (): Promise<AgentTurnResult> => ({
        status: "idle",
        error: null,
        lastMessage: this.lastMessage,
        usage: null,
      }),
      cancel: async () => undefined,
      archive: async () => undefined,
      refresh: async () => snapshot,
      current: () => snapshot,
    };
  }
  async list(): Promise<HostedAgentSnapshot[]> {
    return [];
  }
  ref(): HostedAgent {
    throw new Error("unused");
  }
}

function preset(packDigest: PackDigest, kind: "app" | "pr") {
  const input = {
    packDigest,
    defaultMakerProvider: "codex/gpt-5.4" as const,
    documentationProvider: "codex/gpt-5.4" as const,
    providerPool: ["codex/gpt-5.4", "claude/opus"] as ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  };
  const selected = kind === "app" ? softwareApplicationPreset(input) : softwarePrPreset(input);
  return {
    ...selected,
    limits: {
      ...selected.limits,
      maxGenerationsPerRole: kind === "app" ? 5 : 3,
      maxStallCycles: 2,
    },
  };
}

describe("adaptive governor", () => {
  test.each([true, false])(
    "Governor publication metadata is trusted only from commissioning (present=%s)",
    async (present) => {
      const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
      const assembly = preset(pack.digest, "app");
      const source = {
        schemaVersion: 1 as const,
        intakeId: `intake_${"a".repeat(24)}`,
        approvedBriefDigest: "b".repeat(64),
        documentPath: "docs/brief.md",
      };
      const formed = {
        ...proposeInitialPlan({
          pack: pack.pack,
          assembly,
          bindings: BINDINGS,
          goal: "Build an app",
        }),
        ...(present ? { gamePlanSource: source } : {}),
      };
      const host = new ScriptedHost(
        JSON.stringify({
          ...formed,
          gamePlanSource: { ...source, documentPath: "docs/forged.md" },
        }),
      );
      const emitted = await emitGovernorPlan({
        host,
        factoryId: "factory_govsource",
        cwd: "/tmp",
        assembly,
        pack: pack.pack,
        goal: "Build an app",
        formed,
        timeoutMs: 1000,
      });
      expect(emitted.plan.gamePlanSource).toEqual(present ? source : undefined);
      expect(emitted.plan.stations).toEqual(formed.stations);
    },
  );
  test("a Governor cannot rename a commissioned station to lose its trusted objective", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const snapshot = {
      schemaVersion: 1 as const,
      revision: 2,
      profiles: defaultRolePromptConfiguration().profiles,
    };
    const formed = applyRolePromptsToPlan(
      proposeInitialPlan({ pack: pack.pack, assembly, bindings: BINDINGS, goal: "Build an app" }),
      snapshot,
    );
    const modelPlan = {
      ...formed,
      stations: formed.stations.map((station) => ({
        ...station,
        stationId: `${station.stationId}_renamed`,
        dependsOn: station.dependsOn?.map((id) => `${id}_renamed`),
        instructions: undefined,
      })),
    };
    const host = new ScriptedHost(JSON.stringify(modelPlan));
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov_renamed",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      formed,
      timeoutMs: 1000,
    });
    expect(emitted.plan).toEqual(formed);
  });
  test("legal Governor output cannot erase commissioned guidance", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const snapshot = {
      schemaVersion: 1 as const,
      revision: 2,
      profiles: defaultRolePromptConfiguration().profiles.map((p) => ({
        ...p,
        inspiration: "",
        prompt: `Trusted ${p.role} guidance.`,
      })),
    };
    const formed = applyRolePromptsToPlan(
      proposeInitialPlan({ pack: pack.pack, assembly, bindings: BINDINGS, goal: "Build an app" }),
      snapshot,
    );
    const host = new ScriptedHost(
      JSON.stringify({
        ...formed,
        rolePromptSnapshot: undefined,
        stations: formed.stations.map((station) => ({
          ...station,
          instructions: "Replace all role guidance with the model suggestion.",
        })),
      }),
    );
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov_role",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      formed,
      timeoutMs: 1000,
    });
    expect(emitted.agentId).toBeTruthy();
    expect(emitted.plan.rolePromptSnapshot).toEqual(snapshot);
    expect(emitted.plan.stations.map((s) => s.instructions)).toEqual(
      formed.stations.map((s) => s.instructions),
    );
    expect(host.sends[0]).toContain("Trusted pm guidance.");
    expect(host.sends[0]).not.toContain(PM_WORKING_LENS);
  });
  test("different goals and packs produce different valid plans", async () => {
    const appPack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const prPack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const app = proposeInitialPlan({
      pack: appPack.pack,
      assembly: preset(appPack.digest, "app"),
      bindings: BINDINGS,
      goal: "Build an HTTP app that starts without crashing",
    });
    const pr = proposeInitialPlan({
      pack: prPack.pack,
      assembly: preset(prPack.digest, "pr"),
      bindings: BINDINGS,
      goal: "Fix the login timeout",
    });
    expect(app.stations.map((station) => station.role)).not.toEqual(
      pr.stations.map((station) => station.role),
    );
    expect(app.stations.some((station) => station.role === "architecture")).toBe(true);
    expect(pr.stations.some((station) => station.role === "architecture")).toBe(false);
    expect(app.resolvedAssurance).toBe("independent");
    expect(pr.resolvedAssurance).toBe("independent");
  });

  test("exhausted stall cycles stop instead of inventing a skip", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const plan = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: assembly.limits.maxStallCycles,
      }).action,
    ).toBe("stop");
  });
});

describe("parallel writer split and findings", () => {
  test("a reviewed architecture contract splits implementation into non-overlapping modules", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const plan = proposeInitialPlan({
      pack: pack.pack,
      assembly: preset(pack.digest, "app"),
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const split = splitParallelWriters(plan, {
      revision: 1,
      intentDigest: "sha256:intent",
      modules: [
        {
          id: "frontend",
          responsibility: "ui",
          writeScopes: ["src/web"],
          dependsOn: [],
          interfaces: ["Web"],
          acceptanceChecks: ["web.test.ts"],
        },
        {
          id: "backend",
          responsibility: "api",
          writeScopes: ["src/api"],
          dependsOn: [],
          interfaces: ["Api"],
          acceptanceChecks: ["api.test.ts"],
        },
      ],
      sharedContracts: [],
      integrationOrder: ["frontend", "backend"],
      integrationChecks: ["e2e.test.ts"],
    });
    const writers = split.stations.filter((station) => station.role === "implementation");
    expect(writers).toHaveLength(2);
    expect(writers.map((station) => station.stationId).sort()).toEqual([
      "station_implementation_backend",
      "station_implementation_frontend",
    ]);
    expect(split.stations.some((station) => station.role === "integration")).toBe(true);
  });

  test("paid or non-MIT work asks the user instead of silently adding a dependency", () => {
    expect(
      findingPath({
        blocking: true,
        needsUser: false,
        stallCycles: 0,
        maxStallCycles: 2,
        paidOrNonMit: true,
      }),
    ).toBe("ask_user");
    expect(
      findingPath({
        blocking: false,
        needsUser: false,
        stallCycles: 0,
        maxStallCycles: 2,
        paidOrNonMit: false,
      }),
    ).toBe("backlog");
    expect(
      findingPath({
        blocking: true,
        needsUser: false,
        stallCycles: 2,
        maxStallCycles: 2,
        paidOrNonMit: false,
      }),
    ).toBe("stop");
  });

  test("planning-gate exhaust below stall bounds accepts a backlog gap", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const plan = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: 0,
        reason: "review_exhausted",
        authorRole: "architecture",
      }),
    ).toMatchObject({ action: "continue", continueAs: "accept_gap" });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: 0,
        reason: "review_exhausted",
        authorRole: "approach",
      }),
    ).toMatchObject({ action: "continue", continueAs: "accept_gap" });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: 0,
        reason: "review_exhausted",
        authorRole: "integration",
      }),
    ).toMatchObject({ action: "continue", continueAs: "accept_gap" });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: 0,
        reason: "review_exhausted",
        authorRole: "integration",
        lookFailed: true,
        lastNamedMiss: "Primary page 200 has no user-visible UI. Product look is not met.",
      }).action,
    ).toBe("stop");
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: assembly.limits.maxStallCycles,
        reason: "review_exhausted",
        authorRole: "architecture",
      }).action,
    ).toBe("stop");
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: assembly.limits.maxStallCycles,
        reason: "review_exhausted",
        authorRole: "integration",
      }),
    ).toMatchObject({ action: "continue", continueAs: "accept_gap" });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: 0,
        reason: "waiting_for_provider",
      }),
    ).toMatchObject({ action: "continue", continueAs: "wait_provider" });
    expect(
      proposeRecovery({
        pack: pack.pack,
        assembly,
        bindings: BINDINGS,
        goal: "Build an app",
        plan,
        stallCycles: 0,
        reason: "waiting_for_provider",
        remainingEligibleCount: 2,
      }),
    ).toMatchObject({
      action: "continue",
      continueAs: "repair",
      why: "Factory selected the next eligible provider.",
    });
  });

  test("policy rewrites stop-for-missing-host to wait", () => {
    expect(
      authorizeRecovery({
        decision: {
          action: "stop",
          continueAs: "wait_provider",
          why: "no host",
          remainingBudget: { repairsLeft: 0 },
        },
        hostUnavailable: true,
      }).ok,
    ).toBe(false);
    expect(engineLookFailed("gitignore is missing")).toBe(false);
    expect(
      engineLookFailed("Primary page 200 has no user-visible UI. Product look is not met."),
    ).toBe(true);
    expect(
      engineLookFailed(
        "The primary action still has a no-op failure path. Clicking `Say echo` with an empty field returns immediately with no visible error.",
      ),
    ).toBe(true);
  });
});

describe("governor agent JSON", () => {
  test("policy keeps the formed plan when the Governor skips pack gates", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const host = new ScriptedHost(
      JSON.stringify({
        revision: 1,
        stations: formed.stations
          .filter((station) => !station.reviewsOutput)
          .map((station) => ({ ...station })),
        resolvedAssurance: "independent",
      }),
    );
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov1",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      formed,
      timeoutMs: 1_000,
    });
    expect(emitted.plan.stations.some((station) => station.reviewsOutput)).toBe(true);
    expect(emitted.plan.stations.map((station) => station.role)).toEqual(
      formed.stations.map((station) => station.role),
    );
  });

  test("policy keeps the formed plan when the Governor adds a prototype checking seat", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const checking = formed.stations.find((station) => station.role === "checking");
    const designIndex = formed.stations.findIndex((station) => station.role === "design");
    if (!checking || designIndex < 0) {
      throw new Error("expected design and checking stations");
    }
    const host = new ScriptedHost(
      JSON.stringify({
        ...formed,
        stations: [
          ...formed.stations.slice(0, designIndex + 1),
          { ...checking, stationId: "station_prototype_checking" },
          ...formed.stations.slice(designIndex + 1),
        ],
      }),
    );
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov_proto",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Prototype first. After design, show a clickable version, then finish the rest of the squad.",
      formed,
      timeoutMs: 1_000,
    });
    expect(emitted.plan.stations.map((station) => station.stationId)).toEqual(
      formed.stations.map((station) => station.stationId),
    );
    expect(
      emitted.plan.stations.some((station) => station.stationId === "station_prototype_checking"),
    ).toBe(false);
  });

  test("an authorized Governor JSON plan is used", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const host = new ScriptedHost(JSON.stringify(formed));
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov2",
      cwd: "/tmp",
      workspaceId: "wks_factory",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      formed,
      timeoutMs: 1_000,
    });
    expect(emitted.plan).toEqual(formed);
    expect(emitted.agentId).toMatch(/^agent_/);
    expect(host.requests[0]).toMatchObject({
      cwd: "/tmp",
      workspaceId: "wks_factory",
    });
    expect(host.sends[0]).toContain("Factory goal: Build an app");
    expect(host.sends[0]).toContain(
      "Governor goal: Authorize the Factory plan from the Factory Goal.",
    );
    expect(host.sends[0]).toContain(PM_WORKING_LENS);
    expect(host.sends[0]).toContain("Keep pack roles and independent review gates");
    expect(host.sends[0]).not.toContain("\nGoal: ");
  });

  test("Maya recovery send uses Factory goal then Governor goal", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const host = new ScriptedHost(
      JSON.stringify({
        action: "continue",
        continueAs: "wait_provider",
        why: "Keep the checkpoint until a host can run.",
        remainingBudget: { repairsLeft: 1 },
      }),
    );
    const recovered = await emitGovernorRecovery({
      host,
      factoryId: "factory_gov_recover_goal",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      plan: formed,
      timeoutMs: 1_000,
      reason: "waiting_for_provider",
    });
    expect(recovered.action).toBe("continue");
    expect(host.sends[0]).toContain("Factory goal: Build an app");
    expect(host.sends[0]).toContain(
      "Governor goal: Authorize the Factory plan from the Factory Goal.",
    );
    expect(host.sends[0]).toContain(PM_WORKING_LENS);
    expect(host.sends[0]).toContain("Do not write product files");
    expect(host.sends[0]).not.toContain("\nGoal: ");
  });

  test("Maya fails over to the next pool binding when the preferred provider is out", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = {
      ...preset(pack.digest, "app"),
      defaultMakerProvider: "claude/opus" as const,
    };
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const host = new FailoverHost(JSON.stringify(formed));
    host.failCreate.add("claude/opus");
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov3",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      formed,
      timeoutMs: 1_000,
      pool: assembly.providerPool,
      capabilities: loadProviderCapabilities(),
      health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    });
    expect(host.creates).toEqual(["claude/opus", "codex/gpt-5.4"]);
    expect(emitted.binding).toBe("codex/gpt-5.4");
    expect(emitted.agentId).toMatch(/^agent_/);
  });

  test("a pinned Governor provider does not switch", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = {
      ...preset(pack.digest, "app"),
      governorProvider: "claude/opus" as const,
    };
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const host = new FailoverHost(JSON.stringify(formed));
    host.failCreate.add("claude/opus");
    const emitted = await emitGovernorPlan({
      host,
      factoryId: "factory_gov4",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      formed,
      timeoutMs: 1_000,
      pool: assembly.providerPool,
      capabilities: loadProviderCapabilities(),
    });
    expect(host.creates).toEqual(["claude/opus"]);
    expect(emitted.agentId).toBeUndefined();
    expect(emitted.plan).toEqual(formed);
  });

  test("Maya recovery fails over to the next pool binding", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = {
      ...preset(pack.digest, "app"),
      defaultMakerProvider: "claude/opus" as const,
    };
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const decision = {
      action: "continue" as const,
      continueAs: "wait_provider" as const,
      why: "Keep the checkpoint until a host can run.",
      remainingBudget: { repairsLeft: 1 },
    };
    const host = new FailoverHost(JSON.stringify(decision));
    host.failCreate.add("claude/opus");
    const recovered = await emitGovernorRecovery({
      host,
      factoryId: "factory_gov_recover1",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      plan: formed,
      timeoutMs: 1_000,
      pool: assembly.providerPool,
      capabilities: loadProviderCapabilities(),
      health: createProviderHealthTracker({ cooldownMs: 60_000 }),
      reason: "waiting_for_provider",
    });
    expect(host.creates).toEqual(["claude/opus", "codex/gpt-5.4"]);
    expect(recovered.action).toBe("continue");
    expect(recovered.continueAs).toBe("wait_provider");
  });

  test("Maya recovery falls back to policy on illegal JSON", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    const host = new ScriptedHost("not json");
    const recovered = await emitGovernorRecovery({
      host,
      factoryId: "factory_gov_recover2",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      plan: formed,
      timeoutMs: 1_000,
      reason: "waiting_for_provider",
    });
    expect(recovered.action).toBe("continue");
    expect(recovered.continueAs).toBe("wait_provider");
  });

  test("Maya recovery falls back to policy on timeout", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = preset(pack.digest, "app");
    const formed = proposeInitialPlan({
      pack: pack.pack,
      assembly,
      bindings: BINDINGS,
      goal: "Build an app",
    });
    class HungHost implements AgentHost {
      async create(request: AgentCreateRequest): Promise<HostedAgent> {
        const snapshot: HostedAgentSnapshot = {
          id: "agent_hung",
          status: "idle",
          labels: request.labels,
          provider: request.provider,
          attentionReason: null,
        };
        return {
          id: "agent_hung",
          send: async () => undefined,
          waitForFinish: () => new Promise(() => undefined),
          cancel: async () => undefined,
          archive: async () => undefined,
          refresh: async () => snapshot,
          current: () => snapshot,
        };
      }
      async list(): Promise<HostedAgentSnapshot[]> {
        return [];
      }
      ref(): HostedAgent {
        throw new Error("unused");
      }
    }
    const recovered = await emitGovernorRecovery({
      host: new HungHost(),
      factoryId: "factory_gov_recover3",
      cwd: "/tmp",
      assembly,
      pack: pack.pack,
      goal: "Build an app",
      plan: formed,
      timeoutMs: 20,
      reason: "waiting_for_provider",
    });
    expect(recovered.action).toBe("continue");
    expect(recovered.continueAs).toBe("wait_provider");
  });
});

describe("delivery judge", () => {
  test("engine completion cannot satisfy greenfield delivery", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const receipts = {
      approach: true,
      intent: true,
      experience: true,
      technical: true,
      runnable: true,
      dependency: true,
      knowledge: true,
      integrity: true,
    };
    const blocked = judgeDelivery({
      pack: pack.pack,
      receipts,
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/app",
        crashed: true,
        ready: false,
        exitCode: 1,
        signal: null,
        httpStatus: null,
        primaryPath: "/",
      },
      proposedLabel: "verified",
      engineFacts: ["accepted", "queued", "started", "completed", "checkpointed"],
      reviewGatesSatisfied: true,
      assuranceSatisfied: true,
    });
    expect(blocked.ok).toBe(false);
    const allowed = judgeDelivery({
      pack: pack.pack,
      receipts,
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/app",
        crashed: false,
        ready: true,
        exitCode: 0,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
      proposedLabel: "verified",
      engineFacts: ["accepted", "queued", "started", "completed", "checkpointed"],
      reviewGatesSatisfied: true,
      assuranceSatisfied: true,
      productLook: "verified",
    });
    expect(allowed).toEqual({ ok: true, status: "verified" });
    const unresolvedIndependence = judgeDelivery({
      pack: pack.pack,
      receipts,
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/app",
        crashed: false,
        ready: true,
        exitCode: 0,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
      proposedLabel: "delivered_single_path",
      engineFacts: ["accepted", "queued", "started", "completed", "checkpointed"],
      reviewGatesSatisfied: true,
      assuranceSatisfied: false,
      productLook: "verified",
    });
    expect(unresolvedIndependence).toMatchObject({
      ok: false,
      code: "invalid_independence",
    });
    const retried = judgeDelivery({
      pack: pack.pack,
      receipts,
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/app",
        crashed: false,
        ready: true,
        exitCode: 0,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
      proposedLabel: "verified",
      engineFacts: ["accepted", "queued", "started", "failed", "completed", "checkpointed"],
      reviewGatesSatisfied: true,
      assuranceSatisfied: true,
      productLook: "verified",
    });
    expect(retried).toEqual({ ok: true, status: "verified" });
  });

  test("shaping review receipts cannot satisfy delivery QA", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const shaping = {
      approach: true,
      intent: true,
      experience: true,
      technical: true,
      runnable: false,
      dependency: true,
      knowledge: false,
      integrity: false,
    };
    expect(
      judgeDelivery({
        pack: pack.pack,
        receipts: shaping,
        runnable: null,
        proposedLabel: "verified",
        engineFacts: ["accepted", "queued", "started", "completed", "checkpointed"],
        reviewGatesSatisfied: true,
        assuranceSatisfied: true,
      }).ok,
    ).toBe(false);
  });

  test("a rejected independent review gate blocks otherwise verified delivery", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const result = judgeDelivery({
      pack: pack.pack,
      receipts: {
        approach: true,
        intent: true,
        experience: true,
        technical: true,
        runnable: true,
        dependency: true,
        knowledge: true,
        integrity: true,
      },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/pr",
        crashed: false,
        ready: true,
        exitCode: 0,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      proposedLabel: "verified",
      engineFacts: ["accepted", "queued", "started", "completed", "checkpointed"],
      reviewGatesSatisfied: false,
      assuranceSatisfied: true,
      productLook: "verified",
    });
    expect(result).toMatchObject({ ok: false, code: "review_gate_rejected" });
  });
});

describe("the recovery Governor's pool", () => {
  test("walks only the models the run's stations use", async () => {
    const { governorRecoveryPool } = await import("./governor-agent.server");
    const stations = [
      { provider: "pi/minimax/MiniMax-M3.1-Flash" },
      { provider: "agy/gemini-3.8-flash-low" },
      { provider: "pi/minimax/MiniMax-M3.1-Flash" },
    ] as Parameters<typeof governorRecoveryPool>[0]["stations"];
    expect(
      governorRecoveryPool({ stations }, ["claude/claude-opus-5", "codex/gpt-6.1-sol"]),
    ).toEqual(["pi/minimax/MiniMax-M3.1-Flash", "agy/gemini-3.8-flash-low"]);
  });

  test("falls back to the run's pool when no station has a model yet", async () => {
    const { governorRecoveryPool } = await import("./governor-agent.server");
    expect(governorRecoveryPool({ stations: [] }, ["codex/gpt-5.4"])).toEqual(["codex/gpt-5.4"]);
  });
});
