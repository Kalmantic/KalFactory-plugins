import { describe, expect, test } from "vitest";
import { appMakerCheckerPreset, softwarePrPreset } from "../assemblies/presets.shared";
import { FactoryPlanSchema } from "../contracts.shared";
import { compileStationGraph } from "../engine/compile-graph.shared";
import type { HealthyBinding } from "../formation/form-team.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { authorizePackGateReachability, authorizePlan } from "../policy/factory-policy.shared";
import { APP_MAKER_CHECKER_TEMPLATE, MAINTENANCE_TEMPLATE } from "./catalog.shared";
import {
  compileFactoryTemplate,
  FactoryTemplateCompileError,
  withRequiredSlotBindings,
} from "./compiler.server";
import type { FactoryTemplateV1 } from "./template.shared";

const bindings: HealthyBinding[] = [
  { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
  { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
];

describe("compileFactoryTemplate", () => {
  test("forms a custom auto workflow from Pi MiniMax and Goose GLM bindings", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const maker = "pi/minimax/MiniMax-M3";
    const checker = "factory-goose/zai_coding_plan/glm-5.3";
    const template: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "custom-auto-pi-goose.v1",
      name: "Custom Pi and Goose workflow",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      defaultModelChoice: { mode: "auto" },
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) => ({
        ...station,
        modelChoice: { mode: "auto" },
      })),
    };
    const classes = {
      [maker]: "minimax",
      [checker]: "zai-glm",
    };
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: maker,
      documentationProvider: maker,
      providerPool: [maker, checker],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });

    const compiled = compileFactoryTemplate({
      template,
      pack: loaded.pack,
      assembly,
      bindings: [
        { provider: maker, independenceClass: "minimax", healthy: true },
        { provider: checker, independenceClass: "zai-glm", healthy: true },
      ],
    });

    expect(
      compiled.plan.stations.map((station) => [
        station.role,
        station.provider,
        station.providerPin,
      ]),
    ).toEqual([
      ["implementation", maker, "preferred"],
      ["checking", checker, "preferred"],
    ]);
    expect(compiled.plan.resolvedAssurance).toBe("independent");
    expect(authorizePlan(loaded.pack, assembly, compiled.plan)).toEqual({ ok: true });
  });

  test("a Checker's preferred model yields to independent review; a required one does not", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const glm = "factory-goose/zai_coding_plan/glm-5.3-flash";
    const minimax = "pi/minimax/MiniMax-M2.7";
    const classes = { [glm]: "zai-glm", [minimax]: "minimax" };
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: glm,
      documentationProvider: glm,
      providerPool: [glm, minimax],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const healthy: HealthyBinding[] = [
      { provider: glm, independenceClass: "zai-glm", healthy: true },
      { provider: minimax, independenceClass: "minimax", healthy: true },
    ];
    const everyStation = (mode: "prefer" | "require"): FactoryTemplateV1 => ({
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: `custom-one-model-${mode}.v1`,
      name: "One model for every station",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      defaultModelChoice: { mode, binding: glm },
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) => ({
        ...station,
        modelChoice: { mode, binding: glm },
      })),
    });

    const preferred = compileFactoryTemplate({
      template: everyStation("prefer"),
      pack: loaded.pack,
      assembly,
      bindings: healthy,
    });
    expect(preferred.plan.stations.map((station) => [station.role, station.provider])).toEqual([
      ["implementation", glm],
      ["checking", minimax],
    ]);
    expect(preferred.plan.resolvedAssurance).toBe("independent");

    const required = compileFactoryTemplate({
      template: everyStation("require"),
      pack: loaded.pack,
      assembly,
      bindings: healthy,
    });
    expect(required.plan.stations.map((station) => station.provider)).toEqual([glm, glm]);
    expect(required.plan.resolvedAssurance).toBe("single_path");
  });

  test("uses the assigned Maker when fallback compilation cannot resolve a healthy team", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const firstFailover = "opencode/opencode/deepseek-v4-flash";
    const assignedMaker = "opencode/opencode/glm-5";
    const providerPool = [firstFailover, assignedMaker];
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: assignedMaker,
      documentationProvider: assignedMaker,
      providerPool,
      resolvedProviderClasses: { opencode: "opencode-agent" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });

    const compiled = compileFactoryTemplate({
      template: APP_MAKER_CHECKER_TEMPLATE,
      pack: loaded.pack,
      assembly,
      bindings: [],
    });

    expect(compiled.plan.resolvedAssurance).toBe("waiting_for_provider");
    expect(
      compiled.plan.stations.find((station) => station.sourceRole === "implementation")?.provider,
    ).toBe(assignedMaker);
    expect(assembly.providerPool).toEqual(providerPool);
  });

  test("preserves the full canonical plan while waiting for a provider", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
      resolvedProviderClasses: { codex: "openai-codex" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });

    const compiled = compileFactoryTemplate({
      template: MAINTENANCE_TEMPLATE,
      pack: loaded.pack,
      assembly,
      bindings: [],
    });

    expect(compiled.plan.resolvedAssurance).toBe("waiting_for_provider");
    expect(compiled.plan.stations).toHaveLength(MAINTENANCE_TEMPLATE.stations.length);
    expect(compiled.plan.stations.map((station) => station.sourceRole)).toEqual([
      "discovery",
      "design",
      "approach",
      "approachReview",
      "implementation",
      "checking",
    ]);
    expect(compiled.plan.stations[1]).toMatchObject({
      role: "design",
      sourceRole: "design",
      skillId: "experience-design",
      authority: "read",
      dependsOn: ["station_inspect"],
    });
    expect(compiled.plan.stations[2]).toMatchObject({
      sourceRole: "approach",
      dependsOn: ["station_design"],
    });
  });

  test("refuses to compile a saved PR-family clone without its Design owner", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: {
        codex: "openai-codex",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const legacy: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "legacy-maintenance.v1",
      origin: { kind: "user", basedOn: MAINTENANCE_TEMPLATE.id },
      stations: MAINTENANCE_TEMPLATE.stations.filter((station) => station.id !== "design"),
      dependencies: MAINTENANCE_TEMPLATE.dependencies
        .filter((edge) => edge.from !== "design" && edge.to !== "design")
        .concat({ from: "inspect", to: "plan", condition: "success" }),
      layout: Object.fromEntries(
        Object.entries(MAINTENANCE_TEMPLATE.layout).filter(([stationId]) => stationId !== "design"),
      ),
    };

    try {
      compileFactoryTemplate({ template: legacy, pack: loaded.pack, assembly, bindings });
      throw new Error("expected missing Design owner to fail compilation");
    } catch (error) {
      expect(error).toBeInstanceOf(FactoryTemplateCompileError);
      expect(error).toMatchObject({
        code: "missing_design_owner",
        message: expect.stringContaining("Design"),
      });
    }
  });

  test("pins a customized Maintenance graph with duplicate Makers and model choices", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: {
        codex: "openai-codex",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const secondMaker = {
      ...MAINTENANCE_TEMPLATE.stations.find((station) => station.id === "fix")!,
      id: "fix_two",
      name: "Second fix",
      instructions: "Implement the second independent maintenance slice.",
    };
    const template: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "team-maintenance.v1",
      revision: 3,
      origin: { kind: "user", basedOn: "maintenance.v1" },
      stations: [
        ...MAINTENANCE_TEMPLATE.stations.map((station) =>
          station.id === "fix"
            ? {
                ...station,
                modelChoice: { mode: "prefer" as const, binding: "codex/gpt-5.4" },
              }
            : station.id === "product_check"
              ? {
                  ...station,
                  modelChoice: { mode: "require" as const, binding: "claude/opus" },
                }
              : station,
        ),
        secondMaker,
      ],
      dependencies: [
        ...MAINTENANCE_TEMPLATE.dependencies.filter(
          (edge) => !(edge.from === "fix" && edge.to === "product_check"),
        ),
        { from: "plan_check", to: "fix_two", condition: "success" },
        { from: "fix", to: "product_check", condition: "success" },
        { from: "fix_two", to: "product_check", condition: "success" },
      ],
      layout: {
        ...MAINTENANCE_TEMPLATE.layout,
        fix_two: { column: 3, order: 1 },
      },
    };

    const compiled = compileFactoryTemplate({
      template,
      pack: loaded.pack,
      assembly,
      bindings,
    });
    expect(compiled.plan.templateOrigin).toMatchObject({
      templateId: template.id,
      revision: 3,
    });
    expect(() => FactoryPlanSchema.parse(compiled.plan)).not.toThrow();
    const fixes = compiled.plan.stations.filter(
      (station) => station.sourceRole === "implementation",
    );
    expect(fixes).toHaveLength(2);
    expect(new Set(fixes.map((station) => station.role)).size).toBe(2);
    expect(fixes[0].provider).toBe("codex/gpt-5.4");
    expect(fixes[1].instructions).toContain("second independent maintenance slice");
    const checker = compiled.plan.stations.find((station) => station.sourceRole === "checking")!;
    expect(checker.provider).toBe("claude/opus");
    expect(checker.providerPin).toBe("required");
    expect(
      compileStationGraph(compiled.plan.stations).find((task) => task.id === checker.stationId),
    ).toMatchObject({ dependsOn: ["station_fix", "station_fix_two"] });
    expect(authorizePlan(loaded.pack, assembly, compiled.plan)).toEqual({ ok: true });
    expect(authorizePackGateReachability(loaded.pack, compiled.plan)).toEqual({ ok: true });
  });

  test("binds every Simple app Checker to the terminal Maker runtime role", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: {
        codex: "openai-codex",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const [maker, checker] = APP_MAKER_CHECKER_TEMPLATE.stations;
    const secondMaker = {
      ...maker!,
      id: "maker_two",
      name: "Maker two",
      modelChoice: { mode: "require" as const, binding: "codex/gpt-5.4" as const },
    };
    const secondChecker = {
      ...checker!,
      id: "checker_two",
      name: "Checker two",
      checks: [maker!.id],
      modelChoice: { mode: "require" as const, binding: "claude/opus" as const },
    };
    const template: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "crossed-review.v1",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      stations: [
        {
          ...maker!,
          modelChoice: { mode: "require", binding: "claude/opus" },
        },
        secondMaker,
        {
          ...checker!,
          checks: [maker!.id],
          modelChoice: { mode: "require", binding: "claude/opus" },
        },
        secondChecker,
      ],
      dependencies: [
        { from: maker!.id, to: secondMaker.id, condition: "success" },
        { from: secondMaker.id, to: checker!.id, condition: "success" },
        { from: checker!.id, to: secondChecker.id, condition: "success" },
      ],
      layout: {
        [maker!.id]: { column: 0, order: 0 },
        [secondMaker.id]: { column: 0, order: 1 },
        [checker!.id]: { column: 1, order: 0 },
        [secondChecker.id]: { column: 1, order: 1 },
      },
    };

    const compiled = compileFactoryTemplate({ template, pack: loaded.pack, assembly, bindings });
    const actualAuthor = compiled.plan.stations.find(
      (station) => station.role === "implementation__maker_two",
    );
    const actualReviewers = compiled.plan.stations.filter(
      (station) => station.sourceRole === "checking",
    );

    expect(actualReviewers).toHaveLength(2);
    expect(actualReviewers.map((reviewer) => reviewer.reviewsOutput)).toEqual([
      actualAuthor?.role,
      actualAuthor?.role,
    ]);
    expect(actualAuthor?.independenceClass).toBe("openai-codex");
    expect(actualReviewers.map((reviewer) => reviewer.independenceClass)).toEqual([
      "anthropic-claude",
      "anthropic-claude",
    ]);
    expect(authorizePlan(loaded.pack, assembly, compiled.plan)).toEqual({ ok: true });
    expect(authorizePackGateReachability(loaded.pack, compiled.plan)).toEqual({ ok: true });
  });

  test("stamps a reviewed execution strategy into the compiled plan", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: {
        codex: "openai-codex",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });

    const compiled = compileFactoryTemplate({
      template: APP_MAKER_CHECKER_TEMPLATE,
      pack: loaded.pack,
      assembly,
      bindings,
      executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 3 },
    });

    expect(compiled.plan.executionStrategy).toEqual({
      kind: "parallel_modules",
      requestedWriterConcurrency: 3,
    });
    expect(() => FactoryPlanSchema.parse(compiled.plan)).not.toThrow();
  });

  test("rejects parallel strategy metadata on a non-app execution profile", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: {
        codex: "openai-codex",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });

    expect(() =>
      compileFactoryTemplate({
        template: MAINTENANCE_TEMPLATE,
        pack: loaded.pack,
        assembly,
        bindings,
        executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 2 },
      }),
    ).toThrow(/Simple app execution profile/);
  });

  test("slot assignments require the chosen Maker and Checker instead of walking the pool", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const maker = "opencode/opencode/big-pickle";
    const checker = "claude/claude-opus-5";
    const template = withRequiredSlotBindings(APP_MAKER_CHECKER_TEMPLATE, maker, checker);
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: maker,
      documentationProvider: maker,
      providerPool: [maker, checker, "claude/claude-fable-5"],
      resolvedProviderClasses: {
        opencode: "opencode-agent",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const compiled = compileFactoryTemplate({
      template,
      pack: loaded.pack,
      assembly,
      bindings: [
        { provider: maker, independenceClass: "opencode-agent", healthy: true },
        { provider: checker, independenceClass: "anthropic-claude", healthy: true },
        {
          provider: "claude/claude-fable-5",
          independenceClass: "anthropic-claude",
          healthy: true,
        },
      ],
    });
    expect(
      compiled.plan.stations.map((station) => [
        station.role,
        station.provider,
        station.providerPin,
      ]),
    ).toEqual([
      ["implementation", maker, "required"],
      ["checking", checker, "required"],
    ]);
  });
});

