import { afterEach, describe, expect, test } from "vitest";
import { appMakerCheckerPreset } from "../assemblies/presets.shared";
import { validateRuntimePlanTranslation } from "./live-factory-rebind.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import { compileFactoryTemplate, withRequiredSlotBindings } from "../templates/compiler.server";
import {
  attemptedProvidersForStation,
  chooseAutomaticStationProvider,
  exhaustedBindingsFromAutomaticSwitches,
  planAutomaticStationProviderRecovery,
  planAutomaticStationProviders,
  stationFailedFromProvider,
  withAutomaticStationProviders,
  type AutomaticProviderSwitchCheckpoint,
} from "./automatic-provider-switch.shared";
import { clearHostModelPrices, recordHostModelPrice } from "./model-cost.shared";

const classes: Record<string, string> = {
  claude: "anthropic-claude",
  codex: "openai-codex",
  opencode: "opencode-agent",
};

function independenceClassFor(binding: string): string | undefined {
  return classes[binding.slice(0, binding.indexOf("/"))];
}

function checkpoint(input: {
  current: string;
  pin?: "preferred" | "required";
  assurance?: "independent" | "single_path";
  counterpart?: string;
  eligiblePool?: boolean;
  receipts?: AutomaticProviderSwitchCheckpoint["providerSwitchReceipts"];
}): AutomaticProviderSwitchCheckpoint {
  return {
    revision: 4,
    assembly: {
      failover: { automaticWithinProviderPool: input.eligiblePool !== false },
    },
    plan: {
      resolvedAssurance: input.assurance ?? "independent",
      stations: [
        {
          stationId: "station_implementation",
          role: "implementation",
          skillId: "maker",
          authority: "write",
          provider: "codex/gpt-5.5",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: null,
        },
        {
          stationId: "station_checking",
          role: "checking",
          skillId: "checker",
          authority: "verify",
          provider: input.current,
          independenceClass: independenceClassFor(input.current) ?? "unknown",
          providerPin: input.pin ?? "preferred",
          parallelizable: false,
          reviewsOutput: "implementation",
        },
      ],
    },
    tasks: [
      {
        id: "station_implementation",
        status: "completed",
        provider: "codex/gpt-5.5",
        generation: 1,
        independenceClass: "openai-codex",
        resolvedBinding: {
          independenceClass: "openai-codex",
        },
      },
      {
        id: "station_checking",
        status: "failed",
        provider: input.current,
        generation: 2,
        independenceClass: independenceClassFor(input.current),
        providerPin: input.pin ?? "preferred",
        lastRawText: JSON.stringify({
          ok: false,
          code: "waiting_for_provider",
          message: "Required provider binding is unavailable",
        }),
      },
    ],
    commandIds: [],
    providerSwitchReceipts: input.receipts,
  };
}

