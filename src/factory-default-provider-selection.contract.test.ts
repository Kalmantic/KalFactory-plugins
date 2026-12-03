import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { createFactoryLaunchService } from "./factory-launch.server";
import { prRequirementLaunchInput } from "./factory-pr-launcher.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { saveMachineSettings } from "./harness/machine-instances.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { factoryProviderSelectionSnapshot } from "./provider-selection.server";
import { loadFactory } from "./recovery/local-fs.server";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { providerPreflightApi } from "./test-fixtures/provider-preflight-api";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

const PI_DEFAULT = "pi/minimax/MiniMax-M3" as const;
const PI_NONDEFAULT = "pi/minimax/MiniMax-M2.7" as const;
const PI_CN_VISION = "pi/zai-coding-cn/glm-4.6v" as const;
const GOOSE_DEFAULT = "factory-goose/zai_coding_plan/glm-5.3" as const;

beforeEach(async () => {
  const openkalsHome = await realpath(
    await mkdtemp(path.join(tmpdir(), "factory-provider-contract-home-")),
  );
  roots.push(openkalsHome);
  vi.stubEnv("OPENKALS_HOME", openkalsHome);
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

class PassiveAgent implements HostedAgent {
  readonly snapshot: HostedAgentSnapshot;
  private finish: ((result: AgentTurnResult) => void) | null = null;

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
  ) {
    this.snapshot = {
      id,
      provider: request.provider,
      labels: request.labels,
      status: "idle",
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    return await new Promise<AgentTurnResult>((resolve) => {
      this.finish = resolve;
    });
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
    this.finish?.({ status: "idle", error: null, lastMessage: null, usage: null });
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

class PassiveHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  private readonly agents = new Map<string, PassiveAgent>();

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const agent = new PassiveAgent(`agent_${this.creates.length}`, request);
    this.agents.set(agent.id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Unknown passive agent ${id}`);
    return agent;
  }
}

function providerCatalog(
  cwd: string,
  piDefaultInput:
    | typeof PI_DEFAULT
    | typeof PI_NONDEFAULT
    | (() => typeof PI_DEFAULT | typeof PI_NONDEFAULT) = PI_DEFAULT,
  options: { piM3Available?: () => boolean; piM3Provider?: () => string } = {},
) {
  const snapshot = async () => {
    const piDefault = typeof piDefaultInput === "function" ? piDefaultInput() : piDefaultInput;
    return {
      entries: [
        {
          provider: "pi",
          status: "ready" as const,
          enabled: true,
          models: [
            {
              id: "minimax/MiniMax-M3",
              isDefault: piDefault === PI_DEFAULT,
              isSelectable: true,
              metadata: {
                factoryManagedGoalContext: true,
                provider: options.piM3Provider?.() ?? "minimax",
                modelId: "MiniMax-M3",
              },
            },
            {
              id: "minimax/MiniMax-M2.7",
              isDefault: piDefault === PI_NONDEFAULT,
              isSelectable: true,
              metadata: {
                factoryManagedGoalContext: true,
                provider: "minimax",
                modelId: "MiniMax-M2.7",
              },
            },
            {
              id: "zai-coding-cn/glm-4.6v",
              isSelectable: true,
              metadata: {
                factoryManagedGoalContext: true,
                provider: "zai",
                modelId: "glm-4.6v",
              },
            },
          ].filter(
            (model) => model.id !== "minimax/MiniMax-M3" || options.piM3Available?.() !== false,
          ),
        },
        {
          provider: "factory-goose",
          status: "ready" as const,
          enabled: true,
          models: [
            {
              id: "zai_coding_plan/glm-5.3",
              isDefault: true,
              isSelectable: true,
              metadata: {
                factoryGoose: true,
                provider: "zai",
                backend: "zai_coding_plan",
                modelId: "glm-5.3",
              },
            },
          ],
        },
      ],
    };
  };
  return providerPreflightApi({
    providers: {
      snapshot,
      listUsage: async () => ({ fetchedAt: "2026-11-07T00:00:00.000Z", providers: [] }),
    },
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: cwd }) }) as never,
    },
  });
}

async function gitRepo(prefix: string) {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  roots.push(cwd);
  await execFileAsync("git", ["init", "-q", "-b", "main"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "provider selection contract\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-qm", "base"],
    { cwd },
  );
  return cwd;
}

async function loadedSnapshot(cwd: string, factoryId: string) {
  const loaded = await loadFactory(await resolveGitCommonDir(cwd), factoryId);
  expect(loaded.health).toBe("valid");
  if (loaded.health !== "valid" || !loaded.snapshot)
    throw new Error("Factory did not persist a readable ledger");
  return loaded.snapshot;
}

describe.sequential("default provider selection contracts", () => {
  test("normal Factory formation uses only each provider's advertised default binding", async () => {
    const cwd = await gitRepo("factory-default-selection-");
    const runtime = createFactoryRuntime({
      host: new PassiveHost(),
      openkals: providerCatalog(cwd),
      skipLiveModes: false,
    });
    try {
      const formed = await runtime.start({
        cwd,
        workspaceId: "wks_defaults",
        goal: "Form a normal software Factory without choosing a model",
        packId: "software-application.v1",
      });
      const persisted = await loadedSnapshot(cwd, formed.factoryId);
      const assembly = persisted.assembly;
      expect(assembly.providerPool).toEqual([GOOSE_DEFAULT, PI_DEFAULT]);
      expect(assembly.providerSelection).toEqual({
        schemaVersion: 1,
        automaticDefaults: [GOOSE_DEFAULT, PI_DEFAULT],
        explicitBindings: [],
      });
      const stations = persisted.plan?.stations ?? [];
      expect(stations.map((station) => station.sourceRole ?? station.role)).toEqual([
        "discovery",
        "research",
        "design",
        "approach",
        "approachReview",
        "architecture",
        "architectureReview",
        "implementation",
        "integration",
        "checking",
        "documentation",
        "handoff",
      ]);
      expect(new Set(stations.map((station) => station.provider))).toEqual(
        new Set([GOOSE_DEFAULT, PI_DEFAULT]),
      );
      expect(
        stations
          .filter(
            (station) =>
              (station.sourceRole ?? station.role) === "documentation" ||
              (station.sourceRole ?? station.role) === "handoff",
          )
          .map((station) => [station.sourceRole ?? station.role, station.provider]),
      ).toEqual([
        ["documentation", PI_DEFAULT],
        ["handoff", PI_DEFAULT],
      ]);
      expect(
        stations.every(
          (station) => station.provider !== PI_NONDEFAULT && station.provider !== PI_CN_VISION,
        ),
      ).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  });

  test("an explicit API pool still authorizes exact non-default bindings", async () => {
    const cwd = await gitRepo("factory-explicit-selection-");
    const runtime = createFactoryRuntime({
      host: new PassiveHost(),
      openkals: providerCatalog(cwd),
      skipLiveModes: false,
    });
    try {
      const formed = await runtime.start({
        cwd,
        workspaceId: "wks_explicit",
        goal: "Form a Factory with an explicit non-default provider pool",
        packId: "software-application.v1",
        defaultMakerProvider: PI_NONDEFAULT,
        providerPool: [PI_NONDEFAULT, PI_CN_VISION, GOOSE_DEFAULT],
      });
      const assembly = (await loadedSnapshot(cwd, formed.factoryId)).assembly;
      expect(assembly.defaultMakerProvider).toBe(PI_NONDEFAULT);
      expect(assembly.providerPool).toEqual([
        PI_NONDEFAULT,
        PI_CN_VISION,
        GOOSE_DEFAULT,
        PI_DEFAULT,
      ]);
      expect(assembly.providerSelection).toEqual({
        schemaVersion: 1,
        automaticDefaults: [GOOSE_DEFAULT, PI_DEFAULT],
        explicitBindings: [GOOSE_DEFAULT, PI_NONDEFAULT, PI_CN_VISION],
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("a workflow's required default model is the run's maker default, so the Governor follows it", async () => {
    const cwd = await gitRepo("factory-template-default-maker-");
    await writePendingFactoryTemplate(cwd, {
      ...APP_MAKER_CHECKER_TEMPLATE,
      defaultModelChoice: { mode: "require" as const, binding: PI_NONDEFAULT },
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) => ({
        ...station,
        modelChoice: { mode: "require" as const, binding: PI_NONDEFAULT },
      })),
    });
    const runtime = createFactoryRuntime({
      host: new PassiveHost(),
      openkals: providerCatalog(cwd),
      skipLiveModes: false,
    });
    try {
      const formed = await runtime.start({
        cwd,
        workspaceId: "wks_template_default",
        goal: "Run the whole workflow on the model it requires",
        packId: "app-maker-checker.v1",
      });
      const assembly = (await loadedSnapshot(cwd, formed.factoryId)).assembly;
      expect(assembly.governorProvider).toBe("auto");
      expect(assembly.defaultMakerProvider).toBe(PI_NONDEFAULT);
    } finally {
      await runtime.shutdown();
    }
  });

  test("a workflow's required default model outranks a pinned Settings slot", async () => {
    await saveMachineSettings({
      maxParallelInstances: 2,
      slots: [
        { makerProvider: PI_DEFAULT, checkerProvider: null },
        { makerProvider: null, checkerProvider: null },
      ],
    });
    const cwd = await gitRepo("factory-template-default-over-slot-");
    await writePendingFactoryTemplate(cwd, {
      ...APP_MAKER_CHECKER_TEMPLATE,
      defaultModelChoice: { mode: "require" as const, binding: PI_NONDEFAULT },
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) => ({
        ...station,
        modelChoice: { mode: "require" as const, binding: PI_NONDEFAULT },
      })),
    });
    const runtime = createFactoryRuntime({
      host: new PassiveHost(),
      openkals: providerCatalog(cwd),
      skipLiveModes: false,
    });
    try {
      const formed = await runtime.start({
        cwd,
        workspaceId: "wks_template_over_slot",
        goal: "Run the whole workflow on the model it requires",
        packId: "app-maker-checker.v1",
      });
      const assembly = (await loadedSnapshot(cwd, formed.factoryId)).assembly;
      expect(assembly.defaultMakerProvider).toBe(PI_NONDEFAULT);
    } finally {
      await runtime.shutdown();
    }
  });

  test("a user slot equal to the old default stays explicit when the catalog default changes", async () => {
    const pinnedCwd = await gitRepo("factory-slot-selection-");
    await saveMachineSettings({
      maxParallelInstances: 1,
      slots: [{ makerProvider: PI_DEFAULT, checkerProvider: null }],
    });
    const pinnedRuntime = createFactoryRuntime({
      host: new PassiveHost(),
      openkals: providerCatalog(pinnedCwd, PI_NONDEFAULT),
      skipLiveModes: false,
    });
    try {
      const formed = await pinnedRuntime.start({
        cwd: pinnedCwd,
        workspaceId: "wks_pinned_default",
        goal: "Keep the user-pinned model after the provider default changes",
        packId: "software-application.v1",
      });
      const assembly = (await loadedSnapshot(pinnedCwd, formed.factoryId)).assembly;
      expect(assembly.defaultMakerProvider).toBe(PI_DEFAULT);
      expect(assembly.providerSelection).toEqual({
        schemaVersion: 1,
        automaticDefaults: [GOOSE_DEFAULT, PI_NONDEFAULT],
        explicitBindings: [PI_DEFAULT],
      });
    } finally {
      await pinnedRuntime.shutdown();
    }

    await rm(path.join(process.env.OPENKALS_HOME!, "plugins", "software-factory", "machine.json"));
    const automaticCwd = await gitRepo("factory-new-default-selection-");
    const automaticRuntime = createFactoryRuntime({
      host: new PassiveHost(),
      openkals: providerCatalog(automaticCwd, PI_NONDEFAULT),
      skipLiveModes: false,
    });
    try {
      const formed = await automaticRuntime.start({
        cwd: automaticCwd,
        workspaceId: "wks_new_default",
        goal: "Follow the provider's new default without a user pin",
        packId: "software-application.v1",
      });
      const assembly = (await loadedSnapshot(automaticCwd, formed.factoryId)).assembly;
      expect(assembly.defaultMakerProvider).toBe(PI_NONDEFAULT);
      expect(assembly.providerSelection).toEqual({
        schemaVersion: 1,
        automaticDefaults: [GOOSE_DEFAULT, PI_NONDEFAULT],
        explicitBindings: [],
      });
    } finally {
      await automaticRuntime.shutdown();
    }
  });

  test("normal public requirement PR launch does not masquerade the whole catalog as explicit", async () => {
    const cwd = await gitRepo("factory-public-pr-defaults-");
    const host = new PassiveHost();
    const runtime = createFactoryRuntime({
      host,
      openkals: providerCatalog(cwd),
      skipLiveModes: false,
    });
    const service = createFactoryLaunchService({
      runtime,
      persistence: null,
      writeTemplate: async () => undefined,
      verifyOwnedReview: async () => undefined,
    });
    const head = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
    try {
      const launched = await service.launch(
        prRequirementLaunchInput({
          requestId: "public-pr-default-selection",
          folder: {
            projectId: "project_provider_contract",
            rootPath: cwd,
            displayName: "Provider contract",
            projectKind: "git",
          },
          issueIdentifier: "ENG-123",
          goal: "Make one reviewed change without choosing a model",
        }),
        providerCatalog(cwd),
        {
          prepared: {
            workspaceId: "wks_public_pr",
            cwd,
            name: "Provider contract",
            ownership: {
              version: 1,
              kind: "factory_owned_review_worktree",
              sourceCwd: cwd,
              sourceRepoRoot: cwd,
              worktreeCwd: cwd,
              worktreeRoot: cwd,
              gitCommonDir: await resolveGitCommonDir(cwd),
              baseCommit: head,
              requestId: "public-pr-default-selection",
            },
          },
        },
      );
      expect(launched).toMatchObject({ ok: true, code: null, message: null });
      expect(launched.snapshot).not.toBeNull();
      const persisted = await loadedSnapshot(cwd, launched.snapshot!.factoryId);
      const assembly = persisted.assembly;
      expect(assembly.providerPool).toEqual([GOOSE_DEFAULT, PI_DEFAULT]);
      expect(assembly.providerSelection).toEqual({
        schemaVersion: 1,
        automaticDefaults: [GOOSE_DEFAULT, PI_DEFAULT],
        explicitBindings: [],
      });
      expect(new Set(persisted.plan?.stations.map((station) => station.provider))).toEqual(
        new Set([GOOSE_DEFAULT, PI_DEFAULT]),
      );
    } finally {
      await runtime.shutdown();
    }
  });

  test("a changed catalog default after review fails before Factory or agent creation", async () => {
    const cwd = await gitRepo("factory-stale-catalog-default-");
    const host = new PassiveHost();
    const runtime = createFactoryRuntime({
      host,
      openkals: providerCatalog(cwd, PI_NONDEFAULT),
      skipLiveModes: false,
    });
    const reviewed = factoryProviderSelectionSnapshot({
      automaticDefaults: [GOOSE_DEFAULT, PI_DEFAULT],
      explicitBindings: [],
      resolvedProviderClasses: {},
    });
    try {
      await expect(
        runtime.start({
          cwd,
          workspaceId: "wks_stale_catalog_default",
          goal: "Reject a changed default after review",
          packId: "software-application.v1",
          expectedProviderSelection: reviewed,
        }),
      ).rejects.toMatchObject({ code: "intake_provider_defaults_changed" });
      expect(host.creates).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test("a changed machine slot after review fails before Factory or agent creation", async () => {
    const cwd = await gitRepo("factory-stale-machine-slot-");
    const host = new PassiveHost();
    const runtime = createFactoryRuntime({
      host,
      openkals: providerCatalog(cwd),
      skipLiveModes: false,
    });
    const reviewed = factoryProviderSelectionSnapshot({
      automaticDefaults: [GOOSE_DEFAULT, PI_DEFAULT],
      explicitBindings: [],
      resolvedProviderClasses: {},
    });
    await saveMachineSettings({
      maxParallelInstances: 1,
      slots: [{ makerProvider: PI_NONDEFAULT, checkerProvider: null }],
    });
    try {
      await expect(
        runtime.start({
          cwd,
          workspaceId: "wks_stale_machine_slot",
          goal: "Reject a changed machine slot after review",
          packId: "software-application.v1",
          expectedProviderSelection: reviewed,
        }),
      ).rejects.toMatchObject({ code: "intake_provider_defaults_changed" });
      expect(host.creates).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test("dispatch does not replace a reviewed default that disappears after formation", async () => {
    const cwd = await gitRepo("factory-dispatch-default-race-");
    let currentDefault: typeof PI_DEFAULT | typeof PI_NONDEFAULT = PI_DEFAULT;
    let piM3Available = true;
    const host = new PassiveHost();
    const runtime = createFactoryRuntime({
      host,
      openkals: providerCatalog(cwd, () => currentDefault, {
        piM3Available: () => piM3Available,
      }),
      skipLiveModes: false,
    });
    try {
      const formed = await runtime.start({
        cwd,
        workspaceId: "wks_dispatch_default_race",
        goal: "Keep the reviewed provider binding frozen through dispatch",
        packId: "software-application.v1",
      });
      const formedLedger = await loadedSnapshot(cwd, formed.factoryId);
      expect(formedLedger.plan?.stations.some((station) => station.provider === PI_DEFAULT)).toBe(
        true,
      );

      currentDefault = PI_NONDEFAULT;
      piM3Available = false;
      await runtime.command({
        cwd,
        workspaceId: "wks_dispatch_default_race",
        factoryId: formed.factoryId,
        command: {
          id: `accept_after_default_change_${formed.factoryId}`,
          expectedRevision: formed.revision,
          kind: "accept_plan",
        },
      });

      let after = await runtime.snapshot({
        cwd,
        workspaceId: "wks_dispatch_default_race",
        factoryId: formed.factoryId,
      });
      for (let attempt = 0; attempt < 50 && after.status !== "waiting_for_provider"; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        after = await runtime.snapshot({
          cwd,
          workspaceId: "wks_dispatch_default_race",
          factoryId: formed.factoryId,
        });
      }
      expect(after.status).toBe("waiting_for_provider");
      expect(host.creates).toEqual([]);
      const afterLedger = await loadedSnapshot(cwd, formed.factoryId);
      expect(afterLedger.plan?.stations.some((station) => station.provider === PI_NONDEFAULT)).toBe(
        false,
      );
      expect(afterLedger.plan?.stations.some((station) => station.provider === PI_DEFAULT)).toBe(
        true,
      );
    } finally {
      await runtime.shutdown();
    }
  });

  test("dispatch waits when a reviewed binding's independence class changes", async () => {
    const cwd = await gitRepo("factory-dispatch-class-race-");
    let piM3Provider = "minimax";
    const host = new PassiveHost();
    const runtime = createFactoryRuntime({
      host,
      openkals: providerCatalog(cwd, PI_DEFAULT, {
        piM3Provider: () => piM3Provider,
      }),
      skipLiveModes: false,
    });
    try {
      const formed = await runtime.start({
        cwd,
        workspaceId: "wks_dispatch_class_race",
        goal: "Keep the reviewed provider class frozen through dispatch",
        packId: "software-application.v1",
      });
      const formedLedger = await loadedSnapshot(cwd, formed.factoryId);
      const reviewedClasses = new Set(
        formedLedger.plan?.stations
          .filter((station) => station.provider === PI_DEFAULT)
          .map((station) => station.independenceClass),
      );
      expect(reviewedClasses.size).toBe(1);

      piM3Provider = "changed-provider-class";
      await runtime.command({
        cwd,
        workspaceId: "wks_dispatch_class_race",
        factoryId: formed.factoryId,
        command: {
          id: `accept_after_class_change_${formed.factoryId}`,
          expectedRevision: formed.revision,
          kind: "accept_plan",
        },
      });

      let after = await runtime.snapshot({
        cwd,
        workspaceId: "wks_dispatch_class_race",
        factoryId: formed.factoryId,
      });
      for (let attempt = 0; attempt < 50 && after.status !== "waiting_for_provider"; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        after = await runtime.snapshot({
          cwd,
          workspaceId: "wks_dispatch_class_race",
          factoryId: formed.factoryId,
        });
      }
      expect(after.status).toBe("waiting_for_provider");
      expect(host.creates).toEqual([]);
      const afterLedger = await loadedSnapshot(cwd, formed.factoryId);
      expect(
        new Set(
          afterLedger.plan?.stations
            .filter((station) => station.provider === PI_DEFAULT)
            .map((station) => station.independenceClass),
        ),
      ).toEqual(reviewedClasses);
    } finally {
      await runtime.shutdown();
    }
  });
});
