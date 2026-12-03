import { describe, expect, test } from "vitest";
import { overlayFrom } from "./factory-dispatch.server";
import type { BoundStationExecutor } from "./execution/bound-executor.server";
import type { WorkflowRunHandle, WorkflowSnapshot } from "./ports.shared";

const BINDING = {
  provider: "codex/gpt-5.4",
  independenceClass: "openai-codex",
  agentId: "agent_recorded",
  generation: 3,
};

describe("live Factory steer projection", () => {
  test("uses the exact live agent and preserves current checkpoint evidence", () => {
    const handle = handleFor({
      revision: 42,
      tasks: [task("station_maker", "started", BINDING)],
    });
    const bound = boundFor(() => "agent_live_generation_4");
    const extra = {
      activeStationId: "station_old",
      steerTarget: { stationId: "station_old", agentId: "agent_old" },
      artifactCommit: "commit-current",
      error: "retained diagnostic",
      productLook: "verified" as const,
      screenshotCaptured: true,
    };

    const overlay = overlayFrom(handle, bound, extra);

    expect(overlay).toMatchObject({
      activityRevision: 42,
      activeStationId: "station_maker",
      steerTarget: {
        stationId: "station_maker",
        agentId: "agent_live_generation_4",
      },
      artifactCommit: "commit-current",
      error: "retained diagnostic",
      productLook: "verified",
      screenshotCaptured: true,
      recordedBindings: { station_maker: BINDING },
    });
    expect(overlay.tasks).toEqual([{ id: "station_maker", status: "started", dependsOn: [] }]);
  });

  test("live agent creation does not erase the last station authentication issue", () => {
    const issue = { code: "authentication", phase: "station", providerId: "claude" } as const;
    const handle = handleFor({ revision: 43, tasks: [task("station_maker", "started")] });
    expect(
      overlayFrom(
        handle,
        boundFor(() => undefined),
        { lastStationProviderIssue: issue },
      ).lastStationProviderIssue,
    ).toEqual(issue);
    expect(
      overlayFrom(
        handle,
        boundFor(() => "agent_new"),
        { lastStationProviderIssue: issue },
      ).lastStationProviderIssue,
    ).toEqual(issue);
  });

  test("clears a stale steer target when the started task has no live agent", () => {
    const overlay = overlayFrom(
      handleFor({ revision: 43, tasks: [task("station_maker", "started")] }),
      boundFor(() => undefined),
      {
        activeStationId: "station_old",
        steerTarget: { stationId: "station_old", agentId: "agent_old" },
      },
    );

    expect(overlay.activeStationId).toBe("station_maker");
    expect(overlay.steerTarget).toBeNull();
  });

  test("clears active station and target when no task is started", () => {
    const overlay = overlayFrom(
      handleFor({ revision: 44, tasks: [task("station_maker", "completed")] }),
      boundFor(() => "agent_completed"),
      {
        activeStationId: "station_old",
        steerTarget: { stationId: "station_old", agentId: "agent_old" },
      },
    );

    expect(overlay.activeStationId).toBeNull();
    expect(overlay.steerTarget).toBeNull();
  });

  test("treats an executor without the optional live getter as unavailable", () => {
    const overlay = overlayFrom(
      handleFor({ revision: 45, tasks: [task("station_maker", "started")] }),
      boundWithoutLiveGetter(),
      { steerTarget: { stationId: "station_old", agentId: "agent_old" } },
    );

    expect(overlay.activeStationId).toBe("station_maker");
    expect(overlay.steerTarget).toBeNull();
  });
});

function task(
  id: string,
  status: "started" | "completed",
  resolvedBinding?: typeof BINDING,
): WorkflowSnapshot["tasks"][number] {
  return {
    id,
    status,
    dependsOn: [],
    ...(resolvedBinding ? { resolvedBinding } : {}),
  };
}

function handleFor(input: {
  revision: number;
  tasks: WorkflowSnapshot["tasks"];
}): WorkflowRunHandle {
  const snapshot: WorkflowSnapshot = {
    factoryId: "factory_live_steer",
    revision: input.revision,
    tasks: input.tasks,
  };
  return {
    snapshot: () => snapshot,
    async command() {},
    done: Promise.resolve({ engineFacts: [] }),
    async dispose() {},
  };
}

function boundFor(
  agentForStation?: (stationId: string) => string | undefined,
): BoundStationExecutor {
  return {
    ...(agentForStation ? { agentForStation } : {}),
    async run() {
      return {
        stationId: "station_maker",
        rawText: "",
        exitStatus: "canceled",
        outcome: "blocked",
      };
    },
    async steer() {
      return { commandId: "unused", accepted: false };
    },
    async restoreCaptures() {},
    async captureStoppedWrites() {
      return { writerCount: 0, artifactCommit: null, artifactDigest: null };
    },
    lastCapture() {
      return null;
    },
    lastError() {
      return null;
    },
  };
}

function boundWithoutLiveGetter(): BoundStationExecutor {
  return boundFor();
}