describe("automatic Factory provider selection", () => {
  test("a required model pin never moves to another Haiku model during recovery", () => {
    const binding = "claude/claude-haiku-4-5";
    expect(
      planAutomaticStationProviders({
        checkpoint: checkpoint({ current: binding, pin: "required" }),
        eligible: [binding, "claude/claude-3-5-haiku-latest"],
        independenceClassFor,
        factoryStatus: "waiting_for_provider",
      }),
    ).toEqual([]);
  });

  afterEach(() => {
    clearHostModelPrices();
  });

  test("a capacity-failed station switches within its eligible models and stops when exhausted", () => {
    const failed = checkpoint({ current: "claude/opus", pin: "preferred" });
    failed.tasks[1]!.lastRawText =
      "[System Error] Selected model is at capacity. Please try a different model.";

    expect(stationFailedFromProvider(failed.tasks[1]!)).toBe(true);
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: ["claude/opus", "claude/claude-haiku-4-5", "codex/gpt-5.5"],
        independenceClassFor,
      }),
    ).toEqual([
      expect.objectContaining({
        stationId: "station_checking",
        fromProvider: "claude/opus",
        toProvider: "claude/claude-haiku-4-5",
      }),
    ]);
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: ["claude/opus", "codex/gpt-5.5"],
        independenceClassFor,
      }),
    ).toEqual([]);
    expect(
      stationFailedFromProvider({
        lastRawText: "We should monitor whether the selected model is at capacity.",
      }),
    ).toBe(false);
  });

  test("a low-balance station is a provider failure Factory can walk away from", () => {
    expect(stationFailedFromProvider({ lastRawText: "Balance is too low" })).toBe(true);
    expect(stationFailedFromProvider({ lastRawText: "insufficient credits" })).toBe(true);
    expect(
      stationFailedFromProvider({
        lastRawText:
          '{"ok":false,"code":"incomplete_handoff","message":"Writer did not return a final JSON receipt after continuation. Partial work was preserved."}',
      }),
    ).toBe(true);
  });

  test("Retry of an incomplete writer handoff walks to the next live Claude model", () => {
    const failed = checkpoint({
      current: "claude/claude-opus-5",
      pin: "preferred",
      counterpart: "codex/gpt-5.5",
    });
    failed.tasks = [
      {
        id: "station_implementation",
        status: "failed",
        provider: "claude/claude-opus-5",
        generation: 10,
        independenceClass: "anthropic-claude",
        providerPin: "preferred",
        lastRawText: JSON.stringify({
          ok: false,
          code: "incomplete_handoff",
          message:
            "Writer did not return a final JSON receipt after continuation. Partial work was preserved.",
        }),
      },
      {
        id: "station_checking",
        status: "canceled",
        provider: "codex/gpt-5.5",
        generation: 0,
        independenceClass: "openai-codex",
        providerPin: "preferred",
      },
    ];
    failed.plan.stations[0] = {
      ...failed.plan.stations[0]!,
      provider: "claude/claude-opus-5",
      independenceClass: "anthropic-claude",
      providerPin: "preferred",
      reviewsOutput: null,
    };
    failed.plan.stations[1] = {
      ...failed.plan.stations[1]!,
      provider: "codex/gpt-5.5",
      independenceClass: "openai-codex",
      reviewsOutput: "implementation",
    };
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: [
          "claude/claude-opus-5",
          "claude/claude-sonnet-5",
          "claude/claude-haiku-4-5",
          "codex/gpt-5.5",
        ],
        independenceClassFor,
      }),
    ).toEqual([
      expect.objectContaining({
        stationId: "station_implementation",
        fromProvider: "claude/claude-opus-5",
        toProvider: "claude/claude-sonnet-5",
      }),
    ]);
  });

  test("an unpinned Checker on Haiku falls back to a Haiku-tier model, never Opus", () => {
    const failed = checkpoint({ current: "claude/claude-haiku-4-5", pin: "preferred" });
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: [
          "claude/claude-opus-5",
          "claude/claude-sonnet-5",
          "claude/claude-haiku-4-5",
          "claude/claude-3-5-haiku",
        ],
        independenceClassFor,
      }),
    ).toEqual([
      expect.objectContaining({
        stationId: "station_checking",
        fromProvider: "claude/claude-haiku-4-5",
        toProvider: "claude/claude-3-5-haiku",
        providerPin: "preferred",
      }),
    ]);
  });

  test("an unpinned Haiku station with only pricier models left stays put and names the cheapest one", () => {
    const failed = checkpoint({ current: "claude/claude-haiku-4-5", pin: "preferred" });
    const input = {
      checkpoint: failed,
      eligible: [
        "claude/claude-opus-5",
        "claude/claude-fable-5",
        "claude/claude-sonnet-5",
        "claude/claude-haiku-4-5",
      ] as const,
      independenceClassFor,
    };
    expect(planAutomaticStationProviders({ ...input, eligible: [...input.eligible] })).toEqual([]);
    expect(
      planAutomaticStationProviderRecovery({ ...input, eligible: [...input.eligible] }),
    ).toEqual({
      switches: [],
      heldForCost: [
        {
          stationId: "station_checking",
          generation: 2,
          fromProvider: "claude/claude-haiku-4-5",
          pricierProvider: "claude/claude-sonnet-5",
        },
      ],
    });
  });

  test("a preferred Haiku pin crosses providers only to a model the host prices at Haiku or below", () => {
    recordHostModelPrice("opencode/opencode/glm-5.3", "opencode", {
      metadata: { cost: { input: 0.6, output: 2.2 } },
    });
    recordHostModelPrice("opencode/anthropic/claude-opus-4-8", "opencode", {
      metadata: { cost: { input: 5, output: 25 } },
    });
    const failed = checkpoint({ current: "claude/claude-haiku-4-5", pin: "preferred" });
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: [
          "claude/claude-opus-5",
          "claude/claude-haiku-4-5",
          "opencode/anthropic/claude-opus-4-8",
          "opencode/opencode/glm-5.3",
        ],
        independenceClassFor,
      }),
    ).toEqual([
      expect.objectContaining({
        fromProvider: "claude/claude-haiku-4-5",
        toProvider: "opencode/opencode/glm-5.3",
      }),
    ]);
  });

  test("a model with no known price or tier counts as the most expensive", () => {
    const failed = checkpoint({ current: "claude/claude-haiku-4-5", pin: "preferred" });
    expect(
      planAutomaticStationProviderRecovery({
        checkpoint: failed,
        eligible: ["claude/claude-haiku-4-5", "opencode/default"],
        independenceClassFor,
      }).heldForCost,
    ).toEqual([expect.objectContaining({ pricierProvider: "opencode/default" })]);
  });

  test("Factory picks the next ranked eligible host instead of asking the user to switch", () => {
    expect(
      chooseAutomaticStationProvider({
        currentProvider: "claude/opus",
        eligible: ["codex/gpt-5.5", "claude/opus", "claude/claude-haiku-4-5"],
        nextIndependenceClass: independenceClassFor,
      }),
    ).toBe("claude/claude-haiku-4-5");
  });

  test("quota on Opus walks to another Claude model before leaving the provider family", () => {
    expect(
      chooseAutomaticStationProvider({
        currentProvider: "claude/claude-opus-4-6",
        eligible: [
          "claude/claude-opus-4-6",
          "claude/claude-fable-5",
          "claude/claude-haiku-4-5",
          "codex/gpt-5.5",
        ],
        nextIndependenceClass: independenceClassFor,
      }),
    ).toBe("claude/claude-haiku-4-5");
  });

  test("independent review will not put the Checker on the Maker's class", () => {
    expect(
      chooseAutomaticStationProvider({
        currentProvider: "claude/opus",
        eligible: ["claude/opus", "codex/gpt-5.5", "opencode/default"],
        nextIndependenceClass: independenceClassFor,
        resolvedAssurance: "independent",
        counterpartClasses: ["openai-codex"],
      }),
    ).toBe("opencode/default");
  });

  test("a required pin keeps its exact model even when another model in the class is ready", () => {
    const saved = checkpoint({ current: "claude/claude-haiku-4-5", pin: "required" });
    const planned = planAutomaticStationProviders({
      checkpoint: saved,
      eligible: ["claude/claude-haiku-4-5", "claude/claude-3-5-haiku", "opencode/default"],
      independenceClassFor,
    });
    expect(planned).toEqual([]);
    expect(withAutomaticStationProviders(saved, planned)).toBe(saved);
    expect(saved.tasks[1]!.provider).toBe("claude/claude-haiku-4-5");
  });

  test("required app-maker-checker slots keep their exact models", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const maker = "opencode/opencode/glm-5";
    const makerAlternate = "opencode/opencode/deepseek-v4-pro";
    const checker = "codex/gpt-5.5";
    const providerClasses = {
      opencode: "opencode-agent",
      codex: "openai-codex",
      claude: "anthropic-claude",
    };
    const assembly = appMakerCheckerPreset({
      packDigest: pack.digest,
      defaultMakerProvider: maker,
      documentationProvider: maker,
      providerPool: [maker, makerAlternate, checker, "claude/claude-opus-5"],
      resolvedProviderClasses: providerClasses,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const compiled = compileFactoryTemplate({
      template: withRequiredSlotBindings(APP_MAKER_CHECKER_TEMPLATE, maker, checker),
      pack: pack.pack,
      assembly,
      bindings: assembly.providerPool.map((provider) => ({
        provider,
        independenceClass: independenceClassFor(provider)!,
        healthy: true,
      })),
    });
    const makerStation = compiled.plan.stations.find(
      (station) => station.role === "implementation",
    )!;
    const compiledCheckpoint: AutomaticProviderSwitchCheckpoint = {
      revision: 4,
      assembly: { failover: { automaticWithinProviderPool: true } },
      plan: compiled.plan,
      tasks: compiled.plan.stations.map((station) => ({
        id: station.stationId,
        status: station.stationId === makerStation.stationId ? "failed" : "queued",
        provider: station.provider,
        generation: station.stationId === makerStation.stationId ? 1 : 0,
        independenceClass: station.independenceClass,
        providerPin: station.providerPin,
        ...(station.stationId === makerStation.stationId
          ? {
              lastRawText: JSON.stringify({
                ok: false,
                code: "waiting_for_provider",
                message: "Required OpenCode binding is unavailable",
              }),
            }
          : {}),
      })),
      commandIds: [],
      providerSwitchReceipts: [],
    };

    const crossClassOnly = planAutomaticStationProviders({
      checkpoint: compiledCheckpoint,
      eligible: ["claude/claude-opus-5", checker],
      independenceClassFor,
      factoryStatus: "waiting_for_provider",
    });
    expect(crossClassOnly).toEqual([]);
    expect(withAutomaticStationProviders(compiledCheckpoint, crossClassOnly)).toBe(
      compiledCheckpoint,
    );
    expect(compiledCheckpoint.providerSwitchReceipts).toEqual([]);

    const sameClass = planAutomaticStationProviders({
      checkpoint: compiledCheckpoint,
      eligible: [makerAlternate, "claude/claude-opus-5", checker],
      independenceClassFor,
      factoryStatus: "waiting_for_provider",
    });
    expect(sameClass).toEqual([]);
    const rebound = withAutomaticStationProviders(compiledCheckpoint, sameClass);
    expect(
      validateRuntimePlanTranslation(
        compiled.plan,
        compiled.plan,
        providerClasses,
        rebound.tasks.map(({ id, provider, independenceClass, providerPin }) => ({
          id,
          provider,
          independenceClass,
          providerPin,
        })),
      ),
    ).toBe(true);
  });

  test("a receipted user override keeps the exact selected model", () => {
    const overridden = checkpoint({ current: "claude/opus", pin: "preferred" });
    overridden.commandIds = ["cmd_manual_override"];
    overridden.providerSwitchReceipts = [
      {
        commandId: "cmd_manual_override",
        requestDigest: "a".repeat(64),
        resultingRevision: overridden.revision,
      },
    ];
    overridden.tasks[1] = {
      ...overridden.tasks[1]!,
      provider: "opencode/default",
      independenceClass: "opencode-agent",
      providerPin: "required",
      resolvedBinding: { independenceClass: "opencode-agent" },
    };

    expect(
      planAutomaticStationProviders({
        checkpoint: overridden,
        eligible: ["claude/claude-haiku-4-5", "opencode/opencode/glm-5"],
        independenceClassFor,
      }),
    ).toEqual([]);
  });

  test("already attempted hosts are not offered again", () => {
    const receipts = [
      {
        commandId: "factory_auto_switch|station_checking|2|claude/opus|claude/claude-haiku-4-5",
        requestDigest: "a".repeat(64),
        resultingRevision: 5,
      },
    ];
    expect(
      attemptedProvidersForStation(
        checkpoint({ current: "claude/claude-haiku-4-5", pin: "preferred", receipts }),
        "station_checking",
      ).sort(),
    ).toEqual(["claude/claude-haiku-4-5", "claude/opus"]);
    // The host prices opencode/default below Haiku, so the Factory may move there.
    recordHostModelPrice("opencode/default", "opencode", {
      metadata: { cost: { input: 0.5, output: 2 } },
    });
    expect(
      planAutomaticStationProviders({
        checkpoint: checkpoint({ current: "claude/claude-haiku-4-5", pin: "preferred", receipts }),
        eligible: ["claude/opus", "claude/claude-haiku-4-5", "opencode/default"],
        independenceClassFor,
      }),
    ).toEqual([
      expect.objectContaining({
        fromProvider: "claude/claude-haiku-4-5",
        toProvider: "opencode/default",
      }),
    ]);
    expect(exhaustedBindingsFromAutomaticSwitches({ providerSwitchReceipts: receipts })).toEqual([
      "claude/opus",
    ]);
  });

  test("waiting_for_provider still switches when the station receipt is empty", () => {
    const waiting = checkpoint({ current: "claude/opus", pin: "preferred" });
    waiting.tasks[1] = { ...waiting.tasks[1]!, lastRawText: undefined };
    expect(
      planAutomaticStationProviders({
        checkpoint: waiting,
        eligible: ["claude/opus", "opencode/default"],
        independenceClassFor,
        factoryStatus: "waiting_for_provider",
      }),
    ).toEqual([
      expect.objectContaining({
        fromProvider: "claude/opus",
        toProvider: "opencode/default",
      }),
    ]);
  });

  test("Codex-only sealed stall walks to a live Claude host on Retry planning", () => {
    const failed = checkpoint({ current: "codex/gpt-5.5", pin: "preferred" });
    failed.tasks[1] = {
      ...failed.tasks[1]!,
      provider: "codex/gpt-5.5",
      independenceClass: "openai-codex",
      lastRawText: undefined,
    };
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: [
          "codex/gpt-5.5",
          "codex/gpt-5.6-terra",
          "claude/claude-opus-5",
          "claude/claude-sonnet-5",
        ],
        independenceClassFor,
        factoryStatus: "waiting_for_provider",
      }),
    ).toEqual([
      expect.objectContaining({
        stationId: "station_checking",
        fromProvider: "codex/gpt-5.5",
        toProvider: "claude/claude-opus-5",
      }),
    ]);
  });

  test("quota-exhausted Codex eligible set still walks to Claude", () => {
    const failed = checkpoint({ current: "codex/gpt-5.5", pin: "preferred" });
    failed.tasks[1] = {
      ...failed.tasks[1]!,
      provider: "codex/gpt-5.5",
      independenceClass: "openai-codex",
      lastRawText: JSON.stringify({
        ok: false,
        code: "waiting_for_provider",
        message: "usage quota exceeded",
      }),
    };
    // eligibleFactoryBindings already dropped exhausted Codex; recovery plans
    // against the remaining live hosts so the run keeps moving.
    expect(
      planAutomaticStationProviders({
        checkpoint: failed,
        eligible: ["claude/claude-opus-5", "claude/claude-sonnet-5"],
        independenceClassFor,
        factoryStatus: "waiting_for_provider",
      }),
    ).toEqual([
      expect.objectContaining({
        fromProvider: "codex/gpt-5.5",
        toProvider: "claude/claude-opus-5",
      }),
    ]);
  });

  test("product failures and an empty remaining pool do not invent a provider switch", () => {
    expect(
      stationFailedFromProvider({ lastRawText: '{"verdict":"reject","blocking":["crash"]}' }),
    ).toBe(false);
    expect(
      planAutomaticStationProviders({
        checkpoint: checkpoint({ current: "claude/opus" }),
        eligible: ["claude/opus"],
        independenceClassFor,
      }),
    ).toEqual([]);
    expect(
      planAutomaticStationProviders({
        checkpoint: checkpoint({ current: "claude/opus", eligiblePool: false }),
        eligible: ["claude/opus", "opencode/default"],
        independenceClassFor,
      }),
    ).toEqual([]);
  });
});
