import { expect, test } from "vitest";
import { loadHostProviderCatalog, mergeHostProviderCatalogs } from "../templates/providers.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
  withBindingCapabilities,
} from "./provider-capabilities.server";
import { bindingIndependenceClass } from "./provider-binding-identity.shared";
import { capabilityFor } from "./failover.server";
import { softwarePrPreset } from "../assemblies/presets.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { formTeam } from "../formation/form-team.shared";
import { authorizePlan } from "../policy/factory-policy.shared";
import { FactoryAssemblySchema, FactoryPlanSchema } from "../contracts.shared";
import { validateRuntimePlanTranslation } from "./live-factory-rebind.shared";

const anthropic = "pi/anthropic/claude-sonnet-5";
const openai = "pi/openai/gpt-5.5";
const minimax = "pi/minimax/MiniMax-M3";
const openRouterClaude = "pi/openrouter/anthropic/claude-sonnet-5";
const kimi = "pi/openrouter/moonshotai/kimi-k2.7-code";
const openFactory = "pi/dedicated/openfactory";

async function catalog() {
  return loadHostProviderCatalog(
    {
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "pi",
              enabled: true,
              status: "ready",
              models: [
                {
                  id: "anthropic/claude-sonnet-5",
                  metadata: {
                    provider: "anthropic",
                    modelId: "claude-sonnet-5",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "openai/gpt-5.5",
                  metadata: {
                    provider: "openai",
                    modelId: "gpt-5.5",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "minimax/MiniMax-M3",
                  metadata: {
                    provider: "minimax",
                    modelId: "MiniMax-M3",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "openrouter/anthropic/claude-sonnet-5",
                  metadata: {
                    provider: "openrouter",
                    modelId: "anthropic/claude-sonnet-5",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "openrouter/moonshotai/kimi-k2.7-code",
                  metadata: {
                    provider: "openrouter",
                    modelId: "moonshotai/kimi-k2.7-code",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "openrouter/unknown-vendor/some-model",
                  metadata: {
                    provider: "openrouter",
                    modelId: "unknown-vendor/some-model",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "dedicated/openfactory",
                  metadata: {
                    provider: "dedicated",
                    modelId: "openfactory",
                    factoryManagedGoalContext: true,
                  },
                },
                {
                  id: "anthropic/old-host",
                  metadata: { provider: "anthropic", modelId: "old-host" },
                },
                {
                  id: "anthropic/forged",
                  metadata: {
                    provider: "openai",
                    modelId: "forged",
                    factoryManagedGoalContext: true,
                  },
                },
              ],
            },
          ],
        }),
      },
    },
    { supportedProviderIds: ["pi"] },
  );
}

test("Pi admission uses exact host vendor identity and bundled isolated-goal capability, never wrapper identity or labels", async () => {
  const result = await catalog();
  expect(result.bindings).toEqual([
    anthropic,
    openFactory,
    minimax,
    openai,
    openRouterClaude,
    kimi,
  ]);
  expect(result.bindingClasses).toEqual({
    [anthropic]: "anthropic-claude",
    [openFactory]: "openfactory",
    [minimax]: "minimax",
    [openai]: "openai-codex",
    [openRouterClaude]: "anthropic-claude",
    [kimi]: "moonshot",
  });
  expect(result.excludedBindings).toHaveLength(3);
  const qualified = withBindingCapabilities(loadProviderCapabilities(), result.bindingClasses);
  expect(capabilityFor(anthropic, qualified)?.independenceClass).toBe("anthropic-claude");
  expect(capabilityFor(minimax, qualified)?.independenceClass).toBe("minimax");
  expect(capabilityFor(openRouterClaude, qualified)?.independenceClass).toBe("anthropic-claude");
  expect(capabilityFor(kimi, qualified)?.independenceClass).toBe("moonshot");
  expect(capabilityFor(openFactory, qualified)?.independenceClass).toBe("openfactory");
  expect(bindingIndependenceClass(anthropic, { pi: "pi-agent" })).toBeNull();
  const scopedRejected = {
    ...result,
    bindings: [],
    bindingClasses: {},
    excludedBindings: [anthropic],
  };
  expect(mergeHostProviderCatalogs(scopedRejected, result).bindings).toEqual([
    openFactory,
    minimax,
    openai,
    openRouterClaude,
    kimi,
  ]);
});

test("direct Pi MiniMax models share an independence class", async () => {
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const maker = minimax;
  const checker = "pi/minimax/MiniMax-M2.7";
  const classes = {
    ...resolveProviderClasses(loadProviderCapabilities()),
    [maker]: "minimax",
    [checker]: "minimax",
  };
  const assembly = softwarePrPreset({
    packDigest: loaded.digest,
    defaultMakerProvider: maker,
    documentationProvider: maker,
    providerPool: [maker, checker],
    resolvedProviderClasses: classes,
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const result = formTeam({
    pack: loaded.pack,
    assembly,
    bindings: [maker, checker].map((provider) => ({
      provider,
      independenceClass: bindingIndependenceClass(provider, classes)!,
      healthy: true,
    })),
  });
  expect(result.plan.resolvedAssurance).not.toBe("independent");
});

test("Pi GLM global and China endpoints remain one review independence class", async () => {
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const maker = "pi/zai/glm-5.3";
  const checker = "pi/zai-coding-cn/glm-5.3";
  const classes = {
    ...resolveProviderClasses(loadProviderCapabilities()),
    [maker]: "zai-glm",
    [checker]: "zai-glm",
  };
  const assembly = softwarePrPreset({
    packDigest: loaded.digest,
    defaultMakerProvider: maker,
    documentationProvider: maker,
    providerPool: [maker, checker],
    resolvedProviderClasses: classes,
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const result = formTeam({
    pack: loaded.pack,
    assembly,
    bindings: [maker, checker].map((provider) => ({
      provider,
      independenceClass: bindingIndependenceClass(provider, classes)!,
      healthy: true,
    })),
  });
  expect(result.plan.resolvedAssurance).not.toBe("independent");
});

test("Pi GLM can form an independent team with a different direct model family", async () => {
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const maker = "pi/zai/glm-5.3";
  const checker = "pi/anthropic/claude-sonnet-5";
  const classes = {
    ...resolveProviderClasses(loadProviderCapabilities()),
    [maker]: "zai-glm",
    [checker]: "anthropic-claude",
  };
  const assembly = softwarePrPreset({
    packDigest: loaded.digest,
    defaultMakerProvider: maker,
    documentationProvider: maker,
    providerPool: [maker, checker],
    resolvedProviderClasses: classes,
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const result = formTeam({
    pack: loaded.pack,
    assembly,
    bindings: [maker, checker].map((provider) => ({
      provider,
      independenceClass: bindingIndependenceClass(provider, classes)!,
      healthy: true,
    })),
  });
  expect(result.plan.resolvedAssurance).toBe("independent");
  expect(authorizePlan(loaded.pack, assembly, result.plan)).toEqual({ ok: true });
});

test("Pi bindings form independent teams by vendor and retain exact classes through persisted recovery", async () => {
  const live = await catalog();
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const classes = { ...resolveProviderClasses(loadProviderCapabilities()), ...live.bindingClasses };
  const assembly = softwarePrPreset({
    packDigest: loaded.digest,
    defaultMakerProvider: anthropic,
    documentationProvider: anthropic,
    providerPool: live.bindings,
    resolvedProviderClasses: classes,
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const result = formTeam({
    pack: loaded.pack,
    assembly,
    bindings: live.bindings.map((provider) => ({
      provider,
      independenceClass: bindingIndependenceClass(provider, classes)!,
      healthy: true,
    })),
  });
  expect(result.plan.resolvedAssurance).toBe("independent");
  expect(
    result.plan.stations.find((station) => station.role === "implementation")?.independenceClass,
  ).toBe("anthropic-claude");
  // The Checker is the first other vendor in the host's model order: openai/gpt-5.5
  // comes before MiniMax-M3 in the Pi catalog.
  expect(
    result.plan.stations.find((station) => station.role === "checking")?.independenceClass,
  ).toBe("openai-codex");
  expect(authorizePlan(loaded.pack, assembly, result.plan)).toEqual({ ok: true });
  const restoredAssembly = FactoryAssemblySchema.parse(JSON.parse(JSON.stringify(assembly)));
  const restoredPlan = FactoryPlanSchema.parse(JSON.parse(JSON.stringify(result.plan)));
  const tasks = restoredPlan.stations.map((station) => ({
    id: station.stationId,
    provider: station.provider,
    independenceClass: station.independenceClass,
    resolvedBinding: { provider: station.provider, independenceClass: station.independenceClass },
  }));
  expect(
    validateRuntimePlanTranslation(
      result.plan,
      restoredPlan,
      restoredAssembly.resolvedProviderClasses,
      tasks,
    ),
  ).toBe(true);
  const checker = restoredPlan.stations.find((station) => station.role === "checking")!;
  const sameVendor = {
    ...restoredPlan,
    stations: restoredPlan.stations.map((station) =>
      station === checker
        ? { ...station, provider: "claude/opus", independenceClass: "anthropic-claude" }
        : station,
    ),
  };
  expect(authorizePlan(loaded.pack, restoredAssembly, sameVendor)).toMatchObject({
    ok: false,
    code: "invalid_independence",
  });
  expect(
    validateRuntimePlanTranslation(
      result.plan,
      sameVendor,
      restoredAssembly.resolvedProviderClasses,
    ),
  ).toBe(false);
  expect(validateRuntimePlanTranslation(result.plan, restoredPlan, { pi: "pi-agent" }, tasks)).toBe(
    false,
  );
  const forged = {
    ...restoredPlan,
    stations: restoredPlan.stations.map((station) =>
      station === checker
        ? { ...station, provider: "pi/openrouter/claude", independenceClass: "different-wrapper" }
        : station,
    ),
  };
  expect(authorizePlan(loaded.pack, restoredAssembly, forged)).toMatchObject({
    ok: false,
    code: "invalid_independence",
  });
});
