import { describe, expect, test } from "vitest";
import type { ProviderModelRef } from "../ids.shared";
import {
  watchTaskPresentation,
  type WatchTask,
  type WatchTaskControlState,
} from "../projections/watch-squads.shared";
import {
  assignInstanceBindings,
  defaultMachineSettings,
  independentPinnedCheckerMissing,
  listsLiveFactory,
  normalizeMachineSettings,
  occupyingFactoryLabel,
  occupiesAttachedSlot,
  occupancyAgentStatus,
  occupiesLiveWorkerSlot,
  occupiesParallelSlot,
  PARALLEL_INSTANCE_LIMIT_MESSAGE,
  parallelInstanceLimitMessage,
  suggestFactorySlots,
} from "./machine-instances.shared";

const CODEX = "codex/gpt-5.5" as ProviderModelRef;
const CLAUDE = "claude/claude-opus-5" as ProviderModelRef;
const FABLE = "claude/claude-fable-5" as ProviderModelRef;
const OPENCODE = "opencode/opencode/deepseek-v4-flash" as ProviderModelRef;

const LIVE = [
  { provider: CLAUDE, independenceClass: "anthropic-claude" },
  { provider: FABLE, independenceClass: "anthropic-claude" },
  { provider: CODEX, independenceClass: "openai-codex" },
];

const OPENCODE_LIVE = [{ provider: OPENCODE, independenceClass: "opencode-agent" }];

function workers(status: string, count = 13) {
  return Array.from({ length: count }, (_, index) => ({
    id: `station_${index + 1}`,
    role: "implementation",
    status,
  }));
}

describe("machine instance defaults", () => {
  test("starts at one Auto slot", () => {
    expect(defaultMachineSettings()).toEqual({
      maxParallelInstances: 1,
      slots: [{ makerProvider: null, checkerProvider: null }],
      agentAccess: "full",
      thinking: "high",
      accessNoticeSeen: false,
    });
  });

  test("keeps the access and thinking defaults, and falls back to full and high", () => {
    expect(
      normalizeMachineSettings({ agentAccess: "scoped", thinking: "max", accessNoticeSeen: true }),
    ).toMatchObject({ agentAccess: "scoped", thinking: "max", accessNoticeSeen: true });
    expect(normalizeMachineSettings({ agentAccess: "root", thinking: "ultra" })).toMatchObject({
      agentAccess: "full",
      thinking: "high",
      accessNoticeSeen: false,
    });
  });

  test("clamps parallel instances to 1–4 and pads slots", () => {
    expect(normalizeMachineSettings({ maxParallelInstances: 9, slots: [] })).toMatchObject({
      maxParallelInstances: 4,
    });
    expect(normalizeMachineSettings({ maxParallelInstances: 3 }).slots).toHaveLength(3);
    expect(normalizeMachineSettings({ maxParallelInstances: 0 }).maxParallelInstances).toBe(1);
  });
});

describe("occupying factory labels", () => {
  test("uses the folder name when it is not a Factory slug", () => {
    expect(
      occupyingFactoryLabel({
        cwd: "/Users/k/Factories/TeaTimer",
        goal: "Build a tea timer",
      }),
    ).toBe("TeaTimer");
  });

  test("uses the thread goal when the folder is a Factory slug", () => {
    expect(
      occupyingFactoryLabel({
        cwd: "/Users/k/Factories/factory-20260826-1559-e91c",
        goal: "Build a tea timer\nKeep the steep under five minutes.",
      }),
    ).toBe("Build a tea timer");
  });

  test("uses the goal for a pull-request run working in its review tree", () => {
    expect(
      occupyingFactoryLabel({
        cwd: "/Users/k/Factories/owned-review-workspaces/2027692b8e8f/tree",
        goal: "Harden this RASP SDK with one proven technique",
      }),
    ).toBe("Harden this RASP SDK with one proven technique");
  });

  test("skips the Build then change path lead when naming a slug Factory", () => {
    expect(
      occupyingFactoryLabel({
        cwd: "/Users/k/Factories/factory-20260826-1559-e91c",
        goal: "Build the app, then change it from Floor.\n\nBuild a tea timer",
      }),
    ).toBe("Build a tea timer");
  });

  test("names the running Factories in the cap error", () => {
    expect(parallelInstanceLimitMessage([])).toBe(PARALLEL_INSTANCE_LIMIT_MESSAGE);
    expect(parallelInstanceLimitMessage(["TeaTimer"])).toBe(
      "TeaTimer is running. Stop it, or raise the limit in Settings → Factory.",
    );
    expect(parallelInstanceLimitMessage(["TeaTimer", "Initialize coding session"])).toBe(
      "TeaTimer and Initialize coding session are running. Stop one, or raise the limit in Settings → Factory.",
    );
  });

  test("counts runs that share a project name instead of naming the project once", () => {
    expect(parallelInstanceLimitMessage(["Test", "Test", "Test"])).toBe(
      "3 Test runs are running. Stop one, or raise the limit in Settings → Factory.",
    );
    expect(parallelInstanceLimitMessage(["Test", "TeaTimer", "Test"])).toBe(
      "2 Test runs and TeaTimer are running. Stop one, or raise the limit in Settings → Factory.",
    );
  });
});

