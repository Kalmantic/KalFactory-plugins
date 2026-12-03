import { describe, expect, test } from "vitest";
import { knowledgeGapDecision, waitingForProviderDecision } from "../governor/decisions.shared";
import { GOVERNOR_GOAL } from "../harness/station-role.shared";
import { overlayFromCheckpoint } from "../factory-dispatch.server";
import {
  occupiesAttachedSlot,
  occupiesParallelSlot,
  listsLiveFactory,
} from "../harness/machine-instances.shared";
import {
  applyOverlay,
  emptyReceipts,
  mergeFloorOverlays,
  mergeReceipts,
  overlayAfterAcceptPlan,
  overlayForLiveRun,
  persistableOverlay,
  overlayWithSalvagedRunnable,
  salvageChangedDisk,
  FloorOverlaySchema,
} from "./floor-overlay.shared";
import { FactorySnapshotSchema, type FactorySnapshot } from "./factory-snapshot.shared";

function snapshot(): FactorySnapshot {
  return {
    factoryId: "factory_overlay01",
    revision: 1,
    status: "needs_attention",
    plane: "watch",
    goal: "Build a small HTTP app",
    mode: "greenfield_product",
    deliveryLabel: null,
    pendingDecision: null,
    receipts: emptyReceipts(),
    runnable: null,
    previewUrl: null,
    error: null,
    activeStationId: null,
    steerTarget: null,
    watch: {
      routing: { decidedTeam: [], why: "test", ran: [] },
      tasks: [],
      spans: [],
    },
  };
}

