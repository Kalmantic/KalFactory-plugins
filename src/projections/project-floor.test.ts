import { describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import { FactoryPlanSchema, StationAssignmentSchema } from "../contracts.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { LedgerSnapshot } from "../recovery/ledger-state.shared";
import { applyDeliveryReviewIntegrity, projectFloorSnapshot } from "./project-floor.shared";
import { stageIsReached } from "../factory-stages.shared";
import { GOVERNOR_TASK_ID } from "./watch-squads.shared";
import { applyOverlay } from "./floor-overlay.shared";
import { FactorySnapshotSchema } from "./factory-snapshot.shared";

function station(role: string, stationId: string) {
  return StationAssignmentSchema.parse({
    stationId,
    role,
    skillId: role,
    authority: "read",
    provider: "codex/gpt-5.4",
    independenceClass: "openai-codex",
    providerPin: "preferred",
    parallelizable: false,
    reviewsOutput: null,
  });
}

describe("projectFloorSnapshot", () => {
  test("keeps invalid persisted graph stations visible but never forecasts overall completion after overlay", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const maker = StationAssignmentSchema.parse({
      ...station("implementation", "station_implementation"),
      dependsOn: ["station_checking"],
    });
    const checker = StationAssignmentSchema.parse({
      ...station("checking", "station_checking"),
      dependsOn: ["station_implementation"],
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_invalidforecast",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "running",
      goal: "Build a small HTTP app",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [maker, checker],
      }),
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };

    const projected = projectFloorSnapshot(ledger);
    expect(projected.estimateGraphInvalid).toBe(true);
    expect(projected.watch.tasks.map((task) => task.id)).toEqual([
      GOVERNOR_TASK_ID,
      "station_implementation",
      "station_checking",
    ]);
    expect(projected.workEstimate?.stations).toContainEqual({
      id: "station_implementation",
      remainingMinutes: 90,
    });
    expect(projected.workEstimate?.overallMinutes).toBeNull();
    expect(FactorySnapshotSchema.parse(projected).estimateGraphInvalid).toBe(true);

    const overlaid = applyOverlay(projected, {
      piGoalNotice:
        "Native Pi goal mode is unavailable. Pi stations will use the existing goal context.",
      tasks: [
        { id: "station_implementation", status: "queued", dependsOn: [] },
        { id: "station_checking", status: "queued", dependsOn: [] },
      ],
    });
    expect(overlaid.watch.tasks).toHaveLength(3);
    expect(overlaid.workEstimate?.stations).toHaveLength(2);
    expect(overlaid.workEstimate?.overallMinutes).toBeNull();
    expect(FactorySnapshotSchema.parse(overlaid).workEstimate?.overallMinutes).toBeNull();
    expect(FactorySnapshotSchema.parse(overlaid).piGoalNotice).toContain("existing goal context");
  });

  test("projects the station identity name and charge layers to the Floor", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const identity = {
      name: "Integration Maker",
      charge: {
        layers: [
          { origin: "pack_lens" as const, text: "Build the product" },
          { origin: "goal_responsibility" as const, text: "Own the integrated path" },
        ],
        merged: "Build the product\n\nOwn the integrated path",
      },
    };
    const plan = FactoryPlanSchema.parse({
      revision: 1,
      resolvedAssurance: "single_path",
      stations: [
        StationAssignmentSchema.parse({
          ...station("implementation", "station_implementation"),
          name: "Template Name",
          identity,
        }),
      ],
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_identity_layers",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "running",
      goal: "Ship the integrated product",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };

    const projected = projectFloorSnapshot(ledger);
    expect(projected.watch.tasks[1]).toMatchObject({
      label: "Integration Maker",
      identity,
    });
  });

  test("respects the plan writer cap when forecasting three parallel writers", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const preset = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan = FactoryPlanSchema.parse({
      revision: 1,
      resolvedAssurance: "single_path",
      executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 2 },
      stations: ["a", "b", "c"].map((suffix) =>
        StationAssignmentSchema.parse({
          ...station("implementation", `station_implementation_${suffix}`),
          authority: "write",
          parallelizable: true,
        }),
      ),
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_forecast_parallel",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "running",
      goal: "Build three independent modules",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly: {
        ...preset,
        limits: { ...preset.limits, maxConcurrentStations: 3, maxConcurrentWriters: 3 },
      },
      plan,
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const projected = projectFloorSnapshot(ledger);
    expect(projected.estimateParallelism).toBe(2);
    expect(projected.workEstimate?.overallMinutes).toBe(180);
  });

  test("puts a Governor card on Floor before the planned stations", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan = FactoryPlanSchema.parse({
      revision: 1,
      resolvedAssurance: "independent",
      stations: [
        station("discovery", "station_discovery"),
        station("implementation", "station_implementation_api"),
      ],
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_watch01",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "running",
      goal: "Build a small HTTP app",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };

    const snapshot = projectFloorSnapshot(ledger);
    expect(snapshot.watch.tasks[0]).toMatchObject({
      id: GOVERNOR_TASK_ID,
      role: "governor",
      label: "Governor",
      status: "started",
      provider: "codex/gpt-5.4",
    });
    expect(snapshot.watch.tasks[2]?.label).toBe("Creator Kai · API");
  });

  test("Watch stations copy Station Goal instructions and Governor Goal", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_watch_goal",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "running",
      goal: "Build a small HTTP app",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          StationAssignmentSchema.parse({
            ...station("discovery", "station_discovery"),
            instructions: "Decipher the Factory goal into audience and jobs.",
          }),
        ],
      }),
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const snapshot = projectFloorSnapshot(ledger);
    expect(snapshot.watch.tasks[0]?.instructions).toContain("Authorize the Factory plan");
    expect(snapshot.watch.tasks[1]).toMatchObject({
      id: "station_discovery",
      instructions: "Decipher the Factory goal into audience and jobs.",
    });
  });

  test("waiting_for_provider keeps Maya waiting", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const snapshot = projectFloorSnapshot({
      schemaVersion: 1,
      factoryId: "factory_login01",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "waiting_for_provider",
      goal: "Build a small HTTP app",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "waiting_for_provider",
        stations: [station("discovery", "station_discovery")],
      }),
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    });
    expect(snapshot.watch.tasks[0]?.status).toBe("waiting");
    expect(snapshot.watch.routing.why).toContain("Settings → Providers");
  });

  test("a cyclic persisted plan still renders Floor cards", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan = FactoryPlanSchema.parse({
      revision: 1,
      resolvedAssurance: "independent",
      stations: [
        StationAssignmentSchema.parse({
          stationId: "station_a",
          role: "a",
          skillId: "a",
          authority: "verify",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: "b",
        }),
        StationAssignmentSchema.parse({
          stationId: "station_b",
          role: "b",
          skillId: "b",
          authority: "verify",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: "a",
        }),
      ],
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_cycle01",
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "needs_attention",
      goal: "Build a small HTTP app",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const snapshot = projectFloorSnapshot(ledger);
    expect(snapshot.error).toMatch(/cycle/);
    expect(snapshot.watch.routing.why).toMatch(/cycle/);
    expect(snapshot.watch.tasks.map((task) => task.id)).toEqual([
      GOVERNOR_TASK_ID,
      "station_a",
      "station_b",
    ]);
    expect(snapshot.watch.tasks[1]?.dependsOn).toEqual([]);
  });

  test("projects a legacy delivered rejection as needs attention without changing the report", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_legacy_reject",
      epoch: 1,
      sequence: 1,
      revision: 3,
      status: "verified",
      goal: "Build and independently verify a product",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "station_implementation"),
          StationAssignmentSchema.parse({
            ...station("checking", "station_checking"),
            authority: "verify",
            reviewsOutput: "implementation",
          }),
        ],
      }),
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const report = {
      chains: [
        {
          id: "implementation-checking",
          label: "Implementation",
          makerName: "Maker",
          makerProvider: "claude/opus",
          checkerName: "Checker",
          checkerProvider: "codex/gpt-5.4",
          independence: "independent" as const,
          verdict: "reject" as const,
          bounceCount: 1,
          excerpt: "Browser verification was unavailable",
        },
      ],
      catches: [],
      catchCount: 0,
      verified: [],
      pending: [],
      notVerified: ["Implementation"],
      humanCounterfactual: "Independent verification did not complete.",
      visual: [],
      runSteps: [],
      deploySteps: [],
    };
    const input = projectFloorSnapshot(ledger, { runReport: report });
    const projected = applyDeliveryReviewIntegrity(input);

    expect(projected).toMatchObject({
      status: "needs_attention",
      deliveryLabel: null,
      plane: "input",
      pendingDecision: { id: "station_failed", recommendation: "retry" },
    });
    expect(projected.error).toContain("Checker reported reject");
    expect(projected.runReport?.chains[0]).toMatchObject({
      makerProvider: "not recorded",
      checkerProvider: "not recorded",
      independence: "single_path",
      verdict: "reject",
    });
    expect(input.status).toBe("verified");
    expect(input.deliveryLabel).toBe("verified");
  });

  test("requires a refresh for a markerless legacy independence claim and keeps Output", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_legacy_identity",
      epoch: 1,
      sequence: 1,
      revision: 3,
      status: "verified",
      goal: "Build and independently verify a product",
      cwd: "/tmp/factory",
      gitCommonDir: "/tmp/factory/.git",
      packId: "software-application.v1",
      packDigest: pack.digest,
      assembly,
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "station_implementation"),
          StationAssignmentSchema.parse({
            ...station("checking", "station_checking"),
            authority: "verify",
            reviewsOutput: "implementation",
          }),
        ],
      }),
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const runnable = {
      startCommand: ["node", "server.mjs"],
      cwd: "/tmp/factory",
      crashed: false,
      ready: true,
      exitCode: null,
      signal: null,
      httpStatus: 200,
      primaryPath: "/",
    };
    const projected = applyDeliveryReviewIntegrity(
      projectFloorSnapshot(ledger, {
        runnable,
        runReport: {
          chains: [
            {
              id: "station_checking",
              label: "Implementation",
              makerName: "Maker",
              makerProvider: "claude/opus",
              checkerName: "Checker",
              checkerProvider: "codex/gpt-5.4",
              assignedPair: {
                makerProvider: "claude/opus",
                checkerProvider: "codex/gpt-5.4",
                differentClasses: true,
              },
              independence: "independent",
              verdict: "accept",
              bounceCount: 0,
              excerpt: "Checker accepted.",
            },
          ],
          catches: [],
          catchCount: 0,
          verified: ["Implementation"],
          pending: [],
          notVerified: [],
          humanCounterfactual: "Independent review completed.",
          visual: [],
          runSteps: [],
          deploySteps: [],
        },
      }),
    );

    expect(projected).toMatchObject({
      status: "verified_with_gaps",
      deliveryLabel: "verified_with_gaps",
      pendingDecision: null,
      error: null,
      runnable,
    });
    expect(projected.runReport?.humanCounterfactual).toContain(
      "Provider identities were not recorded",
    );
    expect(projected.runReport?.chains[0]).toMatchObject({
      makerProvider: "not recorded",
      checkerProvider: "not recorded",
      independence: "single_path",
      assignedPair: {
        makerProvider: "claude/opus",
        checkerProvider: "codex/gpt-5.4",
        differentClasses: true,
      },
    });
    expect(stageIsReached("floor", "output", projected)).toBe(true);
  });
});