describe("occupiesParallelSlot", () => {
  test("a delivered, archived, or failed Factory does not occupy a slot", () => {
    expect(occupiesParallelSlot({ status: "verified", tasks: workers("queued") })).toBe(false);
    expect(occupiesParallelSlot({ status: "archived", tasks: workers("started") })).toBe(false);
    expect(occupiesParallelSlot({ status: "failed" })).toBe(false);
  });

  test("forming or waiting does not occupy a slot", () => {
    expect(occupiesParallelSlot({ status: "forming" })).toBe(false);
    expect(occupiesParallelSlot({ status: "waiting_for_provider", tasks: [] })).toBe(false);
    expect(occupiesParallelSlot({ status: "needs_attention", tasks: workers("failed") })).toBe(
      false,
    );
    expect(occupiesParallelSlot({ status: "running", tasks: workers("started") })).toBe(true);
    expect(occupiesParallelSlot({ status: "running", tasks: [] })).toBe(false);
    expect(
      occupiesAttachedSlot({
        status: "running",
        engineAttached: true,
        tasks: [],
      }),
    ).toBe(false);
  });

  test("all worker stations complete does not occupy even while status is running", () => {
    expect(occupiesParallelSlot({ status: "running", tasks: workers("completed") })).toBe(false);
    expect(
      occupiesParallelSlot({
        status: "running",
        tasks: [{ id: "station_governor", status: "started" }, ...workers("completed")],
      }),
    ).toBe(false);
  });

  test("paused workers stay listed without occupying a slot", () => {
    expect(
      occupiesParallelSlot({
        status: "running",
        tasks: workers("started").map((task) => ({ ...task, controlState: "paused" })),
      }),
    ).toBe(false);
    expect(
      listsLiveFactory({
        status: "running",
        tasks: workers("started").map((task) => ({ ...task, controlState: "paused" })),
      }),
    ).toBe(true);
  });

  test("a detached running Factory does not occupy a slot", () => {
    expect(
      occupiesAttachedSlot({
        status: "running",
        engineAttached: false,
        tasks: workers("started"),
      }),
    ).toBe(false);
    expect(
      occupiesAttachedSlot({
        status: "running",
        engineAttached: true,
        tasks: workers("started"),
      }),
    ).toBe(true);
    expect(
      occupiesAttachedSlot({
        status: "running",
        engineAttached: true,
        tasks: workers("started").map((task) => ({ ...task, controlState: "paused" })),
      }),
    ).toBe(false);
  });

  test("maps a running host worker with a pending permission to a wait", () => {
    expect(
      occupancyAgentStatus({
        status: "running",
        attentionReason: "permission",
      }),
    ).toBe("permission");
    expect(
      occupancyAgentStatus({
        status: "running",
        attentionReason: null,
        pendingPermissions: [{ id: "permission_1" }],
      }),
    ).toBe("permission");
    expect(occupancyAgentStatus({ status: "running", attentionReason: null })).toBe("running");
  });

  test("idle or closed host workers do not occupy even when overlay tasks look started", () => {
    expect(
      occupiesLiveWorkerSlot({
        status: "running",
        engineAttached: true,
        tasks: workers("started"),
        agentStatuses: ["idle", "closed", "idle"],
      }),
    ).toBe(false);
    expect(
      occupiesLiveWorkerSlot({
        status: "running",
        engineAttached: true,
        tasks: workers("started"),
        agentStatuses: [],
      }),
    ).toBe(false);
    expect(
      occupiesLiveWorkerSlot({
        status: "running",
        engineAttached: true,
        tasks: workers("started"),
        agentStatuses: ["idle", "running"],
      }),
    ).toBe(true);
    expect(
      occupiesLiveWorkerSlot({
        status: "running",
        engineAttached: true,
        tasks: workers("started"),
        agentStatuses: null,
      }),
    ).toBe(true);
  });

  test("Checker overlay started with an idle host does not keep WORKING or occupy", () => {
    const checker: WatchTask = {
      id: "station_checker",
      role: "checking",
      label: "Checker",
      status: "started",
      dependsOn: [],
      agentActivity: "idle",
    };
    const floor = watchTaskPresentation(checker, false, false, true, null);
    const occupiesSlot = occupiesLiveWorkerSlot({
      status: "running",
      engineAttached: true,
      tasks: [
        {
          id: checker.id,
          role: checker.role,
          status: checker.status,
          controlState: null,
        },
      ],
      agentStatuses: ["idle"],
    });
    expect({ floorLive: floor.live, occupiesSlot, statusLabel: floor.statusLabel }).toEqual({
      floorLive: false,
      occupiesSlot: false,
      statusLabel: "Awaiting result",
    });
  });

  test("archived leftover Checker started tasks do not occupy even if a host agent looks running", () => {
    const leftover = [
      { id: "station_checker", role: "checking", status: "started", controlState: null },
    ];
    expect(listsLiveFactory({ status: "archived", tasks: leftover })).toBe(false);
    expect(
      occupiesLiveWorkerSlot({
        status: "archived",
        engineAttached: true,
        tasks: leftover,
        agentStatuses: ["running"],
      }),
    ).toBe(false);
  });

  test.each([
    {
      name: "attached active worker",
      engineAttached: true,
      controlState: null,
      agentActivity: "running",
      agentStatuses: ["running"],
      expectedLive: true,
    },
    {
      name: "paused station",
      engineAttached: true,
      controlState: "paused",
      agentActivity: "running",
      agentStatuses: ["running"],
      expectedLive: false,
    },
    {
      name: "pausing station",
      engineAttached: true,
      controlState: "pausing",
      agentActivity: "running",
      agentStatuses: ["running"],
      expectedLive: false,
    },
    {
      name: "detached engine",
      engineAttached: false,
      controlState: null,
      agentActivity: "running",
      agentStatuses: ["running"],
      expectedLive: false,
    },
    {
      name: "idle host worker",
      engineAttached: true,
      controlState: null,
      agentActivity: "idle",
      agentStatuses: ["idle"],
      expectedLive: false,
    },
    {
      name: "permission wait",
      engineAttached: true,
      controlState: null,
      agentActivity: "permission",
      agentStatuses: ["permission"],
      expectedLive: false,
    },
  ] as const)(
    "keeps Floor WORKING and sidebar occupancy aligned for $name",
    ({ engineAttached, controlState, agentActivity, agentStatuses, expectedLive }) => {
      const task: WatchTask = {
        id: "station_implementation",
        role: "implementation",
        label: "Creator Kai",
        status: "started",
        dependsOn: [],
        agentActivity,
      };
      const floor = watchTaskPresentation(
        task,
        false,
        false,
        engineAttached,
        controlState as WatchTaskControlState,
      );
      const occupiesSlot = occupiesLiveWorkerSlot({
        status: "running",
        engineAttached,
        tasks: [
          {
            id: task.id,
            role: task.role,
            status: task.status,
            controlState,
          },
        ],
        agentStatuses,
      });

      expect({ floorLive: floor.live, occupiesSlot }).toEqual({
        floorLive: expectedLive,
        occupiesSlot: expectedLive,
      });
    },
  );
});

