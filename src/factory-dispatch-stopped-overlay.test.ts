import { describe, expect, test } from "vitest";
import { stoppedOverlayFromCheckpoint } from "./factory-dispatch.server";
import { emptyReceipts, type FloorOverlay } from "./projections/floor-overlay.shared";

describe("stopped Factory checkpoint projection", () => {
  test("replaces stale completed/failed labels with the interrupted current revision without changing the checkpoint", () => {
    const binding = {
      agentId: "completed_designer",
      provider: "claude/opus" as const,
      independenceClass: "anthropic-claude",
      generation: 1,
    };
    const checkpoint = {
      revision: 34,
      tasks: [
        { id: "designer", status: "completed", dependsOn: [], resolvedBinding: binding },
        { id: "maker", status: "started", dependsOn: ["designer"] },
        { id: "checker", status: "queued", dependsOn: ["maker"] },
        { id: "waiting", status: "waiting", dependsOn: [] },
        { id: "accepted", status: "accepted", dependsOn: [] },
        { id: "failed", status: "failed", dependsOn: [] },
        { id: "canceled", status: "canceled", dependsOn: [] },
      ],
    };
    const original = structuredClone(checkpoint);
    const prior: FloorOverlay = {
      factoryId: "factory_stop_projection",
      activityRevision: 31,
      tasks: [
        { id: "maker", status: "completed" },
        { id: "checker", status: "failed" },
      ],
      activeStationId: "checker",
      steerTarget: { stationId: "checker", agentId: "old_checker" },
      artifactCommit: "captured_partial_product",
      receipts: { ...emptyReceipts(), knowledge: true },
      runnable: {
        cwd: "/fixture/product",
        startCommand: ["node", "server.mjs"],
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
      screenshotCaptured: true,
      previewUrl: null,
      previewAutoStartSuppressed: true,
    };

    const result = stoppedOverlayFromCheckpoint(checkpoint, prior);

    expect(result.activityRevision).toBe(34);
    expect(result.tasks?.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: "designer", status: "completed" },
      { id: "maker", status: "canceled" },
      { id: "checker", status: "canceled" },
      { id: "waiting", status: "canceled" },
      { id: "accepted", status: "canceled" },
      { id: "failed", status: "failed" },
      { id: "canceled", status: "canceled" },
    ]);
    expect(result).toMatchObject({
      activeStationId: null,
      steerTarget: null,
      artifactCommit: prior.artifactCommit,
      receipts: prior.receipts,
      runnable: prior.runnable,
      screenshotCaptured: true,
      previewUrl: null,
      previewAutoStartSuppressed: true,
      recordedBindings: { designer: binding },
    });
    expect(result.tasks?.find(({ id }) => id === "maker")?.dependsOn).toEqual(["designer"]);
    expect(checkpoint).toEqual(original);
  });
});
