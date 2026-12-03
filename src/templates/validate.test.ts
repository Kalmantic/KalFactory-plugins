import { describe, expect, test } from "vitest";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  BLANK_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  MARKETING_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  REQUIREMENT_PR_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
} from "./catalog.shared";
import type { FactoryTemplateV1 } from "./template.shared";
import { FactoryTemplateV1Schema } from "./template.shared";
import { validateFactoryTemplate } from "./validate.shared";

describe("validateFactoryTemplate", () => {
  test("keeps one Design owner between discovery and approach in every PR-family builtin", () => {
    for (const template of [PULL_REQUEST_TEMPLATE, REQUIREMENT_PR_TEMPLATE, MAINTENANCE_TEMPLATE]) {
      const roles = template.stations.map((station) =>
        station.binding.kind === "pack_role" ? station.binding.role : "general",
      );
      expect(template.revision).toBe(3);
      expect(roles.filter((role) => role === "design")).toHaveLength(1);
      expect(roles).toEqual([
        "discovery",
        "design",
        "approach",
        "approachReview",
        "implementation",
        "checking",
      ]);
      const design = template.stations.find(
        (station) => station.binding.kind === "pack_role" && station.binding.role === "design",
      );
      expect(design).toMatchObject({ role: "maker", authority: "read" });
    }
  });

  test("fails PR-family clones without an explicit Design owner", () => {
    const clone: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "legacy-maintenance-clone.v1",
      origin: { kind: "user", basedOn: MAINTENANCE_TEMPLATE.id },
      stations: MAINTENANCE_TEMPLATE.stations.filter(
        (station) => station.binding.kind !== "pack_role" || station.binding.role !== "design",
      ),
      dependencies: MAINTENANCE_TEMPLATE.dependencies
        .filter((edge) => edge.from !== "design" && edge.to !== "design")
        .concat({ from: "inspect", to: "plan", condition: "success" }),
      layout: Object.fromEntries(
        Object.entries(MAINTENANCE_TEMPLATE.layout).filter(([stationId]) => stationId !== "design"),
      ),
    };

    expect(validateFactoryTemplate(clone)).toMatchObject({
      valid: false,
      runnable: false,
      issues: [
        expect.objectContaining({
          code: "missing_design_owner",
          message: expect.stringContaining("Design"),
        }),
      ],
    });
  });

  test("fails a PR-family clone whose Design owner does not gate Approach", () => {
    const clone: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "misordered-maintenance-clone.v1",
      origin: { kind: "user", basedOn: MAINTENANCE_TEMPLATE.id },
      dependencies: [
        { from: "inspect", to: "plan", condition: "success" },
        { from: "plan", to: "design", condition: "success" },
        { from: "design", to: "plan_check", condition: "success" },
        { from: "plan_check", to: "fix", condition: "success" },
        { from: "fix", to: "product_check", condition: "success" },
      ],
    };

    expect(validateFactoryTemplate(clone).issues).toContainEqual(
      expect.objectContaining({
        code: "misordered_design_owner",
        message: expect.stringContaining("before every Approach"),
      }),
    );
  });

  test("fails a PR-family clone whose Implementation can start before reviewed Approach", () => {
    const clone: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "unreviewed-implementation-maintenance-clone.v1",
      origin: { kind: "user", basedOn: MAINTENANCE_TEMPLATE.id },
      dependencies: [
        { from: "inspect", to: "design", condition: "success" },
        { from: "design", to: "plan", condition: "success" },
        { from: "plan", to: "plan_check", condition: "success" },
        { from: "design", to: "fix", condition: "success" },
        { from: "fix", to: "product_check", condition: "success" },
      ],
    };

    expect(validateFactoryTemplate(clone).issues).toContainEqual(
      expect.objectContaining({
        code: "implementation_before_approach_review",
        stationId: "fix",
        message: expect.stringContaining("reviewed Approach"),
      }),
    );
  });

  test("fails a software-delivery clone whose writer can start before Design", () => {
    const clone: FactoryTemplateV1 = {
      ...SOFTWARE_APPLICATION_TEMPLATE,
      id: "writer-before-design-software-clone.v1",
      origin: { kind: "user", basedOn: SOFTWARE_APPLICATION_TEMPLATE.id },
      dependencies: SOFTWARE_APPLICATION_TEMPLATE.dependencies
        .filter((edge) => edge.to !== "implementation")
        .concat({ from: "discovery", to: "implementation", condition: "success" }),
    };

    expect(validateFactoryTemplate(clone).issues).toContainEqual(
      expect.objectContaining({
        code: "writer_before_design",
        stationId: "implementation",
        message: expect.stringContaining("after Design"),
      }),
    );
  });

  test("fails a PR-family clone with duplicate Design owners", () => {
    const duplicateDesign = {
      ...MAINTENANCE_TEMPLATE.stations.find((station) => station.id === "design")!,
      id: "design_two",
      name: "Second Design",
    };
    const clone: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "duplicate-design-maintenance-clone.v1",
      origin: { kind: "user", basedOn: MAINTENANCE_TEMPLATE.id },
      stations: [...MAINTENANCE_TEMPLATE.stations, duplicateDesign],
      dependencies: [
        ...MAINTENANCE_TEMPLATE.dependencies,
        { from: "inspect", to: "design_two", condition: "success" },
        { from: "design_two", to: "plan", condition: "success" },
      ],
      layout: {
        ...MAINTENANCE_TEMPLATE.layout,
        design_two: { column: 1, order: 1 },
      },
    };

    expect(validateFactoryTemplate(clone).issues).toContainEqual(
      expect.objectContaining({ code: "duplicate_design_owner" }),
    );
  });

  test("keeps software templates runnable and general templates preview-only", () => {
    const minimal = validateFactoryTemplate(APP_MAKER_CHECKER_TEMPLATE);
    expect(minimal.runnable).toBe(true);
    expect(minimal.resolvedPackId).toBe("app-maker-checker.v1");
    expect(validateFactoryTemplate(SOFTWARE_APPLICATION_TEMPLATE).runnable).toBe(true);
    expect(validateFactoryTemplate(MAINTENANCE_TEMPLATE).runnable).toBe(true);
    expect(validateFactoryTemplate(PULL_REQUEST_TEMPLATE).runnable).toBe(true);
    expect(validateFactoryTemplate(REQUIREMENT_PR_TEMPLATE).runnable).toBe(true);
    expect(validateFactoryTemplate(REQUIREMENT_PR_TEMPLATE).resolvedPackId).toBe("pull-request.v1");

    for (const template of [MARKETING_TEMPLATE, BLANK_TEMPLATE]) {
      const result = validateFactoryTemplate(template);
      expect(result.valid).toBe(true);
      expect(result.runnable).toBe(false);
      expect(result.issues.map((issue) => issue.code)).toContain("execution_profile_preview");
    }
  });

  test("requires the stable Simple app Maker id used by the host gate", () => {
    const [maker, checker] = APP_MAKER_CHECKER_TEMPLATE.stations;
    const renamedMaker: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "missing-core-maker.v1",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      stations: [
        { ...maker!, id: "maker_two" },
        { ...checker!, checks: ["maker_two"] },
      ],
      dependencies: [{ from: "maker_two", to: "checker", condition: "success" }],
      layout: {
        maker_two: { column: 0, order: 0 },
        checker: { column: 1, order: 0 },
      },
    };

    expect(validateFactoryTemplate(renamedMaker).issues).toContainEqual(
      expect.objectContaining({ code: "missing_simple_app_core_maker", stationId: "maker" }),
    );
  });

  test("requires a Maker, Checker, and valid review relation semantically", () => {
    const noMaker: FactoryTemplateV1 = {
      ...BLANK_TEMPLATE,
      id: "no-maker.v1",
      origin: { kind: "user", basedOn: "blank.v1" },
      stations: BLANK_TEMPLATE.stations.map((station) => ({
        ...station,
        role: "checker",
        authority: "verify",
        checks: [],
      })),
    };
    const noChecker: FactoryTemplateV1 = {
      ...BLANK_TEMPLATE,
      id: "no-checker.v1",
      origin: { kind: "user", basedOn: "blank.v1" },
      stations: BLANK_TEMPLATE.stations.map((station) => ({
        ...station,
        role: "maker",
        authority: "write",
        checks: [],
      })),
    };
    const noReview: FactoryTemplateV1 = {
      ...BLANK_TEMPLATE,
      id: "no-review.v1",
      origin: { kind: "user", basedOn: "blank.v1" },
      stations: BLANK_TEMPLATE.stations.map((station) => ({ ...station, checks: [] })),
    };

    expect(validateFactoryTemplate(noMaker).issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["missing_maker", "missing_review_gate"]),
    );
    expect(validateFactoryTemplate(noChecker).issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["missing_checker", "missing_review_gate"]),
    );
    expect(validateFactoryTemplate(noReview).issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["checker_without_target", "missing_review_gate"]),
    );
  });

  test("keeps a one-station legacy draft parseable but marks it for repair", () => {
    const legacy = FactoryTemplateV1Schema.parse({
      ...BLANK_TEMPLATE,
      id: "legacy-maker.v1",
      origin: { kind: "user", basedOn: "blank.v1" },
      stations: [{ ...BLANK_TEMPLATE.stations[0] }],
      dependencies: [],
      layout: { maker: { column: 0, order: 0 } },
    });

    const result = validateFactoryTemplate(legacy);

    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["missing_checker", "missing_review_gate"]),
    );
  });

  test("keeps an empty legacy draft parseable but blocks execution until repaired", () => {
    const legacy = FactoryTemplateV1Schema.parse({
      ...BLANK_TEMPLATE,
      id: "legacy-empty.v1",
      origin: { kind: "user", basedOn: "blank.v1" },
      stations: [],
      dependencies: [],
      layout: {},
    });

    const result = validateFactoryTemplate(legacy);

    expect(result.valid).toBe(false);
    expect(result.runnable).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["missing_maker", "missing_checker", "missing_review_gate"]),
    );
  });

  test("keeps the minimal app profile to one Maker target per Checker", () => {
    const extraMaker = {
      ...APP_MAKER_CHECKER_TEMPLATE.stations[0],
      id: "maker_two",
      name: "Maker two",
    };
    const template: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "two-targets.v1",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      stations: [
        extraMaker,
        ...APP_MAKER_CHECKER_TEMPLATE.stations.map((station) =>
          station.role === "checker" ? { ...station, checks: ["maker", "maker_two"] } : station,
        ),
      ],
      dependencies: [
        ...APP_MAKER_CHECKER_TEMPLATE.dependencies,
        { from: "maker_two", to: "checker", condition: "success" },
      ],
      layout: {
        ...APP_MAKER_CHECKER_TEMPLATE.layout,
        maker_two: { column: 0, order: 1 },
      },
    };

    expect(validateFactoryTemplate(template).issues.map((issue) => issue.code)).toContain(
      "multiple_review_targets_unsupported",
    );
  });

  test("requires Simple app Makers to run in one dependency order", () => {
    const makerTwo = {
      ...APP_MAKER_CHECKER_TEMPLATE.stations[0],
      id: "maker_two",
      name: "Maker two",
    };
    const unordered: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "unordered-makers.v1",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      stations: [...APP_MAKER_CHECKER_TEMPLATE.stations, makerTwo],
      dependencies: [
        ...APP_MAKER_CHECKER_TEMPLATE.dependencies,
        { from: "maker_two", to: "checker", condition: "success" },
      ],
      layout: {
        ...APP_MAKER_CHECKER_TEMPLATE.layout,
        maker_two: { column: 0, order: 1 },
      },
    };

    const unorderedIssues = validateFactoryTemplate(unordered).issues;
    expect(unorderedIssues).toContainEqual(
      expect.objectContaining({
        code: "unordered_simple_app_makers",
        message: expect.stringContaining("Simple app Makers must run in sequence"),
      }),
    );
  });

  test("requires every Simple app Checker after every Maker and orders all Checkers", () => {
    const makerTwo = {
      ...APP_MAKER_CHECKER_TEMPLATE.stations[0],
      id: "maker_two",
      name: "Maker two",
    };
    const checkerTwo = {
      ...APP_MAKER_CHECKER_TEMPLATE.stations[1],
      id: "checker_two",
      name: "Checker two",
      checks: ["maker"],
    };
    const checkerTooEarly: FactoryTemplateV1 = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "checker-too-early.v1",
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
      stations: [...APP_MAKER_CHECKER_TEMPLATE.stations, makerTwo, checkerTwo],
      dependencies: [
        { from: "maker", to: "maker_two", condition: "success" },
        { from: "maker", to: "checker_two", condition: "success" },
        { from: "maker_two", to: "checker", condition: "success" },
        { from: "checker_two", to: "checker", condition: "success" },
      ],
      layout: {
        ...APP_MAKER_CHECKER_TEMPLATE.layout,
        maker_two: { column: 0, order: 1 },
        checker_two: { column: 1, order: 1 },
      },
    };
    const earlyIssues = validateFactoryTemplate(checkerTooEarly).issues;
    expect(earlyIssues).toContainEqual(
      expect.objectContaining({
        code: "simple_app_checker_before_maker",
        stationId: "checker_two",
        message: expect.stringContaining("Checker two must wait for every Maker"),
      }),
    );

    const unorderedCheckers: FactoryTemplateV1 = {
      ...checkerTooEarly,
      id: "unordered-checkers.v1",
      dependencies: [
        { from: "maker", to: "maker_two", condition: "success" },
        { from: "maker_two", to: "checker", condition: "success" },
        { from: "maker_two", to: "checker_two", condition: "success" },
      ],
    };
    expect(validateFactoryTemplate(unorderedCheckers).issues).toContainEqual(
      expect.objectContaining({
        code: "unordered_simple_app_checkers",
        stationId: "checker_two",
        message: expect.stringContaining("Simple app Checkers must run in sequence"),
      }),
    );

    const ordered: FactoryTemplateV1 = {
      ...unorderedCheckers,
      id: "ordered-makers-and-checkers.v1",
      dependencies: [
        { from: "maker", to: "maker_two", condition: "success" },
        { from: "maker_two", to: "checker", condition: "success" },
        { from: "checker", to: "checker_two", condition: "success" },
      ],
    };

    expect(validateFactoryTemplate(ordered).issues).not.toContainEqual(
      expect.objectContaining({
        code: expect.stringMatching(/simple_app|unordered_simple_app/),
        severity: "error",
      }),
    );
  });

  test("does not impose Simple app Maker ordering on software-delivery templates", () => {
    const template: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "parallel-software-makers.v1",
      origin: { kind: "user", basedOn: MAINTENANCE_TEMPLATE.id },
      stations: [
        ...MAINTENANCE_TEMPLATE.stations,
        {
          ...MAINTENANCE_TEMPLATE.stations.find((station) => station.id === "fix")!,
          id: "fix_two",
          name: "Fix two",
        },
      ],
      dependencies: MAINTENANCE_TEMPLATE.dependencies.filter(
        (dependency) => dependency.from !== "fix" && dependency.to !== "product_check",
      ),
      layout: {
        ...MAINTENANCE_TEMPLATE.layout,
        fix_two: { column: 3, order: 1 },
      },
    };

    expect(validateFactoryTemplate(template).issues.map((issue) => issue.code)).not.toEqual(
      expect.arrayContaining([
        "unordered_simple_app_makers",
        "unordered_simple_app_checkers",
        "simple_app_checker_before_maker",
      ]),
    );
  });

  test("reports cycles and review paths that can run before their Maker", () => {
    const template: FactoryTemplateV1 = {
      ...BLANK_TEMPLATE,
      id: "broken-graph.v1",
      origin: { kind: "user", basedOn: "blank.v1" },
      dependencies: [
        { from: "checker", to: "maker", condition: "success" },
        { from: "maker", to: "checker", condition: "success" },
      ],
    };
    const result = validateFactoryTemplate(template);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain("cyclic_dependency");
  });

  test("blocks an unavailable required binding and warns for an unavailable preference", () => {
    const required: FactoryTemplateV1 = {
      ...MAINTENANCE_TEMPLATE,
      id: "model-pins.v1",
      origin: { kind: "user", basedOn: "maintenance.v1" },
      stations: MAINTENANCE_TEMPLATE.stations.map((station, index) => ({
        ...station,
        ...(index === 0
          ? { modelChoice: { mode: "prefer" as const, binding: "cursor/composer-2.5" } }
          : {}),
        ...(station.id === "product_check"
          ? { modelChoice: { mode: "require" as const, binding: "claude/sonnet" } }
          : {}),
      })),
    };
    const result = validateFactoryTemplate(required, {
      availableProviders: ["codex/gpt-5.4", "claude/opus"],
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["preferred_binding_unavailable", "required_binding_unavailable"]),
    );
  });
});
