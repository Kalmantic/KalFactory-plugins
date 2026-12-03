import { describe, expect, test } from "vitest";
import type { FactoryPlan } from "./contracts.shared";
import { projectTerminalDelivery, projectTerminalFailure } from "./factory-dispatch.server";

const plan: FactoryPlan = {
  revision: 0,
  resolvedAssurance: "independent",
  stations: [
    {
      stationId: "station_implementation",
      role: "implementation",
      skillId: "implementation",
      authority: "write",
      provider: "claude/claude-haiku-4-5",
      independenceClass: "anthropic",
      providerPin: "preferred",
      parallelizable: false,
      reviewsOutput: null,
    },
    {
      stationId: "station_checking",
      role: "checking",
      skillId: "checking",
      authority: "verify",
      provider: "codex/gpt-5.3-codex-spark",
      independenceClass: "openai-codex",
      providerPin: "preferred",
      parallelizable: false,
      reviewsOutput: "implementation",
    },
  ],
};

const providerError = {
  code: "waiting_for_provider",
  message: "Provider attempts for this station are exhausted",
};

const deliveryInput = (overrides: Partial<Parameters<typeof projectTerminalDelivery>[0]> = {}) =>
  ({
    plan,
    factoryId: "factory_projection01",
    liveRevision: 7,
    liveTasks: [
      { id: "station_implementation", status: "failed", generation: 1 },
      { id: "station_checking", status: "canceled", generation: 1 },
    ],
    checkpoint: {
      factoryId: "factory_projection01",
      revision: 7,
      tasks: [
        {
          id: "station_implementation",
          status: "failed",
          generation: 1,
          lastRawText: JSON.stringify({
            ok: false,
            code: "architecture_intent_mismatch",
            message: "The architecture contract does not match the reviewed Factory intent.",
          }),
        },
        { id: "station_checking", status: "canceled", generation: 1 },
      ],
    },
    reviewEvents: [],
    lastError: null,
    ...overrides,
  }) satisfies Parameters<typeof projectTerminalDelivery>[0];