describe("floor overlay merge", () => {
  test("recalculates a persisted PR work estimate when a completed station is retried", () => {
    const prior = { ...snapshot(), mode: "pull_request" as const, estimateParallelism: 1 };
    const completed = overlayFromCheckpoint({
      revision: 5,
      tasks: [
        {
          id: "station_implementation",
          status: "completed",
          dependsOn: [],
          timing: { activeMs: 30 * 60_000, completedAt: 1_000 },
        },
        { id: "station_checking", status: "queued", dependsOn: ["station_implementation"] },
      ],
    });
    const persisted = FloorOverlaySchema.parse(
      JSON.parse(JSON.stringify(persistableOverlay(completed))),
    );
    const afterCompletion = applyOverlay(prior, persisted);
    expect(afterCompletion.workEstimate?.basis).toBe("observed");
    expect(afterCompletion.workEstimate?.overallMinutes).toBeGreaterThan(0);
    expect(afterCompletion.workEstimate?.stations).toContainEqual({
      id: "station_implementation",
      remainingMinutes: 0,
      spentMinutes: 30,
    });

    const retried = applyOverlay(prior, {
      ...persisted,
      tasks: persisted.tasks?.map((task) =>
        task.id === "station_implementation" ? { ...task, status: "queued" } : task,
      ),
    });
    expect(retried.workEstimate?.basis).toBe("heuristic");
    expect(retried.workEstimate?.overallMinutes).toBeGreaterThan(
      afterCompletion.workEstimate?.overallMinutes ?? 0,
    );
  });

  test("keeps a failed run's finish time unknown while projecting conditional retry work", () => {
    const prior = { ...snapshot(), mode: "pull_request" as const, estimateParallelism: 1 };
    const stopped = applyOverlay(prior, {
      tasks: [
        { id: "station_implementation", status: "failed", dependsOn: [] },
        { id: "station_checking", status: "queued", dependsOn: ["station_implementation"] },
      ],
    });
    expect(stopped.workEstimate).toMatchObject({
      overallMinutes: null,
      remainingIfResumedMinutes: 135,
    });
    expect(FactorySnapshotSchema.parse(stopped).workEstimate?.remainingIfResumedMinutes).toBe(135);
  });

  test("an authoritative null clears stale live controls while omitted fields preserve them", () => {
    const prior = {
      ...snapshot(),
      activeStationId: "station_old",
      steerTarget: { stationId: "station_old", agentId: "agent_old" },
    };
    expect(applyOverlay(prior, { activeStationId: null, steerTarget: null })).toMatchObject({
      activeStationId: null,
      steerTarget: null,
    });
    expect(applyOverlay(prior, {})).toMatchObject({
      activeStationId: prior.activeStationId,
      steerTarget: prior.steerTarget,
    });
  });

  test("checkpoint author binding survives persistence and is cleared by a newer full inventory", () => {
    const binding = {
      agentId: "actual_maker",
      provider: "claude/opus" as const,
      independenceClass: "anthropic-claude",
      generation: 1,
    };
    const overlay = overlayFromCheckpoint({
      revision: 25,
      tasks: [
        { id: "station_maker", status: "completed", dependsOn: [], resolvedBinding: binding },
      ],
    });
    const persisted = FloorOverlaySchema.parse(
      JSON.parse(JSON.stringify(persistableOverlay(overlay))),
    );
    expect(persisted.recordedBindings).toEqual({ station_maker: binding });
    const projected = applyOverlay(snapshot(), persisted);
    expect(projected.watch.tasks[0]).toMatchObject({
      id: "station_maker",
      status: "completed",
      agentId: "actual_maker",
      provider: "claude/opus",
      agentActivity: "missing",
    });
    const reset = overlayFromCheckpoint({
      revision: 26,
      tasks: [{ id: "station_maker", status: "queued", dependsOn: [] }],
    });
    expect(mergeFloorOverlays(persisted, reset).recordedBindings).toEqual({});
    expect(persistableOverlay(reset).recordedBindings).toEqual({});
  });

  test("paused checkpoint tasks stay off the occupying slot after overlay projection", () => {
    const overlay = overlayFromCheckpoint({
      revision: 4,
      tasks: [
        {
          id: "station_maker",
          status: "started",
          dependsOn: [],
          controlState: "paused",
        },
        {
          id: "station_checker",
          status: "queued",
          dependsOn: ["station_maker"],
          controlState: "paused",
        },
      ],
    });
    expect(FloorOverlaySchema.parse(persistableOverlay(overlay)).tasks).toEqual([
      {
        id: "station_maker",
        status: "started",
        dependsOn: [],
        controlState: "paused",
      },
      {
        id: "station_checker",
        status: "queued",
        dependsOn: ["station_maker"],
        controlState: "paused",
      },
    ]);
    expect(occupiesParallelSlot({ status: "running", tasks: overlay.tasks })).toBe(false);
    expect(
      occupiesAttachedSlot({
        status: "running",
        engineAttached: true,
        tasks: overlay.tasks,
      }),
    ).toBe(false);
    expect(listsLiveFactory({ status: "running", tasks: overlay.tasks })).toBe(true);
  });

  test("a complete checkpoint without an author clears stale completed identity before host observation", () => {
    const prior = snapshot();
    prior.watch.tasks = [
      {
        id: "station_maker",
        role: "maker",
        label: "Maker",
        status: "completed",
        dependsOn: [],
        agentId: "stale_agent",
        provider: "opencode/claude",
        agentActivity: "running",
      },
    ];
    const overlay = overlayFromCheckpoint({
      revision: 27,
      tasks: [{ id: "station_maker", status: "completed", dependsOn: [] }],
    });
    expect(applyOverlay(prior, overlay).watch.tasks[0]).toMatchObject({
      status: "completed",
      agentId: undefined,
      provider: undefined,
      agentActivity: "missing",
    });
  });

  test("ORs receipt flags so empty memory cannot drop a disk runnable", () => {
    const disk = { ...emptyReceipts(), runnable: true, intent: true };
    const memory = { ...emptyReceipts(), knowledge: true };
    expect(mergeReceipts(emptyReceipts(), disk, memory)).toEqual({
      ...emptyReceipts(),
      intent: true,
      runnable: true,
      knowledge: true,
    });
  });

  test("keeps the runnable receipt object when later overlays omit it", () => {
    const runnable = {
      startCommand: ["npm", "start"],
      cwd: "/tmp/factory",
      crashed: false,
      ready: true,
      exitCode: null,
      signal: null,
      httpStatus: 200,
      primaryPath: "/health",
    };
    const merged = mergeFloorOverlays(
      { runnable, receipts: { ...emptyReceipts(), runnable: true } },
      {
        receipts: { ...emptyReceipts(), knowledge: true },
      },
    );
    expect(merged.runnable).toEqual(runnable);
    expect(merged.receipts?.runnable).toBe(true);
    expect(merged.receipts?.knowledge).toBe(true);
  });

  test("keeps an explicit preview stop patch over an older running URL", () => {
    const merged = mergeFloorOverlays(
      { previewUrl: "http://127.0.0.1:3000/", previewAutoStartSuppressed: true },
      { previewUrl: null, previewAutoStartSuppressed: false },
    );
    expect(merged.previewUrl).toBeNull();
    expect(merged.previewAutoStartSuppressed).toBe(false);

    const next = applyOverlay(snapshot(), {
      previewUrl: null,
      previewAutoStartSuppressed: true,
    });
    expect(next.previewUrl).toBeNull();
    expect(next.previewAutoStartSuppressed).toBe(true);
  });

  test("retains an internal preview port through merge and persistence", () => {
    const persisted = FloorOverlaySchema.parse(
      persistableOverlay({ previewUrl: null, previewPort: 43123 }),
    );
    expect(mergeFloorOverlays({ previewPort: 43123 }, { previewUrl: null })).toMatchObject({
      previewPort: 43123,
      previewUrl: null,
    });
    expect(persisted).toMatchObject({ previewPort: 43123, previewUrl: null });
    expect(FloorOverlaySchema.parse({ previewUrl: null })).not.toHaveProperty("previewPort");
    expect(() => FloorOverlaySchema.parse({ previewPort: 0 })).toThrow();
    expect(() => FloorOverlaySchema.parse({ previewPort: 65_536 })).toThrow();
  });

  test("fills a missing overlay start command without claiming the runnable receipt", () => {
    const salvaged = overlayWithSalvagedRunnable(
      {
        error: "Station failed: checking",
        receipts: emptyReceipts(),
        runnable: null,
      },
      {
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/factory",
          crashed: false,
          ready: false,
          exitCode: null,
          signal: null,
          httpStatus: null,
          primaryPath: "/health",
        },
      },
    );
    expect(salvaged.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(salvaged.runnable?.ready).toBe(false);
    expect(salvaged.receipts?.runnable).toBe(false);
    expect(salvaged.error).toBe("Station failed: checking");
  });

  test("fills a missing overlay runnable from a reconstructed prove", () => {
    const reconstructed = {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
    };
    const salvaged = overlayWithSalvagedRunnable(
      {
        error: "No start command was found on the captured artifact",
        receipts: { ...emptyReceipts(), intent: true },
        runnable: null,
      },
      reconstructed,
    );
    expect(salvaged.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(salvaged.receipts?.runnable).toBe(true);
    expect(salvaged.receipts?.intent).toBe(true);
    expect(salvaged.error).toBeNull();
  });

  test("salvageChangedDisk is true when salvage clears the missing-start error", () => {
    const disk = {
      error: "No start command was found on the captured artifact",
      receipts: emptyReceipts(),
      runnable: null,
    };
    const salvaged = overlayWithSalvagedRunnable(disk, {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
    });
    expect(salvageChangedDisk(disk, salvaged)).toBe(true);
    expect(salvageChangedDisk(salvaged, salvaged)).toBe(false);
  });

  test("applyOverlay lets a salvaged overlay clear the missing-start error", () => {
    const reconstructed = {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
    };
    const salvaged = overlayWithSalvagedRunnable(
      {
        error: "No start command was found on the captured artifact",
        runnable: null,
      },
      reconstructed,
    );
    const next = applyOverlay(
      { ...snapshot(), error: "No start command was found on the captured artifact" },
      salvaged,
    );
    expect(next.error).toBeNull();
    expect(next.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(next.watch.routing.why).toBe("test");
  });

  test("copies previewUrl onto the snapshot", () => {
    const next = applyOverlay(snapshot(), { previewUrl: "http://127.0.0.1:3000/" });
    expect(next.previewUrl).toBe("http://127.0.0.1:3000/");
  });

  test("persistable overlay drops live engine fields and keeps receipts", () => {
    const decision = knowledgeGapDecision();
    const persisted = persistableOverlay({
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pendingDecision: decision,
      runReport: {
        chains: [],
        catches: [],
        catchCount: 0,
        verified: [],
        pending: [],
        humanCounterfactual: "n/a",
        visual: [],
        runSteps: [],
        deploySteps: [],
      },
      pageProof: { status: 200, body: "<html></html>" },
      productLook: "verified",
      steerTarget: { stationId: "station_implementation", agentId: "agent_1" },
    });
    expect(persisted.runReport).toBeUndefined();
    expect(persisted.pageProof).toBeUndefined();
    expect(persisted.productLook).toBe("verified");
    expect(persisted.steerTarget).toBeUndefined();
    expect(persisted.receipts?.runnable).toBe(true);
    expect(persisted.pendingDecision?.id).toBe("accept_gap");
  });

  test("accept_plan keeps Watch tasks, receipts, and runnable instead of wiping the overlay", () => {
    const prior = {
      factoryId: "factory_overlay01",
      tasks: [{ id: "station_discovery", status: "started" as const }],
      receipts: { ...emptyReceipts(), intent: true, experience: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
      pendingDecision: knowledgeGapDecision(),
      error: knowledgeGapDecision().question,
    };
    const next = overlayAfterAcceptPlan(prior);
    expect(next.pendingDecision).toBeNull();
    expect(next.error).toBeNull();
    expect(next.tasks).toEqual([{ id: "station_discovery", status: "started" }]);
    expect(next.receipts?.intent).toBe(true);
    expect(next.receipts?.experience).toBe(true);
    expect(next.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(next.startThread).toBe("watch");
  });

  test("Start a new run persists an empty start thread across overlay merge", () => {
    const next = mergeFloorOverlays({ startThread: "watch" }, { startThread: "fresh" });
    expect(next.startThread).toBe("fresh");
    expect(applyOverlay(snapshot(), { startThread: "fresh" }).startThread).toBe("fresh");
    expect(overlayAfterAcceptPlan({ startThread: "fresh" }).startThread).toBe("watch");
  });

  test("clears a leftover provider overlay while a station is working", () => {
    const decision = waitingForProviderDecision();
    const next = overlayForLiveRun(
      {
        pendingDecision: decision,
        error: decision.question,
      },
      "running",
    );
    expect(next.pendingDecision).toBeNull();
    expect(next.error).toBeNull();
    expect(
      overlayForLiveRun(
        { pendingDecision: decision, error: decision.question },
        "waiting_for_provider",
      ).pendingDecision?.id,
    ).toBe("waiting_for_provider");
  });

  test("names split writers as people, not engine slugs", () => {
    const next = applyOverlay(snapshot(), {
      tasks: [
        { id: "station_implementation_backend", status: "started" },
        { id: "station_implementation_frontend", status: "started" },
      ],
    });
    expect(
      next.watch.tasks.map((task) => ({ id: task.id, role: task.role, label: task.label })),
    ).toEqual([
      {
        id: "station_implementation_backend",
        role: "implementation",
        label: "Creator Kai · Backend",
      },
      {
        id: "station_implementation_frontend",
        role: "implementation",
        label: "Creator Kai · Frontend",
      },
    ]);
  });

  test("Recover overlay keeps Station Goal and Governor Goal instructions", () => {
    const makerCharge =
      "Build the app and tests/ for this slice. Do not re-plan or replace an existing design.";
    const prior = {
      ...snapshot(),
      watch: {
        routing: { decidedTeam: [], why: "test", ran: [] },
        tasks: [
          {
            id: "station_governor",
            role: "governor",
            label: "Governor",
            status: "started" as const,
            dependsOn: [],
            instructions: GOVERNOR_GOAL,
          },
          {
            id: "station_maker",
            role: "implementation",
            label: "Maker",
            status: "started" as const,
            dependsOn: [],
            instructions: makerCharge,
          },
        ],
        spans: [],
      },
    };
    const next = applyOverlay(prior, {
      tasks: [
        { id: "station_governor", status: "started", instructions: GOVERNOR_GOAL },
        { id: "station_maker", status: "started", instructions: makerCharge },
      ],
    });
    expect(next.watch.tasks.find((task) => task.id === "station_governor")?.instructions).toBe(
      GOVERNOR_GOAL,
    );
    expect(next.watch.tasks.find((task) => task.id === "station_maker")?.instructions).toBe(
      makerCharge,
    );
  });

  test("retains engine dependency edges for expanded writer tasks", () => {
    const next = applyOverlay(snapshot(), {
      tasks: [
        {
          id: "station_implementation_backend",
          status: "started",
          dependsOn: ["station_architecture"],
        },
        {
          id: "station_integration",
          status: "waiting",
          dependsOn: ["station_implementation_backend"],
        },
      ],
    });
    expect(next.watch.tasks.find((task) => task.id === "station_integration")?.dependsOn).toEqual([
      "station_implementation_backend",
    ]);
  });
});