describe("machine slots and a run's own model choice", () => {
  test.each([
    { mode: "prefer" as const, pin: "preferred" },
    { mode: "require" as const, pin: "required" },
  ])(
    "an inherited $mode choice keeps its binding and mode through compilation",
    async ({ mode, pin }) => {
      const maker = "codex/gpt-5.4-mini";
      const checker = "claude/claude-haiku-4-5";
      const template: FactoryTemplateV1 = {
        ...APP_MAKER_CHECKER_TEMPLATE,
        defaultModelChoice: { mode, binding: maker },
        stations: APP_MAKER_CHECKER_TEMPLATE.stations.map(({ modelChoice: _choice, ...station }) =>
          station.role === "checker"
            ? { ...station, modelChoice: { mode: "require", binding: checker } }
            : station,
        ),
      };
      const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
      const assembly = appMakerCheckerPreset({
        packDigest: loaded.digest,
        defaultMakerProvider: checker,
        documentationProvider: checker,
        providerPool: [maker, checker],
        resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      });
      const compiled = compileFactoryTemplate({
        template: withRequiredSlotBindings(template, checker, checker),
        pack: loaded.pack,
        assembly,
        bindings: [
          { provider: maker, independenceClass: "openai-codex", healthy: true },
          { provider: checker, independenceClass: "anthropic-claude", healthy: true },
        ],
      });
      expect(
        compiled.plan.stations.map((station) => [station.provider, station.providerPin]),
      ).toEqual([
        [maker, pin],
        [checker, "required"],
      ]);
    },
  );

  test("a reviewed preferred Maker stays eligible for recovery after machine slots are applied", async () => {
    const template: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      defaultModelChoice: { mode: "prefer", binding: "codex/gpt-5.4-mini" },
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) => ({
        ...station,
        modelChoice:
          station.role === "maker"
            ? { mode: "prefer", binding: "codex/gpt-5.4-mini" }
            : { mode: "require", binding: "codex/gpt-6-luna" },
      })),
    };
    const slotted = withRequiredSlotBindings(
      template,
      "claude/claude-haiku-4-5",
      "codex/gpt-6-luna",
    );
    expect(slotted.defaultModelChoice).toEqual(template.defaultModelChoice);
    expect(slotted.stations.find((station) => station.role === "maker")?.modelChoice).toEqual({
      mode: "prefer",
      binding: "codex/gpt-5.4-mini",
    });
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const classes = { codex: "openai-codex", claude: "anthropic-claude" };
    const pool = ["codex/gpt-5.4-mini", "claude/claude-haiku-4-5", "codex/gpt-6-luna"] as const;
    const assembly = appMakerCheckerPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: pool[0],
      documentationProvider: pool[0],
      providerPool: [...pool],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const compiled = compileFactoryTemplate({
      template: slotted,
      pack: loaded.pack,
      assembly,
      bindings: pool.map((provider) => ({
        provider,
        independenceClass: provider.startsWith("codex/") ? classes.codex : classes.claude,
        healthy: true,
      })),
    });
    expect(
      compiled.plan.stations.map((station) => [
        station.role,
        station.provider,
        station.providerPin,
      ]),
    ).toEqual([
      ["implementation", "codex/gpt-5.4-mini", "preferred"],
      ["checking", "codex/gpt-6-luna", "required"],
    ]);
  });

  test("a station the user required keeps its model; slots fill the others", () => {
    const template = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) =>
        station.role === "maker"
          ? {
              ...station,
              modelChoice: { mode: "require" as const, binding: "pi/minimax/MiniMax-M3.1-Flash" },
            }
          : station,
      ),
    };
    const slotted = withRequiredSlotBindings(template, "claude/claude-opus-5", "codex/gpt-6-luna");
    expect(slotted.stations.find((station) => station.role === "maker")?.modelChoice).toEqual({
      mode: "require",
      binding: "pi/minimax/MiniMax-M3.1-Flash",
    });
    expect(slotted.stations.find((station) => station.role === "checker")?.modelChoice).toEqual({
      mode: "require",
      binding: "codex/gpt-6-luna",
    });
  });
});
