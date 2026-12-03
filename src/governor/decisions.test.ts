import { describe, expect, test } from "vitest";
import {
  archivedRestartDecision,
  damagedIntentDecision,
  decisionBody,
  exhaustedReviewDecision,
  legacyIntentReviewDecision,
  mismatchedIntentDecision,
  modesMissingDecision,
  managedPiRecoveryDecision,
  repairApprovalDecision,
  continuationApprovalDecision,
  startApprovalDecision,
  stationFailedDecision,
  waitingForProviderDecision,
} from "./decisions.shared";

describe("provider login decisions", () => {
  test("unknown provider availability does not invent an authentication failure", () => {
    const decision = waitingForProviderDecision();
    expect(decision.question).toBe("Set up an available provider, then Retry.");
    expect(decision.whyNow).toContain("Settings");
    expect(decision.whyNow).toContain("Providers");
    expect(decision.whyNow).not.toContain("/login");
    expect(decisionBody(decision)).toBe(decision.whyNow);
    expect(decisionBody(decision)).not.toContain("This thread becomes the goal");
  });

  test("authentication recovery names the agent provider, not its underlying model", () => {
    const decision = waitingForProviderDecision({
      category: "authentication",
      detail: "The provider needs you to sign in again.",
      retryAt: null,
      retryHint: null,
      attempts: [
        {
          binding: "opencode/anthropic/claude-fable-5",
          category: "authentication",
          detail: "The provider needs you to sign in again.",
          retryAt: null,
          retryHint: null,
        },
      ],
    });
    expect(decision.question).toBe("OpenCode needs authentication.");
    expect(decision.whyNow).toContain("Providers");
    expect(decision.whyNow).toContain("checkpoint");
    expect(decision.whyNow).not.toContain("Claude or Codex");
    expect(decision.whyNow).not.toContain("/login");
  });

  test("quota and unavailable-model exhaustion do not misdirect the user to sign in", () => {
    const quota = waitingForProviderDecision({
      category: "quota",
      detail: "The provider usage limit was reached.",
      retryAt: null,
      retryHint: "Sep 7th, 2026 8:48 AM",
      attempts: [],
    });
    expect(quota.question).toBe("Provider usage limit reached.");
    expect(quota.whyNow).toContain("Sep 7th, 2026 8:48 AM");
    expect(quota.whyNow).not.toContain("/login");

    const model = waitingForProviderDecision({
      category: "model_unavailable",
      detail: "The selected model is not available for this provider account.",
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    expect(model.question).toContain("selected model");
    expect(model.whyNow).toContain("eligible provider");
    expect(model.whyNow).not.toContain("Choose a supported provider");
    expect(model.whyNow).not.toContain("/login");
  });

  test("modes_missing names Claude or Codex and keeps the login steps", () => {
    expect(modesMissingDecision("claude/opus").question).toBe("Sign in to Claude, then Retry.");
    expect(modesMissingDecision("codex/gpt-5.4").question).toBe("Sign in to Codex, then Retry.");
    expect(modesMissingDecision("unknown").whyNow).toContain("Providers");
    expect(modesMissingDecision("cursor/claude-sonnet-5").question).toBe(
      "Sign in to Cursor, then Retry.",
    );
  });

  test("approval explains the gate without suggesting another goal submission", () => {
    const decision = startApprovalDecision(["discovery"]);
    expect(decisionBody(decision)).toBe(decision.whyNow);
  });

  test("station_failed offers Retry from the checkpoint", () => {
    const decision = stationFailedDecision("Station failed: checking");
    expect(decision.id).toBe("station_failed");
    expect(decision.question).toBe("Station failed: checking");
    expect(decision.options.map((option) => option.id)).toEqual(["retry", "stop"]);
    expect(decision.recommendation).toBe("retry");
  });

  test("uncertain-writer recovery preserves the diagnostic without assuming a provider", () => {
    for (const detail of ["Claude tool cleanup is unconfirmed.", "Pi turn did not settle.", ""]) {
      const decision = managedPiRecoveryDecision(detail);
      expect(decision.question).toBe(detail || "The previous station work needs manual recovery.");
      expect(decision.whyNow).toContain("previous station work");
      expect(decision.whyNow).not.toMatch(/\bPi\b|\bClaude\b/);
      expect(decision.options.map((option) => option.id)).toEqual(["diagnostics"]);
      expect(decision.recommendation).toBe("diagnostics");
      expect(decision.id).toBe("managed_pi_recovery_required");
    }
  });

  test("an exhausted product review starts a repair run instead of retrying", () => {
    const decision = exhaustedReviewDecision("Codex missed: persisted cart");
    expect(decision.id).toBe("review_exhausted");
    expect(decision.options.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "new_run", label: "Start a repair run" },
      { id: "stop", label: "Defer to next iteration" },
    ]);
    expect(decision.whyNow).toContain("different approach");
    expect(decision.options[1]?.tradeoff).toBe(
      "Archive with the rejection and finding retained; this run is not verified",
    );
    expect(decision.recommendation).toBe("new_run");
  });

  test("legacy missing intent offers a linked review instead of Retry", () => {
    const decision = legacyIntentReviewDecision();
    expect(decision.id).toBe("legacy_intent_review");
    expect(decision.options.map((option) => option.id)).toEqual(["review_legacy_intent", "stop"]);
    expect(decision.recommendation).toBe("review_legacy_intent");
    expect(decision.whyNow).toContain("cannot invent a past approval");
  });

  test("damaged and mismatched intent records do not offer Retry", () => {
    expect(
      damagedIntentDecision("The record is invalid.").options.map((option) => option.id),
    ).toEqual(["stop"]);
    expect(
      mismatchedIntentDecision("The record belongs to a different Factory.").options.map(
        (option) => option.id,
      ),
    ).toEqual(["stop"]);
  });

  test("the linked repair review has one explicit build approval and keeps cancellation", () => {
    const decision = repairApprovalDecision(["implementation", "checking"]);
    expect(decision.id).toBe("accept_plan");
    expect(decision.question).toBe("Review this repair run");
    expect(decisionBody(decision)).toBe(decision.whyNow);
    expect(decision.whyNow).toBe(
      "No station starts until you approve. Roster: implementation → checking.",
    );
    expect(decision.options.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "accept_plan", label: "Start Factory" },
      { id: "stop", label: "Cancel" },
    ]);
  });

  test("Continue improving asks to review the continuation then Start Factory", () => {
    const decision = continuationApprovalDecision(["implementation", "checking"]);
    expect(decision.id).toBe("accept_plan");
    expect(decision.question).toBe("Review this continuation");
    expect(decision.whyNow).toBe(
      "Saved files and brief stay. No station starts until you approve. Roster: implementation → checking.",
    );
    expect(decision.options.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "accept_plan", label: "Start Factory" },
      { id: "stop", label: "Cancel" },
    ]);
  });

  test("archived restart offers Restart from the checkpoint", () => {
    const decision = archivedRestartDecision();
    expect(decision.id).toBe("archived_restart");
    expect(decision.options.map((option) => option.id)).toEqual(["retry", "new_run", "stop"]);
    expect(decision.options.map((option) => option.label)).toEqual([
      "Restart",
      "Start a new run",
      "Leave stopped",
    ]);
    expect(decision.recommendation).toBe("retry");
    expect(decisionBody(decision)).toContain("checkpoint");
  });

  test("partial-work restart also offers a new run with a different goal", () => {
    expect(
      archivedRestartDecision({ partialWorkRetained: true }).options.map((option) => option.id),
    ).toEqual(["retry", "new_run", "stop"]);
  });
});