describe("listsLiveFactory", () => {
  test("paused and waiting Floors stay listed without occupying a slot", () => {
    expect(listsLiveFactory({ status: "forming" })).toBe(true);
    expect(listsLiveFactory({ status: "waiting_for_provider", tasks: [] })).toBe(true);
    expect(listsLiveFactory({ status: "needs_attention", tasks: workers("failed") })).toBe(true);
    expect(listsLiveFactory({ status: "running", tasks: workers("started") })).toBe(true);
    expect(listsLiveFactory({ status: "running", tasks: workers("completed") })).toBe(false);
    expect(listsLiveFactory({ status: "verified" })).toBe(false);
    expect(listsLiveFactory({ status: "archived" })).toBe(false);
  });
});

describe("suggestFactorySlots", () => {
  test("raising the count fills new slots with a different class", () => {
    const slots = suggestFactorySlots({
      max: 2,
      existing: [{ makerProvider: CLAUDE, checkerProvider: CODEX }],
      live: LIVE,
    });
    expect(slots).toHaveLength(2);
    expect(slots[0]).toEqual({ makerProvider: CLAUDE, checkerProvider: CODEX });
    expect(slots[1]?.makerProvider).toBe(CODEX);
    expect(slots[1]?.checkerProvider).toBe(CLAUDE);
  });
});

