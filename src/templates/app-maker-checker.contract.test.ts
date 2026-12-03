import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { appMakerCheckerPreset, softwareApplicationPreset } from "../assemblies/presets.shared";
import { compileStationGraph } from "../engine/compile-graph.shared";
import type { HealthyBinding } from "../formation/form-team.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import {
  authorizeDelivery,
  authorizePackGateReachability,
  authorizePlan,
} from "../policy/factory-policy.shared";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  BLANK_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  MARKETING_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
} from "./catalog.shared";
import { compileFactoryTemplate } from "./compiler.server";
import { pinTemplate } from "./snapshot.server";
import { FactoryTemplateV1Schema } from "./template.shared";
import { resolvedPackIdForTemplate, validateFactoryTemplate } from "./validate.shared";

const bindings: HealthyBinding[] = [
  { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
  { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
];

describe("app-maker-checker.v1 template contract", () => {
  test("is an exact Maker to independent Checker workflow", () => {
    expect(() => FactoryTemplateV1Schema.parse(APP_MAKER_CHECKER_TEMPLATE)).not.toThrow();
    expect(APP_MAKER_CHECKER_TEMPLATE).toMatchObject({
      id: "app-maker-checker.v1",
      executionProfile: "app-maker-checker.v1",
      target: "new_workspace",
    });
    expect(APP_MAKER_CHECKER_TEMPLATE.stations).toHaveLength(2);

    const maker = APP_MAKER_CHECKER_TEMPLATE.stations.find(
      (station) =>
        station.binding.kind === "pack_role" && station.binding.role === "implementation",
    );
    const checker = APP_MAKER_CHECKER_TEMPLATE.stations.find(
      (station) => station.binding.kind === "pack_role" && station.binding.role === "checking",
    );
    expect(maker).toMatchObject({ role: "maker", authority: "write", checks: [] });
    expect(checker).toMatchObject({ role: "checker", authority: "verify" });
    expect(checker?.checks).toEqual([maker?.id]);
    expect(APP_MAKER_CHECKER_TEMPLATE.dependencies).toEqual([
      { from: maker?.id, to: checker?.id, condition: "success" },
    ]);

    const validation = validateFactoryTemplate(APP_MAKER_CHECKER_TEMPLATE);
    expect(validation).toMatchObject({
      valid: true,
      runnable: true,
      resolvedPackId: "app-maker-checker.v1",
    });
    expect(validation.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(resolvedPackIdForTemplate(APP_MAKER_CHECKER_TEMPLATE)).toBe("app-maker-checker.v1");
    expect(maker?.instructions).toContain("Build the app and tests/");
    expect(maker?.instructions).toContain("Do not re-plan");
    expect(checker?.instructions).toContain("Verdict only");
    expect(checker?.instructions).not.toMatch(/\{"ok":true\}/);
  });

  test("ships a narrow working-application pack with explicit evidence duties", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    expect(loaded.pack).toMatchObject({
      id: "app-maker-checker.v1",
      modes: ["greenfield_product"],
      completion: {
        primaryOutcome: "working_application",
        requiredReceipts: ["technical", "runnable", "dependency", "knowledge", "integrity"],
      },
    });
    expect(Object.keys(loaded.pack.roles)).toEqual([
      "implementation",
      "checking",
      "architecture",
      "architectureReview",
      "integration",
    ]);
    expect(loaded.pack.roles.implementation).toMatchObject({
      authority: "write",
      parallelizable: true,
    });
    expect(loaded.pack.roles.checking).toMatchObject({
      authority: "verify",
      reviewsOutputByExecutionStrategy: {
        serial: "implementation",
        parallel_modules: "integration",
      },
    });
    expect(loaded.pack.gates).toEqual([
      {
        output: "implementation",
        independentReview: true,
        executionStrategies: ["serial"],
      },
      {
        output: "architecture",
        independentReview: true,
        beforeParallelWriters: true,
        executionStrategies: ["parallel_modules"],
      },
      {
        output: "integration",
        independentReview: true,
        executionStrategies: ["parallel_modules"],
      },
    ]);

    const makerSkill = await readFile(
      path.join(loaded.root, "skills", `${loaded.pack.roles.implementation.skill}.md`),
      "utf8",
    );
    const checkerSkill = await readFile(
      path.join(loaded.root, "skills", `${loaded.pack.roles.checking.skill}.md`),
      "utf8",
    );
    expect(makerSkill).toMatch(/automated test/i);
    expect(makerSkill).toMatch(/README/);
    expect(makerSkill).toMatch(/docs\//);
    expect(makerSkill).toMatch(/openwiki/i);
    expect(checkerSkill).toMatch(/automated test/i);
    expect(checkerSkill).toMatch(/README/);
    expect(checkerSkill).toMatch(/docs\//);
    expect(checkerSkill).toMatch(/openwiki/i);
    expect(checkerSkill).toMatch(/wide/i);
    expect(checkerSkill).toMatch(/compact/i);
    expect(checkerSkill).toMatch(/browser/i);
    expect(checkerSkill).toMatch(/screenshot/i);

    const runnable = {
      startCommand: ["node", "server.mjs"],
      cwd: "/tmp/app-maker-checker-contract",
      crashed: false,
      ready: true,
      exitCode: 0,
      signal: null,
      httpStatus: 200,
      primaryPath: "/health",
    };
    expect(
      authorizeDelivery({
        pack: loaded.pack,
        receipts: {
          approach: false,
          intent: false,
          experience: false,
          technical: true,
          runnable: true,
          dependency: true,
          knowledge: false,
          integrity: true,
        },
        runnable,
        proposedLabel: "verified",
        productLook: "verified",
      }),
    ).toMatchObject({
      ok: false,
      code: "missing_receipt",
      message: expect.stringMatching(/knowledge/),
    });
    expect(
      authorizeDelivery({
        pack: loaded.pack,
        receipts: {
          approach: false,
          intent: false,
          experience: false,
          technical: true,
          runnable: true,
          dependency: true,
          knowledge: true,
          integrity: true,
        },
        runnable,
        proposedLabel: "verified",
        productLook: "failed",
      }),
    ).toMatchObject({ ok: false, code: "product_look_failed" });
  });

  test("compiles only the two authored stations and pins their dependency graph", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const base = softwareApplicationPreset({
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
    const assembly = {
      ...base,
      id: "app-maker-checker.v1" as const,
      pack: "app-maker-checker.v1" as const,
    };

    const compiled = compileFactoryTemplate({
      template: APP_MAKER_CHECKER_TEMPLATE,
      pack: loaded.pack,
      assembly,
      bindings,
    });
    expect(compiled.plan.stations).toHaveLength(2);
    expect(compiled.plan.resolvedAssurance).toBe("independent");
    expect(compiled.plan.templateOrigin).toEqual({
      templateId: APP_MAKER_CHECKER_TEMPLATE.id,
      revision: APP_MAKER_CHECKER_TEMPLATE.revision,
      digest: pinTemplate(APP_MAKER_CHECKER_TEMPLATE).digest,
    });

    const maker = compiled.plan.stations.find((station) => station.sourceRole === "implementation");
    const checker = compiled.plan.stations.find((station) => station.sourceRole === "checking");
    expect(maker).toMatchObject({ authority: "write", reviewsOutput: null });
    expect(checker).toMatchObject({ authority: "verify", reviewsOutput: maker?.role });
    expect(maker?.independenceClass).not.toBe(checker?.independenceClass);
    expect(compileStationGraph(compiled.plan.stations)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: maker?.stationId, dependsOn: [] }),
        expect.objectContaining({ id: checker?.stationId, dependsOn: [maker?.stationId] }),
      ]),
    );
    expect(authorizePlan(loaded.pack, assembly, compiled.plan)).toEqual({ ok: true });
    expect(authorizePackGateReachability(loaded.pack, compiled.plan)).toEqual({ ok: true });
  });

  test("materializes reviewed parallel execution without changing the selected template digest", async () => {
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
    expect(assembly.limits.maxConcurrentWriters).toBe(3);
    expect(compiled.plan.templateOrigin?.digest).toBe(
      pinTemplate(APP_MAKER_CHECKER_TEMPLATE).digest,
    );
    expect(compiled.plan.stations.map((station) => station.sourceRole)).toEqual([
      "architecture",
      "architectureReview",
      "implementation",
      "integration",
      "checking",
    ]);
    expect(
      compiled.plan.stations.find((station) => station.sourceRole === "implementation"),
    ).toMatchObject({
      parallelizable: true,
      dependsOn: ["station_architecture_check"],
    });
    expect(
      compiled.plan.stations.find((station) => station.sourceRole === "checking"),
    ).toMatchObject({
      reviewsOutput: "integration",
      dependsOn: ["station_integration"],
    });
    expect(authorizePlan(loaded.pack, assembly, compiled.plan)).toEqual({ ok: true });
    expect(authorizePackGateReachability(loaded.pack, compiled.plan)).toEqual({ ok: true });

    const withoutArchitectureReview = {
      ...compiled.plan,
      stations: compiled.plan.stations.filter(
        (station) => station.sourceRole !== "architectureReview",
      ),
    };
    expect(authorizePlan(loaded.pack, assembly, withoutArchitectureReview)).toMatchObject({
      ok: false,
      code: "skipped_pack_role",
    });

    const writersBeforeReview = {
      ...compiled.plan,
      stations: compiled.plan.stations.map((station) =>
        station.sourceRole === "implementation" ? { ...station, dependsOn: [] } : station,
      ),
    };
    expect(authorizePackGateReachability(loaded.pack, writersBeforeReview)).toMatchObject({
      ok: false,
      code: "pack_gate_bypassed",
    });
  });

  test("does not make general.v1 runnable or weaken the existing software packs", () => {
    for (const template of [MARKETING_TEMPLATE, BLANK_TEMPLATE]) {
      expect(validateFactoryTemplate(template)).toMatchObject({
        valid: true,
        runnable: false,
        resolvedPackId: null,
      });
      expect(validateFactoryTemplate(template).issues.map((issue) => issue.code)).toContain(
        "execution_profile_preview",
      );
    }

    expect(SOFTWARE_APPLICATION_TEMPLATE.stations).toHaveLength(12);
    expect(
      SOFTWARE_APPLICATION_TEMPLATE.stations.find((station) => station.id === "discovery")
        ?.instructions,
    ).toContain("docs/requirements.md");
    expect(
      SOFTWARE_APPLICATION_TEMPLATE.stations.find((station) => station.id === "checking")
        ?.instructions,
    ).toContain("Verdict only");
    expect(MAINTENANCE_TEMPLATE.stations).toHaveLength(6);
    expect(PULL_REQUEST_TEMPLATE.stations).toHaveLength(6);
    for (const template of [
      SOFTWARE_APPLICATION_TEMPLATE,
      MAINTENANCE_TEMPLATE,
      PULL_REQUEST_TEMPLATE,
    ]) {
      expect(validateFactoryTemplate(template).runnable).toBe(true);
    }
  });
});
