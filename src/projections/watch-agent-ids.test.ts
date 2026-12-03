import { describe, expect, test } from "vitest";
import { attachWatchAgentIds, withUnavailableWatchAgentActivity } from "./watch-agent-ids.shared";
import { FactorySnapshotSchema, type FactorySnapshot } from "./factory-snapshot.shared";
import { GOVERNOR_TASK_ID } from "./watch-squads.shared";

function snapshot(): FactorySnapshot {
  return {
    factoryId: "factory_ids01",
    revision: 1,
    status: "running",
    plane: "watch",
    goal: "Build",
    mode: "greenfield_product",
    deliveryLabel: null,
    watch: {
      routing: { decidedTeam: ["governor", "discovery"], why: "test", ran: [] },
      tasks: [
        {
          id: GOVERNOR_TASK_ID,
          role: "governor",
          label: "Governor",
          status: "started",
          dependsOn: [],
        },
        {
          id: "station_discovery",
          role: "discovery",
          label: "Product",
          status: "started",
          dependsOn: [],
        },
      ],
      spans: [],
    },
  };
}

describe("attachWatchAgentIds", () => {
  const recordedAuthor = {
    agentId: "recorded",
    provider: "claude/opus" as const,
    independenceClass: "anthropic-claude",
    generation: 1,
  };

  test.each(["absent", "factory", "station", "generation", "malformed", "provider"])(
    "retains recorded completed provenance without claiming activity when host identity is %s",
    (reason) => {
      const current = snapshot();
      current.watch.tasks[1]!.status = "completed";
      const exact = {
        id: recordedAuthor.agentId,
        provider: reason === "provider" ? "codex/gpt-5.4" : recordedAuthor.provider,
        status: "running" as const,
        labels: {
          "openkals.factory.id": reason === "factory" ? "factory_other" : current.factoryId,
          "openkals.factory.station": reason === "station" ? "station_other" : "station_discovery",
          "openkals.factory.generation":
            reason === "generation" ? "2" : reason === "malformed" ? "1.0" : "1",
        },
      };
      expect(
        attachWatchAgentIds(current, reason === "absent" ? [] : [exact], {
          station_discovery: recordedAuthor,
        }).watch.tasks[1],
      ).toMatchObject({
        status: "completed",
        agentId: recordedAuthor.agentId,
        provider: recordedAuthor.provider,
        agentActivity: "missing",
      });
    },
  );

  test("an authoritative empty binding inventory does not invent a completed author", () => {
    const current = snapshot();
    current.watch.tasks[1]!.status = "completed";
    const next = attachWatchAgentIds(
      current,
      [
        {
          id: "stale",
          provider: "codex/gpt-5.4",
          status: "running",
          labels: {
            "openkals.factory.id": current.factoryId,
            "openkals.factory.station": "station_discovery",
            "openkals.factory.generation": "7",
          },
        },
      ],
      {},
    );
    expect(next.watch.tasks[1]).toMatchObject({ status: "completed", agentActivity: "missing" });
    expect(next.watch.tasks[1]?.agentId).toBeUndefined();
    expect(next.watch.tasks[1]?.provider).toBeUndefined();
  });

  test.each(["started", "queued", "waiting", "failed", "canceled"] as const)(
    "recorded provenance does not override a %s station's live selection",
    (status) => {
      const current = snapshot();
      current.watch.tasks[1]!.status = status;
      const next = attachWatchAgentIds(
        current,
        [
          {
            id: "current",
            provider: "codex/gpt-5.4",
            status: "running",
            labels: {
              "openkals.factory.id": current.factoryId,
              "openkals.factory.station": "station_discovery",
              "openkals.factory.generation": "3",
            },
          },
        ],
        { station_discovery: recordedAuthor },
      );
      expect(next.watch.tasks[1]).toMatchObject({
        agentId: "current",
        provider: "codex/gpt-5.4",
        status,
        agentActivity: "running",
      });
    },
  );

  test("a completed station keeps its recorded author despite a stale higher generation", () => {
    const current = snapshot();
    current.watch.tasks[1]!.status = "completed";
    const binding = {
      agentId: "actual_claude",
      provider: "claude/opus" as const,
      independenceClass: "anthropic-claude",
      generation: 1,
    };
    const agents = [
      {
        id: "stale_opencode",
        provider: "opencode/anthropic/claude-sonnet-4",
        status: "error" as const,
        labels: {
          "openkals.factory.id": current.factoryId,
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "2",
        },
      },
      {
        id: binding.agentId,
        provider: binding.provider,
        status: "idle" as const,
        attentionReason: "finished" as const,
        labels: {
          "openkals.factory.id": current.factoryId,
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "1",
        },
      },
    ];
    const next = attachWatchAgentIds(current, agents, { station_discovery: binding });
    expect(next.watch.tasks[1]).toMatchObject({
      agentId: binding.agentId,
      provider: binding.provider,
      status: "completed",
      agentActivity: "finished",
    });
  });
  test("projects current permission requests without changing the engine fact and clears resolved requests", () => {
    const agent = {
      id: "agent_permission",
      status: "running" as const,
      attentionReason: "permission" as const,
      labels: {
        "openkals.factory.id": "factory_ids01",
        "openkals.factory.station": "station_discovery",
        "openkals.factory.generation": "2",
      },
    };
    const waiting = attachWatchAgentIds(snapshot(), [agent]);
    expect(FactorySnapshotSchema.parse(waiting).watch.tasks[1]).toMatchObject({
      agentId: agent.id,
      status: "started",
      agentActivity: "permission",
      attentionReason: "permission",
    });
    for (const agents of [
      [],
      [{ ...agent, attentionReason: null }],
      [{ ...agent, status: "error" as const }],
    ]) {
      expect(attachWatchAgentIds(waiting, agents).watch.tasks[1]?.attentionReason).toBeUndefined();
    }
  });

  test.each([
    ["running", "running"],
    ["initializing", "initializing"],
    ["idle", "finished"],
  ] as const)("projects a %s active station with finished attention as %s", (status, activity) => {
    const current = snapshot();
    const agent = {
      id: "4f5acadd-1a59-49e0-a9e3-c78631d183eb",
      provider: "opencode/anthropic/claude-sonnet-4",
      status,
      attentionReason: "finished" as const,
      labels: {
        "openkals.factory.id": current.factoryId,
        "openkals.factory.station": "station_discovery",
        "openkals.factory.generation": "3",
      },
    };

    expect(attachWatchAgentIds(current, [agent]).watch.tasks[1]).toMatchObject({
      status: "started",
      agentId: agent.id,
      provider: agent.provider,
      agentActivity: activity,
    });
  });

  test.each([false, true])(
    "a newer completed generation wins over an old permission request (reverse=%s)",
    (reverse) => {
      const agents = [
        {
          id: "old_permission",
          attentionReason: "permission" as const,
          labels: {
            "openkals.factory.id": "factory_ids01",
            "openkals.factory.station": "station_discovery",
            "openkals.factory.generation": "1",
          },
        },
        {
          id: "current_done",
          attentionReason: "finished" as const,
          labels: {
            "openkals.factory.id": "factory_ids01",
            "openkals.factory.station": "station_discovery",
            "openkals.factory.generation": "2",
          },
        },
      ];
      const next = attachWatchAgentIds(snapshot(), reverse ? agents.reverse() : agents);
      expect(next.watch.tasks[1]?.agentId).toBe("current_done");
      expect(next.watch.tasks[1]?.attentionReason).toBeUndefined();
    },
  );

  test("binds Governor and station agents onto Watch tasks", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_gov",
        labels: { "openkals.factory.id": "factory_ids01", "openkals.factory.role": "governor" },
      },
      {
        id: "agent_product",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
        },
      },
    ]);
    expect(next.watch.tasks[0]?.agentId).toBe("agent_gov");
    expect(next.watch.tasks[1]?.agentId).toBe("agent_product");
  });

  test("copies the live Governor provider after Maya fails over", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_gov",
        provider: "codex/gpt-5.4",
        labels: { "openkals.factory.id": "factory_ids01", "openkals.factory.role": "governor" },
      },
    ]);
    expect(next.watch.tasks[0]?.provider).toBe("codex/gpt-5.4");
  });

  test("keeps the Floor vendor/model when the host only reports a vendor id", () => {
    const before = snapshot();
    const withBinding: FactorySnapshot = {
      ...before,
      watch: {
        ...before.watch,
        tasks: before.watch.tasks.map((task) =>
          task.id === GOVERNOR_TASK_ID ? { ...task, provider: "codex/gpt-5.4" } : task,
        ),
      },
    };
    const next = attachWatchAgentIds(withBinding, [
      {
        id: "agent_gov",
        provider: "codex",
        labels: { "openkals.factory.id": "factory_ids01", "openkals.factory.role": "governor" },
      },
    ]);
    expect(next.watch.tasks[0]?.agentId).toBe("agent_gov");
    expect(next.watch.tasks[0]?.provider).toBe("codex/gpt-5.4");
    expect(FactorySnapshotSchema.parse(next).watch.tasks[0]?.provider).toBe("codex/gpt-5.4");
  });

  test("keeps the plan provider when the host vendor id does not parse", () => {
    const before = snapshot();
    const withBinding: FactorySnapshot = {
      ...before,
      watch: {
        ...before.watch,
        tasks: before.watch.tasks.map((task) =>
          task.id === "station_discovery" ? { ...task, provider: "codex/gpt-5.4" } : task,
        ),
      },
    };
    const next = attachWatchAgentIds(withBinding, [
      {
        id: "agent_product",
        provider: "codex",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
        },
      },
    ]);
    expect(next.watch.tasks[1]?.agentId).toBe("agent_product");
    expect(next.watch.tasks[1]?.provider).toBe("codex/gpt-5.4");
  });

  test("does not present a planned model as the identity of another live provider", () => {
    const before = snapshot();
    const withBinding: FactorySnapshot = {
      ...before,
      watch: {
        ...before.watch,
        tasks: before.watch.tasks.map((task) =>
          task.id === "station_discovery" ? { ...task, provider: "codex/gpt-5.4" } : task,
        ),
      },
    };
    const next = attachWatchAgentIds(withBinding, [
      {
        id: "agent_product",
        provider: "claude",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
        },
      },
    ]);
    expect(next.watch.tasks[1]?.agentId).toBe("agent_product");
    expect(next.watch.tasks[1]?.provider).toBeUndefined();
  });

  test("prefers a live station agent over a finished one", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_done",
        provider: "codex/gpt-5.4",
        attentionReason: "finished",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
        },
      },
      {
        id: "agent_live",
        provider: "claude/opus",
        status: "running" as const,
        attentionReason: null,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
        },
      },
    ]);
    expect(next.watch.tasks[1]?.agentId).toBe("agent_live");
    expect(next.watch.tasks[1]?.provider).toBe("claude/opus");
  });

  test("names the host that finished after Codex is canceled into Claude", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_codex",
        provider: "codex/gpt-5.4",
        status: "closed",
        attentionReason: null,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "0",
        },
      },
      {
        id: "agent_claude",
        provider: "claude/opus",
        status: "idle",
        attentionReason: "finished",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "1",
        },
      },
    ]);
    expect(next.watch.tasks[1]?.agentId).toBe("agent_claude");
    expect(next.watch.tasks[1]?.provider).toBe("claude/opus");
  });

  test("among finished station agents prefers the later generation", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_codex",
        provider: "codex/gpt-5.4",
        attentionReason: "finished",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "0",
        },
      },
      {
        id: "agent_claude",
        provider: "claude/opus",
        attentionReason: "finished",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.role": "discovery",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "1",
        },
      },
    ]);
    expect(next.watch.tasks[1]?.agentId).toBe("agent_claude");
    expect(next.watch.tasks[1]?.provider).toBe("claude/opus");
  });

  test("selects the current generation's running agent without letting an older run override it", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "old_running",
        status: "running" as const,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "1",
        },
      },
      {
        id: "current_idle",
        status: "idle" as const,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "2",
        },
      },
      {
        id: "current_running",
        status: "running" as const,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "2",
        },
      },
    ]);
    expect(next.watch.tasks[1]).toMatchObject({
      agentId: "current_running",
      agentActivity: "running",
    });
  });

  test("does not bind Composer to a failed-to-start newer generation", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "live_running",
        status: "running" as const,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "1",
        },
      },
      {
        id: "failed_newer",
        status: "error" as const,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
          "openkals.factory.generation": "2",
        },
      },
    ]);
    expect(next.watch.tasks[1]).toMatchObject({
      agentId: "live_running",
      agentActivity: "running",
    });
  });

  test("does not invent idle activity when a legacy host record has no lifecycle fields", () => {
    const next = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_legacy",
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
        },
      },
    ]);
    expect(next.watch.tasks[1]).toMatchObject({
      agentId: "agent_legacy",
      agentActivity: "unavailable",
    });
  });

  test("clears a missing observation and marks a failed host read unavailable without changing durable facts", () => {
    const bound = attachWatchAgentIds(snapshot(), [
      {
        id: "agent_live",
        status: "running" as const,
        labels: {
          "openkals.factory.id": "factory_ids01",
          "openkals.factory.station": "station_discovery",
        },
      },
    ]);
    expect(attachWatchAgentIds(bound, []).watch.tasks[1]).toMatchObject({
      status: "started",
      agentActivity: "missing",
    });
    expect(attachWatchAgentIds(bound, []).watch.tasks[1]?.agentId).toBeUndefined();
    const terminal: FactorySnapshot = {
      ...bound,
      watch: {
        ...bound.watch,
        tasks: bound.watch.tasks.map((task) =>
          task.id === "station_discovery" ? { ...task, status: "completed" as const } : task,
        ),
      },
    };
    expect(attachWatchAgentIds(terminal, []).watch.tasks[1]).toMatchObject({
      status: "completed",
      agentId: "agent_live",
      agentActivity: "missing",
    });
    expect(withUnavailableWatchAgentActivity(bound).watch.tasks[1]).toMatchObject({
      status: "started",
      agentId: "agent_live",
      agentActivity: "unavailable",
    });
    expect(
      attachWatchAgentIds(withUnavailableWatchAgentActivity(bound), [
        {
          id: "agent_live",
          status: "running" as const,
          labels: {
            "openkals.factory.id": "factory_ids01",
            "openkals.factory.station": "station_discovery",
          },
        },
      ]).watch.tasks[1]?.agentActivity,
    ).toBe("running");
    expect(withUnavailableWatchAgentActivity(terminal).watch.tasks[1]).toMatchObject({
      status: "completed",
      agentActivity: "running",
    });
  });
});
