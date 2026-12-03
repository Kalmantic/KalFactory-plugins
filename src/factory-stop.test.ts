import { describe, expect, test } from "vitest";
import { archivedRestartDecision } from "./governor/decisions.shared";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import {
  factoryOperationError,
  factoryVisibleError,
  floorAfterArchiveCommand,
  shouldLeaveFloorAfterArchive,
} from "./factory-stop.shared";
import {
  EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
  EXECUTION_WORKSPACE_GONE_MESSAGE,
} from "./factory-workspace-bind.shared";

function snapshot(status: FactorySnapshot["status"] = "running"): FactorySnapshot {
  return {
    factoryId: "factory_stop01",
    revision: 1,
    status,
    plane: "watch",
    goal: "Build a small HTTP app",
    mode: "greenfield_product",
    deliveryLabel: null,
    pendingDecision: null,
    receipts: { ...emptyReceipts(), intent: true },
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
    previewUrl: null,
    error: null,
    activeStationId: "station_discovery",
    steerTarget: null,
    watch: {
      routing: { decidedTeam: ["discovery"], why: "Formation independent", ran: [] },
      tasks: [
        {
          id: "station_governor",
          role: "governor",
          label: "Governor",
          status: "started",
          dependsOn: [],
        },
        {
          id: "station_discovery",
          role: "discovery",
          label: "Product Sam",
          status: "started",
          dependsOn: [],
        },
      ],
      spans: [],
    },
  };
}

describe("Stop Factory on Floor", () => {
  test("stays on the last overlay instead of returning to an empty start thread", () => {
    const archived: FactorySnapshot = {
      ...snapshot("archived"),
      pendingDecision: archivedRestartDecision(),
      activeStationId: null,
    };
    expect(shouldLeaveFloorAfterArchive()).toBe(false);
    expect(floorAfterArchiveCommand(archived, snapshot()).watch.tasks).toEqual(
      archived.watch.tasks,
    );
    expect(floorAfterArchiveCommand(archived, snapshot()).pendingDecision?.id).toBe(
      "archived_restart",
    );
    expect(floorAfterArchiveCommand(archived, snapshot()).receipts?.intent).toBe(true);
    expect(floorAfterArchiveCommand(archived, snapshot()).runnable?.startCommand).toEqual([
      "node",
      "server.mjs",
    ]);
  });

  test("keeps the current Floor when archive returns no snapshot", () => {
    const current = snapshot();
    expect(floorAfterArchiveCommand(null, current)).toBe(current);
  });

  test("keeps a Stop failure visible across clean background snapshots", () => {
    expect(factoryOperationError("Stop could not be completed", null)).toBe(
      "Stop could not be completed",
    );
    expect(factoryOperationError(null, "Maker needs attention")).toBe("Maker needs attention");
  });

  test("start Floor does not keep a previous Factory's provider error", () => {
    expect(
      factoryVisibleError({
        factoryId: "factory_failed",
        operationError: null,
        snapshotError: "No eligible provider binding remains",
      }),
    ).toBe("No eligible provider binding remains");
    expect(
      factoryVisibleError({
        factoryId: null,
        operationError: null,
        snapshotError: "No eligible provider binding remains",
      }),
    ).toBeNull();
    expect(
      factoryVisibleError({
        factoryId: null,
        operationError: "Could not start a new Factory.",
        snapshotError: "No eligible provider binding remains",
      }),
    ).toBe("Could not start a new Factory.");
  });

  test("hides a missing-Git error Recover can open itself", () => {
    expect(
      factoryVisibleError({
        factoryId: "factory_gitless",
        operationError: null,
        snapshotError: "this folder does not have git initialized",
      }),
    ).toBeNull();
    expect(
      factoryVisibleError({
        factoryId: "factory_gitless",
        operationError: "Initialize a git repository so Factory can persist a ledger.",
        snapshotError: null,
      }),
    ).toBeNull();
  });

  test("keeps Retry instead of a host-list miss banner on a live Floor", () => {
    expect(
      factoryVisibleError({
        factoryId: "factory_coffee",
        operationError: null,
        snapshotError: EXECUTION_WORKSPACE_GONE_MESSAGE,
      }),
    ).toBeNull();
    expect(
      factoryVisibleError({
        factoryId: "factory_coffee",
        operationError: EXECUTION_WORKSPACE_GONE_MESSAGE,
        snapshotError: null,
      }),
    ).toBeNull();
    expect(
      factoryVisibleError({
        factoryId: "factory_coffee",
        operationError: null,
        snapshotError: EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
      }),
    ).toBe(EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE);
  });
});