describe("terminal Factory failure projection", () => {
  test("uses the exact live Factory checkpoint to project a failed station cause", () => {
    const result = projectTerminalDelivery(deliveryInput());

    expect(result.kind).toBe("failure");
    if (result.kind !== "failure") return;
    expect(result.roles).toEqual(["implementation"]);
    expect(result.failure).toEqual({
      kind: "station_failed",
      detail: [
        "Station failed: implementation — architecture_intent_mismatch:",
        "The architecture contract does not match the reviewed Factory intent.",
      ].join(" "),
    });
  });

  test("does not use a checkpoint from another engine revision for failure details", () => {
    const result = projectTerminalDelivery(
      deliveryInput({
        checkpoint: {
          factoryId: "factory_projection01",
          revision: 6,
          tasks: [
            {
              id: "station_implementation",
              status: "failed",
              generation: 1,
              lastRawText: JSON.stringify({
                ok: false,
                code: "stale_checkpoint_cause",
                message: "This diagnostic belongs to an older engine revision.",
              }),
            },
          ],
        },
      }),
    );

    expect(result).toEqual({
      kind: "failure",
      roles: ["implementation"],
      failure: { kind: "station_failed", detail: "Station failed: implementation" },
    });
  });

  test("does not use a same-revision diagnostic from an older station generation", () => {
    const result = projectTerminalDelivery(
      deliveryInput({
        liveTasks: [
          { id: "station_implementation", status: "failed", generation: 2 },
          { id: "station_checking", status: "canceled", generation: 1 },
        ],
        checkpoint: {
          factoryId: "factory_projection01",
          revision: 7,
          tasks: [
            {
              id: "station_implementation",
              status: "failed",
              generation: 1,
              lastRawText: JSON.stringify({
                ok: false,
                code: "waiting_for_provider",
                message: "A previous implementation attempt exhausted its provider.",
              }),
            },
          ],
        },
      }),
    );

    expect(result).toEqual({
      kind: "failure",
      roles: ["implementation"],
      failure: { kind: "station_failed", detail: "Station failed: implementation" },
    });
  });

  test("does not use a same-revision diagnostic from another failed station", () => {
    const result = projectTerminalDelivery(
      deliveryInput({
        checkpoint: {
          factoryId: "factory_projection01",
          revision: 7,
          tasks: [
            {
              id: "station_checking",
              status: "failed",
              generation: 1,
              lastRawText: JSON.stringify({
                ok: false,
                code: "waiting_for_provider",
                message: "The checker provider is unavailable.",
              }),
            },
          ],
        },
      }),
    );

    expect(result).toEqual({
      kind: "failure",
      roles: ["implementation"],
      failure: { kind: "station_failed", detail: "Station failed: implementation" },
    });
  });

  test("blocks terminal delivery when all product stations are canceled", () => {
    const result = projectTerminalDelivery(
      deliveryInput({
        liveTasks: [
          { id: "station_implementation", status: "canceled", generation: 1 },
          { id: "station_checking", status: "canceled", generation: 1 },
        ],
      }),
    );

    expect(result).toEqual({
      kind: "canceled",
      roles: ["implementation", "checking"],
      detail: "The Factory stopped before completing: implementation, checking.",
    });
  });

  test("keeps a current exhausted Product check actionable when a stale executor error says provider", () => {
    expect(
      projectTerminalFailure({
        plan,
        tasks: [
          { id: "station_implementation", status: "completed", generation: 2 },
          { id: "station_checking", status: "failed", generation: 3 },
        ],
        reviewEvents: [
          {
            authorRole: "implementation",
            reviewerRole: "checking",
            reviewerStationId: "station_checking",
            reviewerGeneration: 2,
            outcome: "exhausted",
            summary: "Old visual inspection blocker",
            generation: 1,
          },
          {
            authorRole: "implementation",
            reviewerRole: "checking",
            reviewerStationId: "station_checking",
            reviewerGeneration: 3,
            outcome: "exhausted",
            summary: "Codex missed: visual_inspection_unavailable",
            generation: 2,
          },
        ],
        lastError: providerError,
        fallbackDetail: "Station failed: checking",
      }),
    ).toEqual({
      kind: "review_exhausted",
      detail: "Codex missed: visual_inspection_unavailable",
    });
  });

  test("does not let an old Product-check generation hide a current provider failure", () => {
    expect(
      projectTerminalFailure({
        plan,
        tasks: [
          { id: "station_implementation", status: "completed", generation: 2 },
          { id: "station_checking", status: "failed", generation: 3 },
        ],
        reviewEvents: [
          {
            authorRole: "implementation",
            reviewerRole: "checking",
            reviewerStationId: "station_checking",
            reviewerGeneration: 2,
            outcome: "exhausted",
            summary: "Old visual inspection blocker",
            generation: 1,
          },
        ],
        lastError: providerError,
        fallbackDetail: "Station failed: implementation",
      }),
    ).toEqual({
      kind: "waiting_for_provider",
      detail: "Provider attempts for this station are exhausted",
    });
  });

  test("keeps the provider sign-in recovery when no current review exhausted", () => {
    expect(
      projectTerminalFailure({
        plan,
        tasks: [{ id: "station_checking", status: "failed", generation: 3 }],
        reviewEvents: [],
        lastError: providerError,
        fallbackDetail: "Station failed: checking",
      }),
    ).toEqual({
      kind: "waiting_for_provider",
      detail: "Provider attempts for this station are exhausted",
    });
  });

  test("keeps an exact current environment-blocked review actionable instead of showing provider recovery", () => {
    expect(
      projectTerminalFailure({
        plan,
        tasks: [{ id: "station_checking", status: "failed", generation: 3 }],
        reviewEvents: [
          {
            authorRole: "implementation",
            reviewerRole: "checking",
            reviewerStationId: "station_checking",
            reviewerGeneration: 3,
            outcome: "environment_blocked",
            summary: "Visual inspection is unavailable in this execution environment.",
            generation: 2,
          },
        ],
        lastError: providerError,
        fallbackDetail: "Station failed: checking",
      }),
    ).toEqual({
      kind: "station_failed",
      detail: "Visual inspection is unavailable in this execution environment.",
    });
  });

  test("projects the failed station's structured cause without promoting canceled downstream work", () => {
    const result = projectTerminalFailure({
      plan: {
        ...plan,
        stations: [
          ...plan.stations,
          {
            stationId: "station_integration",
            role: "integration",
            skillId: "integration",
            authority: "write",
            provider: "claude/claude-haiku-4-5",
            independenceClass: "anthropic",
            providerPin: "preferred",
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
      tasks: [
        {
          id: "station_implementation",
          status: "failed",
          generation: 1,
          lastRawText: JSON.stringify({
            ok: false,
            code: "architecture_intent_mismatch",
            message: "The architecture contract does not match the reviewed Factory intent.",
          }),
        },
        { id: "station_integration", status: "canceled", generation: 1 },
        { id: "station_checking", status: "canceled", generation: 1 },
      ],
      reviewEvents: [
        {
          authorRole: "implementation",
          reviewerRole: "checking",
          reviewerStationId: "station_checking",
          reviewerGeneration: 1,
          outcome: "exhausted",
          summary: "Stale canceled checker event",
          generation: 1,
        },
      ],
      lastError: {
        code: "waiting_for_provider",
        message: "A canceled peer exhausted provider attempts",
      },
      fallbackDetail: "Station failed: implementation",
    });

    expect(result).toEqual({
      kind: "station_failed",
      detail: [
        "Station failed: implementation — architecture_intent_mismatch:",
        "The architecture contract does not match the reviewed Factory intent.",
      ].join(" "),
    });
    expect(result.detail).not.toContain("integration");
    expect(result.detail).not.toContain("checking");
    expect(result.detail).not.toContain("canceled peer");
  });

  test("bounds and sanitizes a structured failure message", () => {
    const result = projectTerminalFailure({
      plan,
      tasks: [
        {
          id: "station_implementation",
          status: "failed",
          generation: 1,
          lastRawText: JSON.stringify({
            ok: false,
            code: "station_failed",
            message: `first\u0000line ${"x".repeat(500)}`,
          }),
        },
      ],
      reviewEvents: [],
      lastError: null,
      fallbackDetail: "Station failed: implementation",
    });

    expect(result.kind).toBe("station_failed");
    expect(result.detail).toContain("first line");
    expect(result.detail.length).toBeLessThan(400);
  });

  test("falls back without exposing unstructured provider output or stale global errors", () => {
    const result = projectTerminalFailure({
      plan,
      tasks: [
        {
          id: "station_implementation",
          status: "failed",
          generation: 1,
          lastRawText: "Provider said: token=secret; not a structured failure",
        },
      ],
      reviewEvents: [],
      lastError: { code: "station_failed", message: "stale checker error" },
      fallbackDetail: "Station failed: implementation",
    });

    expect(result).toEqual({ kind: "station_failed", detail: "Station failed: implementation" });
    expect(result.detail).not.toContain("secret");
    expect(result.detail).not.toContain("stale checker");
  });
});
