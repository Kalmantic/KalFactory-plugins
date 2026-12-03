import { describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import type { FactoryPlan } from "../contracts.shared";
import {
  rebindCheckpointTasksToLive,
  rebindFactoryDispatchToLiveCatalog,
  validateRuntimePlanTranslation,
} from "./live-factory-rebind.shared";

const assembly = softwareApplicationPreset({
  packDigest: `sha256:${"a".repeat(64)}`,
  defaultMakerProvider: "codex/gpt-5.4",
  documentationProvider: "codex/gpt-5.4",
  providerPool: ["codex/gpt-5.4", "claude/opus"],
  resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
  governorModeId: "read",
  makerModeId: "write",
  checkerModeId: "verify",
});

const plan: FactoryPlan = {
  revision: 1,
  resolvedAssurance: "independent",
  stations: [
    {
      stationId: "station_discovery",
      role: "discovery",
      skillId: "product-discovery",
      authority: "read",
      provider: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      providerPin: "preferred",
      parallelizable: false,
      reviewsOutput: null,
    },
    {
      stationId: "station_product_checker",
      role: "productCheck",
      skillId: "product-checker",
      authority: "verify",
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      providerPin: "preferred",
      parallelizable: false,
      reviewsOutput: "discovery",
    },
  ],
};

describe("live Factory rebind", () => {
  test("keeps a missing exact required model through catalog refresh and checkpoint reload", () => {
    const pin = "claude/claude-haiku-4-5" as const;
    const pinnedAssembly = { ...assembly, providerPool: ["codex/gpt-5.4" as const, pin] };
    const pinnedPlan: FactoryPlan = {
      ...plan,
      stations: plan.stations.map((station, index) =>
        index === 1 ? { ...station, provider: pin, providerPin: "required" as const } : station,
      ),
    };
    const catalog = ["codex/gpt-5.4", "claude/claude-opus-5"] as const;
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly: pinnedAssembly,
      plan: pinnedPlan,
      catalogBindings: catalog,
    });
    expect(rebound.plan).toEqual(pinnedPlan);
    const tasks = pinnedPlan.stations.map(
      ({ stationId, provider, independenceClass, providerPin }) => ({
        id: stationId,
        provider,
        independenceClass,
        providerPin,
      }),
    );
    const restoredTasks = JSON.parse(JSON.stringify(tasks)) as typeof tasks;
    expect(
      rebindCheckpointTasksToLive(restoredTasks, catalog, assembly.resolvedProviderClasses),
    ).toEqual(tasks);
  });

  test("a changed automatic provider default cannot replace a required station model", () => {
    const pin = "claude/claude-haiku-4-5" as const;
    const selectedAssembly = {
      ...assembly,
      defaultMakerProvider: pin,
      providerPool: [pin, "codex/gpt-5.4" as const],
      providerSelection: {
        schemaVersion: 1 as const,
        automaticDefaults: [pin, "codex/gpt-5.4" as const],
        explicitBindings: [],
      },
    };
    const pinnedPlan: FactoryPlan = {
      ...plan,
      stations: plan.stations.map((station, index) =>
        index === 1 ? { ...station, provider: pin, providerPin: "required" as const } : station,
      ),
    };
    const catalog = ["codex/gpt-5.4", "claude/claude-opus-5"] as const;
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly: selectedAssembly,
      plan: pinnedPlan,
      catalogBindings: catalog,
      catalogDefaultBindings: catalog,
    });
    expect(rebound.plan).toEqual(pinnedPlan);
    expect(rebound.assembly.defaultMakerProvider).toBe("claude/claude-opus-5");
  });

  test("rejects an unreceipted required model replacement but accepts your explicit switch", () => {
    const pin = "claude/claude-haiku-4-5" as const;
    const alternative = "claude/claude-opus-5" as const;
    const approved: FactoryPlan = {
      ...plan,
      stations: plan.stations.map((station, index) =>
        index === 1 ? { ...station, provider: pin, providerPin: "required" as const } : station,
      ),
    };
    const tasks = approved.stations.map((station, index) => ({
      id: station.stationId,
      provider: index === 1 ? alternative : station.provider,
      independenceClass: station.independenceClass,
      providerPin: station.providerPin,
    }));
    expect(
      validateRuntimePlanTranslation(approved, approved, assembly.resolvedProviderClasses, tasks),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        approved,
        approved,
        assembly.resolvedProviderClasses,
        tasks,
        new Set(["station_product_checker"]),
      ),
    ).toBe(true);
  });

  test.each(["preferred", "required"] as const)(
    "a resolved model cannot override the current required task pin when the approved pin was %s",
    (providerPin) => {
      const pin = "claude/claude-haiku-4-5" as const;
      const approved: FactoryPlan = {
        ...plan,
        stations: plan.stations.map((station, index) =>
          index === 1 ? { ...station, provider: pin, providerPin } : station,
        ),
      };
      const tasks = approved.stations.map((station) => ({
        id: station.stationId,
        provider: station.provider,
        independenceClass: station.independenceClass,
        providerPin: "required" as const,
        resolvedBinding: {
          provider:
            station.stationId === "station_product_checker"
              ? ("claude/claude-opus-5" as const)
              : station.provider,
          independenceClass: station.independenceClass,
        },
      }));
      expect(
        validateRuntimePlanTranslation(
          approved,
          approved,
          assembly.resolvedProviderClasses,
          tasks,
          new Set(["station_product_checker"]),
        ),
      ).toBe(false);
    },
  );

  test("keeps an exact assigned OpenCode model even when a ranked sibling appears first", () => {
    const assignedMaker = "opencode/opencode/glm-5" as const;
    const firstFailover = "opencode/opencode/deepseek-v4-flash" as const;
    const pinnedAssembly = {
      ...assembly,
      defaultMakerProvider: assignedMaker,
      documentationProvider: assignedMaker,
      providerPool: [firstFailover, assignedMaker],
      resolvedProviderClasses: {
        ...assembly.resolvedProviderClasses,
        opencode: "opencode-agent",
      },
    };
    const pinnedPlan: FactoryPlan = {
      ...plan,
      stations: [
        {
          ...plan.stations[0]!,
          provider: assignedMaker,
          independenceClass: "opencode-agent",
          providerPin: "required",
        },
      ],
    };

    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly: pinnedAssembly,
      plan: pinnedPlan,
      catalogBindings: [firstFailover, assignedMaker],
    });

    expect(rebound.assembly.defaultMakerProvider).toBe(assignedMaker);
    expect(rebound.plan.stations[0]).toMatchObject({
      provider: assignedMaker,
      independenceClass: "opencode-agent",
      providerPin: "required",
    });
    expect(rebound.assembly.providerPool).toEqual([firstFailover, assignedMaker]);
  });

  test("required stations keep their exact model when same-class alternatives are available", () => {
    const approvedMaker = "opencode/opencode/glm-5" as const;
    const sameClassFallback = "opencode/opencode/deepseek-v4-flash" as const;
    const pinnedAssembly = {
      ...assembly,
      defaultMakerProvider: approvedMaker,
      documentationProvider: approvedMaker,
      providerPool: [approvedMaker, "claude/claude-opus-5" as const],
      resolvedProviderClasses: {
        ...assembly.resolvedProviderClasses,
        opencode: "opencode-agent",
      },
    };
    const pinnedPlan: FactoryPlan = {
      ...plan,
      stations: [
        {
          ...plan.stations[0]!,
          provider: approvedMaker,
          independenceClass: "opencode-agent",
          providerPin: "required",
        },
      ],
    };

    expect(
      rebindFactoryDispatchToLiveCatalog({
        assembly: pinnedAssembly,
        plan: pinnedPlan,
        catalogBindings: [sameClassFallback, "claude/claude-opus-5"],
      }).plan.stations[0],
    ).toMatchObject({
      provider: approvedMaker,
      independenceClass: "opencode-agent",
      providerPin: "required",
    });
    expect(
      rebindFactoryDispatchToLiveCatalog({
        assembly: pinnedAssembly,
        plan: pinnedPlan,
        catalogBindings: ["claude/claude-opus-5"],
      }).plan.stations[0],
    ).toMatchObject({
      provider: approvedMaker,
      independenceClass: "opencode-agent",
    });
  });

  test("never translates a pinned Governor, whether its exact binding is live or missing", () => {
    const pinnedGovernor = "codex/gpt-5.4" as const;
    const pinnedAssembly = {
      ...assembly,
      governorProvider: pinnedGovernor,
    };

    expect(
      rebindFactoryDispatchToLiveCatalog({
        assembly: pinnedAssembly,
        plan,
        catalogBindings: ["codex/gpt-5.5", pinnedGovernor, "claude/claude-opus-5"],
      }).assembly.governorProvider,
    ).toBe(pinnedGovernor);
    expect(
      rebindFactoryDispatchToLiveCatalog({
        assembly: pinnedAssembly,
        plan,
        catalogBindings: ["claude/claude-opus-5"],
      }).assembly.governorProvider,
    ).toBe(pinnedGovernor);
  });

  test("Retry rewrites leftover pool, maker, and station models onto the live catalog", () => {
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly,
      plan,
      catalogBindings: ["codex/gpt-5.5", "claude/claude-opus-5"],
    });
    expect(rebound.assembly.providerPool).toEqual(["codex/gpt-5.5", "claude/claude-opus-5"]);
    expect(rebound.assembly.defaultMakerProvider).toBe("codex/gpt-5.5");
    expect(rebound.assembly.documentationProvider).toBe("codex/gpt-5.5");
    expect(rebound.plan.stations.map((station) => station.provider)).toEqual([
      "codex/gpt-5.5",
      "claude/claude-opus-5",
    ]);
    expect(rebound.plan.resolvedAssurance).toBe("independent");
  });

  test("policy retry moves automatic defaults only within provider and preserves explicit pins", () => {
    const explicit = "pi/minimax/MiniMax-M2.7" as const;
    const oldDefault = "pi/minimax/MiniMax-M3" as const;
    const newDefault = "pi/minimax/MiniMax-M3.1" as const;
    const selectedAssembly = {
      ...assembly,
      providerPool: [oldDefault, explicit, "factory-goose/zai_coding_plan/glm-5.3" as const],
      defaultMakerProvider: oldDefault,
      documentationProvider: oldDefault,
      resolvedProviderClasses: {
        ...assembly.resolvedProviderClasses,
        [oldDefault]: "minimax",
        [newDefault]: "minimax",
        [explicit]: "minimax",
        "factory-goose/zai_coding_plan/glm-5.3": "zai-glm",
      },
      providerSelection: {
        schemaVersion: 1 as const,
        automaticDefaults: [oldDefault, "factory-goose/zai_coding_plan/glm-5.3" as const],
        explicitBindings: [explicit],
      },
    };
    const selectedPlan: FactoryPlan = {
      ...plan,
      stations: [
        { ...plan.stations[0]!, provider: oldDefault, independenceClass: "minimax" },
        { ...plan.stations[1]!, provider: explicit, independenceClass: "minimax" },
      ],
    };
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly: selectedAssembly,
      plan: selectedPlan,
      catalogBindings: [
        newDefault,
        "pi/minimax/MiniMax-M2.8",
        "factory-goose/zai_coding_plan/glm-5.3",
        "codex/gpt-5.5",
      ],
      catalogDefaultBindings: [
        newDefault,
        "factory-goose/zai_coding_plan/glm-5.3",
        "codex/gpt-5.5",
      ],
    });
    expect(rebound.assembly.providerPool).toEqual([
      newDefault,
      "factory-goose/zai_coding_plan/glm-5.3",
      explicit,
    ]);
    expect(rebound.plan.stations.map((station) => station.provider)).toEqual([
      newDefault,
      explicit,
    ]);
    expect(rebound.assembly.providerSelection?.automaticDefaults).toEqual([
      newDefault,
      "factory-goose/zai_coding_plan/glm-5.3",
    ]);
    expect(
      rebindFactoryDispatchToLiveCatalog({
        assembly: rebound.assembly,
        plan: rebound.plan,
        catalogBindings: [newDefault, "codex/gpt-5.5"],
        catalogDefaultBindings: [newDefault, "codex/gpt-5.5"],
      }).assembly.providerPool,
    ).not.toContain("codex/gpt-5.5");
    const temporarilyAbsent = rebindFactoryDispatchToLiveCatalog({
      assembly: rebound.assembly,
      plan: rebound.plan,
      catalogBindings: ["factory-goose/zai_coding_plan/glm-5.3"],
      catalogDefaultBindings: ["factory-goose/zai_coding_plan/glm-5.3"],
    });
    expect(temporarilyAbsent.assembly.providerPool).not.toContain(newDefault);
    expect(temporarilyAbsent.assembly.providerSelection?.automaticDefaults).toContain(newDefault);
    const returned = rebindFactoryDispatchToLiveCatalog({
      assembly: temporarilyAbsent.assembly,
      plan: temporarilyAbsent.plan,
      catalogBindings: [newDefault, "factory-goose/zai_coding_plan/glm-5.3"],
      catalogDefaultBindings: [newDefault, "factory-goose/zai_coding_plan/glm-5.3"],
    });
    expect(returned.assembly.providerPool).toContain(newDefault);
  });

  test("rebases leftover checkpoint task providers onto the live catalog", () => {
    const tasks = rebindCheckpointTasksToLive(
      [
        { id: "station_approach", provider: "codex/gpt-5.4" },
        { id: "station_approach_review", provider: "claude/opus" },
      ],
      ["codex/gpt-5.5", "claude/claude-opus-5"],
      assembly.resolvedProviderClasses,
    );
    expect(tasks.map((task) => task.provider)).toEqual(["codex/gpt-5.5", "claude/claude-opus-5"]);
  });

  test("a future live catalog row still replaces a leftover model id", () => {
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly,
      plan,
      catalogBindings: ["codex/gpt-9.0", "claude/claude-opus-5"],
    });
    expect(rebound.assembly.providerPool).toEqual(["codex/gpt-9.0", "claude/claude-opus-5"]);
    expect(rebound.assembly.defaultMakerProvider).toBe("codex/gpt-9.0");
    expect(rebound.plan.stations.map((station) => station.provider)).toEqual([
      "codex/gpt-9.0",
      "claude/claude-opus-5",
    ]);
  });

  test("does not invent a catalog when the host has none", () => {
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly,
      plan,
      catalogBindings: null,
    });
    expect(rebound.assembly).toEqual(assembly);
    expect(rebound.plan).toEqual(plan);
  });

  test("keeps exact station models when their catalog rows still exist", () => {
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly,
      plan,
      catalogBindings: ["codex/gpt-5.4", "codex/gpt-5.5", "claude/opus", "claude/claude-opus-5"],
    });
    expect(rebound.assembly.providerPool).toEqual([
      "codex/gpt-5.5",
      "codex/gpt-5.4",
      "claude/claude-opus-5",
      "claude/opus",
    ]);
    expect(rebound.plan.stations.map((station) => station.provider)).toEqual([
      "codex/gpt-5.4",
      "claude/opus",
    ]);
  });

  test("a leftover Codex station on a Claude-only host moves onto live Anthropic", () => {
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly,
      plan,
      catalogBindings: ["claude/claude-opus-5"],
    });
    expect(rebound.assembly.providerPool).toEqual(["claude/claude-opus-5"]);
    expect(rebound.assembly.defaultMakerProvider).toBe("claude/claude-opus-5");
    expect(rebound.plan.stations.map((station) => station.provider)).toEqual([
      "claude/claude-opus-5",
      "claude/claude-opus-5",
    ]);
    expect(
      rebindCheckpointTasksToLive(
        [{ id: "station_approach", provider: "codex/gpt-5.4" }],
        ["claude/claude-opus-5"],
        assembly.resolvedProviderClasses,
      ),
    ).toEqual([
      {
        id: "station_approach",
        provider: "claude/claude-opus-5",
        independenceClass: "anthropic-claude",
      },
    ]);
  });

  test("missing Codex keeps independent review by landing on live OpenCode instead of Claude", () => {
    const assemblyWithOpenCode = {
      ...assembly,
      resolvedProviderClasses: {
        ...assembly.resolvedProviderClasses,
        opencode: "opencode-agent",
      },
    };
    const rebound = rebindFactoryDispatchToLiveCatalog({
      assembly: assemblyWithOpenCode,
      plan,
      catalogBindings: ["claude/claude-opus-5", "opencode/default"],
    });
    expect(rebound.assembly.providerPool).toEqual(["claude/claude-opus-5", "opencode/default"]);
    expect(rebound.plan.stations.map((station) => station.provider)).toEqual([
      "opencode/default",
      "claude/claude-opus-5",
    ]);
    expect(rebound.plan.stations.map((station) => station.independenceClass)).toEqual([
      "opencode-agent",
      "anthropic-claude",
    ]);
    expect(
      rebindCheckpointTasksToLive(
        [
          { id: "station_approach", provider: "codex/gpt-5.4" },
          { id: "station_approach_review", provider: "claude/opus" },
        ],
        ["claude/claude-opus-5", "opencode/default"],
        assemblyWithOpenCode.resolvedProviderClasses,
      ).map((task) => task.provider),
    ).toEqual(["opencode/default", "claude/claude-opus-5"]);
  });

  test("accepts only provider translation while preserving the approved plan contract", () => {
    const translated: FactoryPlan = {
      ...plan,
      stations: plan.stations.map((station) =>
        station.stationId === "station_discovery"
          ? {
              ...station,
              provider: "opencode/default",
              independenceClass: "opencode-agent",
            }
          : { ...station, provider: "claude/claude-opus-5" },
      ),
    };
    const classes = {
      codex: "openai-codex",
      claude: "anthropic-claude",
      opencode: "opencode-agent",
    };

    expect(validateRuntimePlanTranslation(plan, translated, classes)).toBe(true);
    expect(
      validateRuntimePlanTranslation(
        plan,
        {
          ...translated,
          stations: translated.stations.map((station, index) =>
            index === 0 ? { ...station, providerPin: "required" as const } : station,
          ),
        },
        classes,
      ),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        plan,
        {
          ...translated,
          stations: translated.stations.map((station, index) =>
            index === 0 ? { ...station, authority: "write" as const } : station,
          ),
        },
        classes,
      ),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        plan,
        {
          ...translated,
          stations: translated.stations.map((station, index) =>
            index === 1 ? { ...station, reviewsOutput: null } : station,
          ),
        },
        classes,
      ),
    ).toBe(false);
  });

  test("rejects unapproved required model translations, including same-class replacements", () => {
    const classes = {
      codex: "openai-codex",
      claude: "anthropic-claude",
      opencode: "opencode-agent",
    };
    const requiredPlan: FactoryPlan = {
      ...plan,
      stations: plan.stations.map((station, index) =>
        index === 0 ? { ...station, providerPin: "required" as const } : station,
      ),
    };
    const translated = (provider: string, independenceClass: string): FactoryPlan => ({
      ...requiredPlan,
      stations: requiredPlan.stations.map((station, index) =>
        index === 0
          ? {
              ...station,
              provider: provider as FactoryPlan["stations"][number]["provider"],
              independenceClass,
            }
          : station,
      ),
    });

    expect(validateRuntimePlanTranslation(requiredPlan, requiredPlan, classes)).toBe(true);
    expect(
      validateRuntimePlanTranslation(
        requiredPlan,
        translated("codex/gpt-5.5", "openai-codex"),
        classes,
      ),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        requiredPlan,
        translated("opencode/default", "opencode-agent"),
        classes,
      ),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        requiredPlan,
        translated("codex/gpt-5.5", "opencode-agent"),
        classes,
      ),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        requiredPlan,
        translated("future/model", "future-agent"),
        classes,
      ),
    ).toBe(false);
  });

  test("rejects independent review collapse in persisted plans and effective task bindings", () => {
    const classes = {
      codex: "openai-codex",
      claude: "anthropic-claude",
      opencode: "opencode-agent",
    };
    const collapsedPlan: FactoryPlan = {
      ...plan,
      stations: plan.stations.map((station, index) =>
        index === 1
          ? {
              ...station,
              provider: "codex/gpt-5.5",
              independenceClass: "openai-codex",
            }
          : station,
      ),
    };

    expect(validateRuntimePlanTranslation(plan, collapsedPlan, classes)).toBe(false);
    expect(
      validateRuntimePlanTranslation(
        { ...plan, resolvedAssurance: "single_path" },
        { ...collapsedPlan, resolvedAssurance: "single_path" },
        classes,
      ),
    ).toBe(true);
    expect(
      validateRuntimePlanTranslation(plan, plan, classes, [
        {
          id: "station_discovery",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
        },
        {
          id: "station_product_checker",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
          resolvedBinding: {
            provider: "codex/gpt-5.5",
            independenceClass: "openai-codex",
          },
        },
      ]),
    ).toBe(false);
    expect(
      validateRuntimePlanTranslation(plan, plan, classes, [
        {
          id: "station_discovery",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
        },
        {
          id: "station_product_checker",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
        },
      ]),
    ).toBe(true);
  });
});
