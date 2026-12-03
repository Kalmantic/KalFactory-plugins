import { describe, expect, test } from "vitest";
import { resolvedPackIdForTemplate, validateFactoryTemplate } from "../templates/validate.shared";
import { materializeRecommendedTeamTemplate } from "./team-compiler.shared";
import {
  executionStrategyChoices,
  executionStrategyForRecommendation,
  FactoryTeamRecommendationV1Schema,
  SERIAL_FACTORY_EXECUTION_STRATEGY,
  type FactoryReadyTeamRecommendationV1,
} from "./team-recommendation.shared";

function recommendation(
  overrides: Partial<FactoryReadyTeamRecommendationV1> = {},
): FactoryReadyTeamRecommendationV1 {
  return {
    schemaVersion: 1,
    status: "ready",
    openQuestions: [],
    rationale: "One implementation path and one independent product check fit the brief.",
    makers: [{ id: "build", name: "Maker", responsibility: "Build the approved product." }],
    checkers: [
      { id: "verify", name: "Checker", responsibility: "Verify the result against the brief." },
    ],
    ...overrides,
  };
}

describe("Factory intake team recommendation", () => {
  test("requires either unresolved questions or a bounded Maker and Checker team", () => {
    expect(
      FactoryTeamRecommendationV1Schema.safeParse({
        schemaVersion: 1,
        status: "needs_input",
        openQuestions: ["Who will use this?"],
      }).success,
    ).toBe(true);
    expect(
      FactoryTeamRecommendationV1Schema.safeParse({
        ...recommendation(),
        makers: [],
      }).success,
    ).toBe(false);
    expect(
      FactoryTeamRecommendationV1Schema.safeParse({
        ...recommendation(),
        checkers: [],
      }).success,
    ).toBe(false);
  });

  test("defaults a legacy recommendation to serial and keeps both reviewed parallel choices available", () => {
    expect(executionStrategyForRecommendation(recommendation())).toEqual(
      SERIAL_FACTORY_EXECUTION_STRATEGY,
    );
    expect(executionStrategyChoices()).toEqual([
      { kind: "serial", requestedWriterConcurrency: 1 },
      { kind: "parallel_modules", requestedWriterConcurrency: 2 },
      { kind: "parallel_modules", requestedWriterConcurrency: 3 },
    ]);
  });

  test("materializes the exact recommended worker count into a valid sequential template", () => {
    const result = materializeRecommendedTeamTemplate({
      target: "existing_workspace",
      recommendation: recommendation({
        makers: [
          { id: "experience", name: "Experience Maker", responsibility: "Build the core journey." },
          { id: "polish", name: "Polish Maker", responsibility: "Polish responsive states." },
        ],
        checkers: [
          { id: "behavior", name: "Behavior Checker", responsibility: "Exercise behavior." },
          { id: "visual", name: "Visual Checker", responsibility: "Inspect visual coherence." },
        ],
      }),
    });

    expect(result.error).toBeNull();
    expect(result.template?.stations).toHaveLength(4);
    expect(result.template?.target).toBe("existing_workspace");
    expect(result.template?.stations.map((station) => station.name)).toEqual([
      "Experience Maker",
      "Polish Maker",
      "Behavior Checker",
      "Visual Checker",
    ]);
    expect(result.template && validateFactoryTemplate(result.template).runnable).toBe(true);
  });

  test("takes a team of 25 workers, and materializes it into a runnable 25-station template", () => {
    const makers = Array.from({ length: 20 }, (_unused, index) => ({
      id: `maker_${index + 1}`,
      name: `Maker ${index + 1}`,
      responsibility: `Build slice ${index + 1} of the product.`,
    }));
    const checkers = Array.from({ length: 5 }, (_unused, index) => ({
      id: `checker_${index + 1}`,
      name: `Checker ${index + 1}`,
      responsibility: `Check concern ${index + 1} of the finished product.`,
    }));
    const team = recommendation({ makers, checkers });
    expect(FactoryTeamRecommendationV1Schema.safeParse(team).success).toBe(true);

    const result = materializeRecommendedTeamTemplate({
      target: "new_workspace",
      recommendation: team,
    });
    expect(result.error).toBeNull();
    expect(result.template?.stations).toHaveLength(25);
    expect(result.template && validateFactoryTemplate(result.template)).toMatchObject({
      valid: true,
      runnable: true,
    });

    const extraMaker = { id: "maker_21", name: "Maker 21", responsibility: "One too many." };
    const extraChecker = { id: "checker_6", name: "Checker 6", responsibility: "One too many." };
    expect(
      FactoryTeamRecommendationV1Schema.safeParse(
        recommendation({ makers: [...makers, extraMaker], checkers }),
      ).success,
    ).toBe(false);
    expect(
      FactoryTeamRecommendationV1Schema.safeParse(
        recommendation({ makers, checkers: [...checkers, extraChecker] }),
      ).success,
    ).toBe(false);
  });

  test("accepts a 34-character Checker id slugged from the worker name", () => {
    expect(
      FactoryTeamRecommendationV1Schema.safeParse(
        recommendation({
          checkers: [
            {
              id: "spec_content_accessibility_checker",
              name: "Spec, Content & Accessibility Checker",
              responsibility: "Review the terminal Maker's finished site.",
            },
          ],
        }),
      ).success,
    ).toBe(true);
  });

  test("compiles that Checker onto the checker station instead of rejecting the team", () => {
    const result = materializeRecommendedTeamTemplate({
      target: "new_workspace",
      recommendation: recommendation({
        checkers: [
          {
            id: "spec_content_accessibility_checker",
            name: "Spec, Content & Accessibility Checker",
            responsibility: "Review the terminal Maker's finished site.",
          },
        ],
      }),
    });
    expect(result.error).toBeNull();
    expect(result.template?.stations.map((station) => station.id)).toEqual(["maker", "checker"]);
    expect(result.template && validateFactoryTemplate(result.template).runnable).toBe(true);
  });

  test("materializes a planner-shaped PR team instead of the fixed catalog graph", () => {
    const result = materializeRecommendedTeamTemplate({
      target: "pull_request",
      recommendation: recommendation({
        makers: [
          {
            id: "product",
            name: "Product Maker",
            responsibility: "Ship the integrated product path.",
          },
        ],
        checkers: [
          { id: "release", name: "Release Checker", responsibility: "Verify the complete change." },
        ],
      }),
    });

    expect(result.error).toBeNull();
    expect(result.template?.target).toBe("pull_request");
    expect(result.template?.stations).toHaveLength(2);
    expect(resolvedPackIdForTemplate(result.template!)).toBe("pull-request-shaped.v1");
    expect(result.template && validateFactoryTemplate(result.template).runnable).toBe(true);
    expect(
      result.template?.stations[0]?.identity?.charge.layers.map((layer) => layer.origin),
    ).toEqual(["pack_lens", "goal_responsibility"]);
  });

  test("rejects duplicate recommendation ids instead of silently renaming workers", () => {
    const result = materializeRecommendedTeamTemplate({
      target: "new_workspace",
      recommendation: recommendation({
        checkers: [{ id: "build", name: "Checker", responsibility: "Check the built product." }],
      }),
    });

    expect(result).toMatchObject({
      template: null,
      error: { code: "intake_team_duplicate_id" },
    });
  });
});
