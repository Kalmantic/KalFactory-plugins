import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { handleFactorySettingsGet, handleFactorySettingsSet } from "../factory-handlers.server";
import { loadHostProviderCatalog } from "../templates/providers.server";
import { bindingIndependenceClass } from "./provider-binding-identity.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
  withBindingCapabilities,
} from "./provider-capabilities.server";
import { capabilityFor } from "./failover.server";
import { softwarePrPreset } from "../assemblies/presets.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { formTeam } from "../formation/form-team.shared";
import { authorizePlan } from "../policy/factory-policy.shared";

const goose = "factory-goose/zai_coding_plan/glm-5.3";
const gooseOpenFactory = "factory-goose/openfactory/dedicated/openfactory";
const minimax = "pi/minimax/MiniMax-M3";
const piZai = "pi/zai/glm-5.3";
const gooseModel = (backend: string, modelId: string) => ({
  id: `${backend}/${modelId}`,
  metadata: { factoryGoose: true, provider: "zai", backend, modelId },
});
const piModel = (provider: string, modelId: string) => ({
  id: `${provider}/${modelId}`,
  metadata: { factoryManagedGoalContext: true, provider, modelId },
});
function context() {
  return {
    openkals: {
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "factory-goose",
              enabled: true,
              status: "ready",
              models: [
                gooseModel("zai_coding_plan", "glm-5.3"),
                gooseModel("openrouter", "glm-5.3"),
                {
                  id: "openfactory/dedicated/openfactory",
                  metadata: {
                    factoryGoose: true,
                    provider: "openfactory",
                    backend: "openfactory",
                    modelId: "dedicated/openfactory",
                  },
                },
                {
                  id: "zai_coding_plan/no-proof",
                  metadata: { provider: "zai", modelId: "no-proof" },
                },
                {
                  id: "zai_coding_plan/forged",
                  metadata: {
                    factoryGoose: true,
                    provider: "anthropic",
                    backend: "zai_coding_plan",
                    modelId: "forged",
                  },
                },
                { ...gooseModel("zai_coding_plan", "hidden"), isSelectable: false },
              ],
            },
            {
              provider: "pi",
              enabled: true,
              status: "ready",
              models: [
                piModel("minimax", "MiniMax-M3"),
                piModel("zai", "glm-5.3"),
                piModel("toString", "forged"),
              ],
            },
          ],
        }),
      },
    },
  };
}

test("Goose catalog only admits a host-qualified backend and exact model", async () => {
  const catalog = await loadHostProviderCatalog(context().openkals, {
    supportedProviderIds: ["pi", "factory-goose"],
  });
  expect(catalog.bindings).toEqual([gooseOpenFactory, goose, minimax, piZai]);
  expect(catalog.bindingClasses).toEqual({
    [gooseOpenFactory]: "openfactory",
    [goose]: "zai-glm",
    [minimax]: "minimax",
    [piZai]: "zai-glm",
  });
  expect(catalog.excludedBindings).toHaveLength(4);
  const qualified = withBindingCapabilities(loadProviderCapabilities(), catalog.bindingClasses);
  expect(capabilityFor(goose, qualified)?.independenceClass).toBe("zai-glm");
  expect(capabilityFor(gooseOpenFactory, qualified)?.independenceClass).toBe("openfactory");
  expect(capabilityFor("factory-goose/zai_coding_plan/no-proof", qualified)).toBeNull();
  expect(bindingIndependenceClass(goose, { [goose]: "anthropic-claude" })).toBeNull();
  expect(bindingIndependenceClass(goose, { "factory-goose": "zai-glm" })).toBeNull();
  expect(bindingIndependenceClass(piZai, { [piZai]: "anthropic-claude" })).toBeNull();
  expect(bindingIndependenceClass(minimax, { [minimax]: "zai-glm" })).toBeNull();
  expect(
    bindingIndependenceClass("factory-goose/toString/x", { "factory-goose/toString/x": "zai-glm" }),
  ).toBeNull();
});

test("Factory settings expose and persist a Pi Maker and qualified Goose Checker", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "factory-settings-goose-"));
  const previous = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = home;
  try {
    const initial = await handleFactorySettingsGet({}, context() as never);
    expect(initial.liveProviders).toContainEqual({ provider: goose, independenceClass: "zai-glm" });
    const slots = [{ makerProvider: minimax, checkerProvider: goose }];
    const saved = await handleFactorySettingsSet(
      { maxParallelInstances: 1, slots },
      context() as never,
    );
    expect(saved.ok).toBe(true);
    expect((await handleFactorySettingsGet({}, context() as never)).settings?.slots).toEqual(slots);
  } finally {
    if (previous === undefined) delete process.env.OPENKALS_HOME;
    else process.env.OPENKALS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("Goose Z.ai is independent of Pi MiniMax but never Pi Z.ai", async () => {
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  for (const [maker, independent] of [
    [minimax, true],
    [piZai, false],
  ] as const) {
    const classes = {
      ...resolveProviderClasses(loadProviderCapabilities()),
      [goose]: "zai-glm",
      [maker]: independent ? "minimax" : "zai-glm",
    };
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: maker,
      documentationProvider: maker,
      providerPool: [maker, goose],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const result = formTeam({
      pack: loaded.pack,
      assembly,
      bindings: [maker, goose].map((provider) => ({
        provider,
        independenceClass: bindingIndependenceClass(provider, classes)!,
        healthy: true,
      })),
    });
    expect(result.plan.resolvedAssurance === "independent").toBe(independent);
    if (independent) {
      expect(authorizePlan(loaded.pack, assembly, result.plan)).toEqual({ ok: true });
      const forged = {
        ...assembly,
        resolvedProviderClasses: { ...classes, [goose]: "anthropic-claude" },
      };
      expect(authorizePlan(loaded.pack, forged, result.plan).ok).toBe(false);
    }
  }
});
