import { describe, expect, test } from "vitest";
import {
  canWalkPlannerFailure,
  existingPlannerShouldBeReplaced,
  listedPlannerBinding,
  plannerProviderId,
  plannerStatusIsWorking,
  plannerStatusRequiresReplacement,
} from "./planner-live.shared";

describe("live Factory planner selection", () => {
  test("replaces a leftover OpenCode planner when this host has Anthropic", () => {
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "opencode/opencode/big-pickle",
        eligible: ["claude/claude-opus-5", "opencode/opencode/big-pickle"],
      }),
    ).toBe(true);
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "opencode",
        eligible: ["claude/claude-opus-5", "opencode/default"],
      }),
    ).toBe(true);
  });

  test("drops a planner whose provider is not installed on this host", () => {
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "codex/gpt-5.4",
        eligible: ["claude/claude-opus-5"],
      }),
    ).toBe(true);
    expect(plannerProviderId("codex/gpt-5.4")).toBe("codex");
    expect(listedPlannerBinding({ provider: "opencode/default" })).toBe("opencode/default");
    // The host lists provider and model apart; the binding needs both.
    expect(listedPlannerBinding({ provider: "pi", model: "zai-coding-cn/glm-5.3-flash" })).toBe(
      "pi/zai-coding-cn/glm-5.3-flash",
    );
    expect(listedPlannerBinding({ provider: "claude", model: "claude/claude-opus-5" })).toBe(
      "claude/claude-opus-5",
    );
  });

  test("keeps a live Claude planner and an unlabeled leftover", () => {
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "claude/claude-opus-5",
        eligible: ["claude/claude-opus-5", "codex/gpt-5.5"],
      }),
    ).toBe(false);
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: null,
        eligible: ["claude/claude-opus-5"],
      }),
    ).toBe(false);
  });

  test("replaces an exhausted Opus planner with live Sonnet instead of skipping Claude", () => {
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "claude/claude-opus-5",
        eligible: ["claude/claude-sonnet-5", "codex/gpt-5.5"],
      }),
    ).toBe(true);
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "claude/claude-opus-5",
        eligible: ["claude/claude-opus-5", "claude/claude-sonnet-5"],
        skipProviders: ["claude/claude-opus-5"],
      }),
    ).toBe(true);
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "claude/opus",
        eligible: ["claude/claude-opus-5"],
      }),
    ).toBe(true);
  });

  test("replaces a closed or errored planner instead of asking the user to reopen it", () => {
    expect(plannerStatusRequiresReplacement("closed")).toBe(true);
    expect(plannerStatusRequiresReplacement("error")).toBe(true);
    expect(plannerStatusRequiresReplacement("idle")).toBe(false);
    expect(plannerStatusIsWorking(null)).toBe(true);
    expect(plannerStatusIsWorking("initializing")).toBe(true);
    expect(plannerStatusIsWorking("running")).toBe(true);
    expect(plannerStatusIsWorking("idle")).toBe(false);
    expect(plannerStatusIsWorking("error")).toBe(false);
    expect(
      existingPlannerShouldBeReplaced({
        existingBinding: "claude/claude-opus-5",
        eligible: ["claude/claude-opus-5"],
        existingStatus: "closed",
      }),
    ).toBe(true);
  });

  test("does not walk invalid team JSON onto another planner", () => {
    expect(canWalkPlannerFailure({ code: "intake_team_invalid" })).toBe(false);
    expect(canWalkPlannerFailure({ message: "Balance is too low" })).toBe(true);
    expect(canWalkPlannerFailure({ code: "intake_build_now_stale" })).toBe(false);
  });
});

test("a failed Pi account rules out that account, not every Pi model", async () => {
  const { plannerFailureSkips, plannerSkipKeepsBinding, canWalkPlannerFailure } =
    await import("./planner-live.shared");
  const skip = plannerFailureSkips("pi/zai-coding-cn/glm-5.3-flash");
  expect(plannerSkipKeepsBinding("pi/zai-coding-cn/glm-5.2", skip)).toBe(false);
  expect(plannerSkipKeepsBinding("pi/minimax/MiniMax-M3.1-Flash", skip)).toBe(true);
  expect(plannerSkipKeepsBinding("factory-goose/zai/glm-5.3-flash", skip)).toBe(true);
  expect(
    canWalkPlannerFailure({
      message:
        '401: {"code":"1000","message":"身份验证失败。"} (stopReason=error, model=zai-coding-cn/glm-5.3-flash)',
    }),
  ).toBe(true);
});
