import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const runtime = {
    withHost: vi.fn(),
    stationControl: vi.fn(),
    stationControls: vi.fn(),
  };
  runtime.withHost.mockReturnValue(runtime);
  return { runtime };
});

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

vi.mock("./factory-runtime.server", () => ({
  createFactoryRuntime: () => mocks.runtime,
  rpcResultFromError: vi.fn(),
  rpcResultFromSnapshot: vi.fn(),
}));

import { FactoryServiceError } from "./factory-service.server";
import { handleFactoryStationControl } from "./factory-handlers.server";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  nativeStationControlStates,
} from "./engine/native-engine.server";
import type { FactoryAssemblyV1, FactoryPlan, StationAssignment } from "./contracts.shared";
import { greenfieldLimits } from "./modes/greenfield-product.shared";
import type { StationExecutor, StationRunRequest, StationRunResult } from "./ports.shared";
import { loadHostProviderCatalog } from "./templates/providers.server";

describe("Factory station control host and activity fences", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("discovers options from the selected host only", async () => {
    const selectedSnapshot = vi.fn(async () => ({
      entries: [
        {
          provider: "claude",
          status: "ready",
          enabled: true,
          models: [{ id: "opus" }],
        },
      ],
    }));
    const otherSnapshot = vi.fn(async () => ({
      entries: [
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          models: [{ id: "gpt-5.4" }],
        },
      ],
    }));
    const selectedHost = { providers: { snapshot: selectedSnapshot } };

    const catalog = await loadHostProviderCatalog(selectedHost, {
      cwd: "/selected-project",
      supportedProviderIds: ["claude", "codex"],
    });

    expect(catalog).toMatchObject({
      bindings: ["claude/opus"],
      complete: true,
      message: null,
    });
    expect(selectedSnapshot).toHaveBeenCalledWith({ cwd: "/selected-project" });
    expect(otherSnapshot).not.toHaveBeenCalled();
  });

  test("returns empty options and a supported visible failure when discovery fails", async () => {
    mocks.runtime.stationControl.mockRejectedValueOnce(
      new FactoryServiceError(
        "provider_catalog_unavailable",
        "Provider discovery is not ready on the selected host.",
      ),
    );

    const selectedHost = { providers: { snapshot: vi.fn() } };
    const result = await handleFactoryStationControl(
      {
        cwd: "/selected-project",
        workspaceId: "workspace_selected",
        factoryId: "factory_controls01",
        command: {
          id: "switch-provider-1",
          kind: "switch_provider",
          stationId: "station_implementation",
          expectedGeneration: 1,
          expectedActivityRevision: 4,
          provider: "claude/opus",
        },
      },
      { openkals: selectedHost as never },
    );

    expect(mocks.runtime.withHost).toHaveBeenCalledWith(selectedHost);
    expect(result).toMatchObject({
      ok: false,
      code: "provider_catalog_unavailable",
      message: "Provider discovery is not ready on the selected host.",
      snapshot: null,
      controls: [],
      providerOptions: [],
    });
  });

  test("rejects stale generation and activity before changing the provider", async () => {
    const requests: StationRunRequest[] = [];
    const executor: StationExecutor = {
      async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
        requests.push(request);
        return await new Promise<StationRunResult>((resolve) => {
          signal.addEventListener(
            "abort",
            () =>
              resolve({
                stationId: request.stationId,
                rawText: "",
                exitStatus: "canceled",
                outcome: "blocked",
              }),
            { once: true },
          );
        });
      },
      async steer() {
        return { commandId: "unused", accepted: true };
      },
      async checkpointForPause() {
        return { writerCount: 0, artifactCommit: null, artifactDigest: null };
      },
    };
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_controls02",
        assembly: assembly(),
        plan: plan(),
      },
      createEngineContext(executor),
    );
    await until(() => requests.length === 1);

    const started = nativeStationControlStates(engine, "factory_controls02")[0]!;
    await handle.command({
      id: "pause-controls-1",
      kind: "pause_station",
      expectedRevision: handle.snapshot().revision,
      stationId: started.stationId,
      expectedGeneration: started.generation,
    });
    await until(
      () => nativeStationControlStates(engine, "factory_controls02")[0]?.controlState === "paused",
    );

    const paused = nativeStationControlStates(engine, "factory_controls02")[0]!;
    const providerBefore = paused.provider;
    const revisionBefore = handle.snapshot().revision;

    await expect(
      handle.command({
        id: "switch-controls-stale-generation",
        kind: "switch_station_provider",
        expectedRevision: revisionBefore,
        stationId: paused.stationId,
        expectedGeneration: paused.generation - 1,
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
      }),
    ).rejects.toMatchObject({ code: "stale_station_generation" });
    expect(nativeStationControlStates(engine, "factory_controls02")[0]?.provider).toBe(
      providerBefore,
    );

    await expect(
      handle.command({
        id: "switch-controls-stale-activity",
        kind: "switch_station_provider",
        expectedRevision: revisionBefore - 1,
        stationId: paused.stationId,
        expectedGeneration: paused.generation,
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });
    expect(nativeStationControlStates(engine, "factory_controls02")[0]?.provider).toBe(
      providerBefore,
    );

    await handle.command({
      id: "abort-controls",
      kind: "abort",
      expectedRevision: handle.snapshot().revision,
    });
  });
});

function assembly(): FactoryAssemblyV1 {
  return {
    schemaVersion: 1,
    id: "software-application.v1",
    mode: "greenfield_product",
    pack: "software-application.v1",
    packDigest: `sha256:${"ab".repeat(32)}`,
    workflow: "adaptive-software.v1",
    engine: "native.v1",
    governor: "adaptive-governor.v1",
    governorProvider: "auto",
    verification: "verified-delivery.v1",
    knowledge: "openwiki.v1",
    dependencyPolicy: "mit-first-reuse.v1",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    formation: { mode: "system", pinnedStations: [] },
    assurance: { mode: "auto", allowSinglePathFallback: true },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 3,
      providerCooldownSeconds: 0,
    },
    recoveryStore: "local-fs.v1",
    authority: { governorModeId: "read", makerModeId: "write", checkerModeId: "verify" },
    limits: { ...greenfieldLimits(), maxConcurrentStations: 1, maxConcurrentWriters: 1 },
  };
}

function plan(): FactoryPlan {
  const station: StationAssignment = {
    stationId: "station_implementation",
    role: "implementation",
    skillId: "implementation",
    provider: "codex/gpt-5.4",
    independenceClass: "openai-codex",
    providerPin: "preferred",
    authority: "write",
    parallelizable: false,
    reviewsOutput: null,
    dependsOn: [],
  };
  return { revision: 1, resolvedAssurance: "single_path", stations: [station] };
}

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("Condition did not settle");
}