describe("assignInstanceBindings", () => {
  test("automatic formation uses defaults while an exact explicit binding remains selectable", () => {
    const defaultPi = "pi/minimax/MiniMax-M3" as ProviderModelRef;
    const explicitPi = "pi/openai/cn-vision" as ProviderModelRef;
    const goose = "factory-goose/zai_coding_plan/glm-5.3" as ProviderModelRef;
    const automatic = [
      { provider: defaultPi, independenceClass: "minimax" },
      { provider: goose, independenceClass: "zai-glm" },
    ];
    const eligible = [...automatic, { provider: explicitPi, independenceClass: "openai-codex" }];

    expect(
      assignInstanceBindings({
        settings: defaultMachineSettings(),
        automatic,
        eligible,
        occupyingMakers: [],
      }),
    ).toEqual({ maker: defaultPi, checker: goose });
    expect(
      assignInstanceBindings({
        settings: defaultMachineSettings(),
        automatic,
        eligible,
        occupyingMakers: [],
        requestedMaker: explicitPi,
      }),
    ).toEqual({ maker: explicitPi, checker: defaultPi });
  });

  test("an explicit maker wins and a same-class checker is ignored", () => {
    expect(
      assignInstanceBindings({
        settings: {
          maxParallelInstances: 2,
          slots: [
            { makerProvider: CLAUDE, checkerProvider: FABLE },
            { makerProvider: CODEX, checkerProvider: CLAUDE },
          ],
        },
        automatic: LIVE,
        eligible: LIVE,
        occupyingMakers: [],
        requestedMaker: CLAUDE,
        requestedChecker: FABLE,
      }),
    ).toEqual({ maker: CLAUDE, checker: CODEX });
  });

  test("the next Factory prefers an unused independence class", () => {
    expect(
      assignInstanceBindings({
        settings: defaultMachineSettings(),
        automatic: LIVE,
        eligible: LIVE,
        occupyingMakers: [CLAUDE],
      }),
    ).toEqual({ maker: CODEX, checker: CLAUDE });
  });

  test("a pinned Checker is not filled from the Maker class", () => {
    const assigned = assignInstanceBindings({
      settings: {
        maxParallelInstances: 1,
        slots: [{ makerProvider: OPENCODE, checkerProvider: CLAUDE }],
      },
      automatic: OPENCODE_LIVE,
      eligible: OPENCODE_LIVE,
      occupyingMakers: [],
    });
    expect(assigned).toEqual({ maker: OPENCODE, checker: null });
    expect(
      independentPinnedCheckerMissing({
        settings: {
          maxParallelInstances: 1,
          slots: [{ makerProvider: OPENCODE, checkerProvider: CLAUDE }],
        },
        assignedChecker: assigned.checker,
      }),
    ).toBe(true);
  });

  test("a pinned Checker never substitutes a live sibling on the same provider", () => {
    expect(
      assignInstanceBindings({
        settings: {
          maxParallelInstances: 1,
          slots: [{ makerProvider: OPENCODE, checkerProvider: CLAUDE }],
        },
        automatic: [
          { provider: OPENCODE, independenceClass: "opencode-agent" },
          { provider: FABLE, independenceClass: "anthropic-claude" },
        ],
        eligible: [
          { provider: OPENCODE, independenceClass: "opencode-agent" },
          { provider: FABLE, independenceClass: "anthropic-claude" },
        ],
        occupyingMakers: [],
      }),
    ).toEqual({ maker: OPENCODE, checker: null });
  });

  test("a pinned Pi Checker remains exact when only vendor siblings are live", () => {
    const minimax = "pi/minimax/MiniMax-M3" as ProviderModelRef;
    const sibling = "pi/minimax/MiniMax-M2.7" as ProviderModelRef;
    const anthropic = "pi/anthropic/claude-sonnet-5" as ProviderModelRef;
    const settings = {
      maxParallelInstances: 1,
      slots: [{ makerProvider: OPENCODE, checkerProvider: minimax }],
    };
    const maker = { provider: OPENCODE, independenceClass: "opencode-agent" };
    expect(
      assignInstanceBindings({
        settings,
        automatic: [maker, { provider: anthropic, independenceClass: "anthropic-claude" }],
        eligible: [maker, { provider: anthropic, independenceClass: "anthropic-claude" }],
        occupyingMakers: [],
      }),
    ).toEqual({ maker: OPENCODE, checker: null });
    expect(
      assignInstanceBindings({
        settings,
        automatic: [maker, { provider: sibling, independenceClass: "minimax" }],
        eligible: [maker, { provider: sibling, independenceClass: "minimax" }],
        occupyingMakers: [],
      }),
    ).toEqual({ maker: OPENCODE, checker: null });
  });

  test("a pinned Checker stays on the catalog host when usage dropped it from live", () => {
    expect(
      assignInstanceBindings({
        settings: {
          maxParallelInstances: 1,
          slots: [{ makerProvider: OPENCODE, checkerProvider: CLAUDE }],
        },
        automatic: OPENCODE_LIVE,
        eligible: [
          { provider: OPENCODE, independenceClass: "opencode-agent" },
          { provider: CLAUDE, independenceClass: "anthropic-claude" },
        ],
        occupyingMakers: [],
      }),
    ).toEqual({ maker: OPENCODE, checker: CLAUDE });
  });
});
