import { describe, expect, test } from "vitest";
import {
  INCOMPATIBLE_CHECKPOINT_MESSAGE,
  MISMATCHED_CHECKPOINT_MESSAGE,
  UNREADABLE_CHECKPOINT_MESSAGE,
} from "./factory-checkpoint-progress.shared";
import { diagnoseFloorRecover, gitErrorIsAutoFixable } from "./factory-recover.shared";

describe("Floor Recover", () => {
  test.each([
    "The original station deadline was reached. The saved run and partial work are preserved; recovery did not start another worker.",
    "The original station deadline was not recorded. The saved run and partial work are preserved; a new time budget needs your approval.",
    "The original task budget, deadline or attempt limit was reached. Automatic continuation was withheld.",
    "Remaining budget: not recorded. A fresh session cannot reset a task limit.",
    "Replacement goal and budget enforcement: not checked. No replacement was started.",
    "The task budget or context limit was reached. The run and its partial work were preserved; automatic recovery did not start another model.",
  ])("Recover cannot bypass a retained task limit: %s", (error) => {
    const plan = diagnoseFloorRecover({
      status: "needs_attention",
      error,
      providerCategory: "quota",
      quotaExhausted: true,
      checkpointRequiresNewFactory: true,
    });
    expect(plan).toMatchObject({ action: "none", canRecover: false, considerNewRun: false });
    expect(plan.lead).toContain("approve a new goal and budget");
  });

  test("a missing Git repository is auto-fixed, never shown as a user error", () => {
    expect(
      gitErrorIsAutoFixable("Factory needs a git repository before it can persist a ledger"),
    ).toBe(true);
    expect(
      gitErrorIsAutoFixable("Initialize a git repository so Factory can persist a ledger."),
    ).toBe(true);
    expect(gitErrorIsAutoFixable("this folder does not have git initialized")).toBe(true);
    expect(
      gitErrorIsAutoFixable(
        "This folder is inside a Git repository. Choose the repository's top-level folder.",
      ),
    ).toBe(false);
    expect(gitErrorIsAutoFixable("Provider usage limit reached.")).toBe(false);

    const plan = diagnoseFloorRecover({
      status: "needs_attention",
      pendingDecisionId: "confirm_recovery",
      error: "Initialize a git repository so Factory can persist a ledger. No product writes yet.",
      gitPresent: false,
    });
    expect(plan.action).toBe("retry");
    expect(plan.autoFixGit).toBe(true);
    expect(plan.canRecover).toBe(true);
    expect(plan.lead).not.toMatch(/does not have git/i);
    expect(plan.lead).toMatch(/opens Git/i);
  });

  test("a station you pinned to a provider that is not ready is yours to move, not Recover's", () => {
    const plan = diagnoseFloorRecover({
      status: "waiting_for_provider",
      pendingDecisionId: "waiting_for_provider",
      error: "The selected model is not available for this provider account.",
      pinnedStation: { label: "Product discovery", provider: "agy/gemini-3-pro" },
    });
    expect(plan).toEqual({
      canRecover: false,
      action: "none",
      considerNewRun: false,
      autoFixGit: false,
      recoverLabel: "Recover",
      lead: "Product discovery is pinned to agy/gemini-3-pro, which is not ready. Only you can change that: switch Product discovery to another provider, or get agy/gemini-3-pro ready and Retry.",
    });
  });

  test("a station held on a cheap model asks you before the Factory spends more", () => {
    const plan = diagnoseFloorRecover({
      status: "waiting_for_provider",
      pendingDecisionId: "waiting_for_provider",
      pinnedStation: {
        label: "Checking",
        provider: "claude/claude-haiku-4-5",
        pricierProvider: "claude/claude-sonnet-5",
      },
    });
    expect(plan).toMatchObject({ canRecover: false, action: "none" });
    expect(plan.lead).toBe(
      "Checking is on claude/claude-haiku-4-5, which is not ready, and every model the Factory could move it to costs more, starting with claude/claude-sonnet-5. Only you can spend more: switch Checking to another model, or get claude/claude-haiku-4-5 ready and Retry.",
    );
  });

  test("quota exhaustion retries remaining providers and considers a new run", () => {
    const plan = diagnoseFloorRecover({
      status: "waiting_for_provider",
      pendingDecisionId: "waiting_for_provider",
      error: "Provider usage limit reached.",
      providerCategory: "quota",
    });
    expect(plan).toMatchObject({
      action: "retry",
      canRecover: true,
      considerNewRun: true,
      autoFixGit: false,
    });
    expect(plan.lead).toMatch(/quota/i);
    expect(plan.lead).toMatch(/new run/i);
  });

  test("token and usage-credit copy classifies as quota Recover", () => {
    expect(
      diagnoseFloorRecover({
        status: "needs_attention",
        error: "You're out of usage credits. Switch to another model to continue.",
      }).action,
    ).toBe("retry");
    expect(
      diagnoseFloorRecover({
        status: "waiting_for_provider",
        error: "quota exceeded 429",
      }).considerNewRun,
    ).toBe(true);
    expect(
      diagnoseFloorRecover({
        status: "waiting_for_provider",
        error: "tokens got over",
      }),
    ).toMatchObject({ action: "retry", considerNewRun: true });
  });

  test("quota with no remaining providers starts a new run instead of retrying an empty pool", () => {
    expect(
      diagnoseFloorRecover({
        status: "waiting_for_provider",
        error: "Provider usage limit reached.",
        providerCategory: "quota",
        quotaExhausted: true,
      }),
    ).toMatchObject({
      action: "new_run",
      considerNewRun: true,
      canRecover: true,
    });
  });

  test("unreadable, mismatched, or incompatible progress starts a new run instead of Retry", () => {
    expect(
      diagnoseFloorRecover({
        status: "archived",
        error: UNREADABLE_CHECKPOINT_MESSAGE,
        checkpointRequiresNewFactory: true,
      }),
    ).toMatchObject({ action: "new_run", considerNewRun: true, canRecover: true });
    expect(
      diagnoseFloorRecover({
        status: "needs_attention",
        error: MISMATCHED_CHECKPOINT_MESSAGE,
      }).action,
    ).toBe("new_run");
    expect(
      diagnoseFloorRecover({
        status: "needs_attention",
        error: INCOMPATIBLE_CHECKPOINT_MESSAGE,
      }).action,
    ).toBe("new_run");
  });

  test("damaged history that is not a missing Git repo starts a new run", () => {
    expect(
      diagnoseFloorRecover({
        status: "needs_attention",
        pendingDecisionId: "confirm_recovery",
        error: "Factory configuration is damaged. Confirm recovery before any product writes.",
        gitPresent: true,
      }),
    ).toMatchObject({ action: "new_run", considerNewRun: true, autoFixGit: false });
  });

  test("a detached running Factory resumes instead of silently restoring", () => {
    expect(
      diagnoseFloorRecover({
        status: "running",
        engineAttached: false,
      }),
    ).toMatchObject({
      action: "resume",
      canRecover: true,
      considerNewRun: false,
    });
  });

  test("a missing runnable receipt Recover retries the host check, not a finished Factory", () => {
    const plan = diagnoseFloorRecover({
      status: "needs_attention",
      error: "Delivery requires the runnable receipt",
      engineAttached: false,
    });
    expect(plan).toMatchObject({
      action: "retry",
      canRecover: true,
      considerNewRun: false,
    });
    expect(plan.lead).toMatch(/runnable receipt/i);
    expect(plan.lead).toMatch(/Output/i);
    expect(plan.lead).not.toMatch(/diagnoses this Floor/i);
  });

  test("a live attached Factory does not show Recover", () => {
    expect(
      diagnoseFloorRecover({
        status: "running",
        engineAttached: true,
      }),
    ).toMatchObject({
      action: "none",
      canRecover: false,
      lead: null,
    });
  });

  test("authentication Recover retries after sign-in and does not start a new run", () => {
    expect(
      diagnoseFloorRecover({
        status: "waiting_for_provider",
        providerCategory: "authentication",
        error: "The provider needs you to sign in again.",
      }),
    ).toMatchObject({
      action: "retry",
      considerNewRun: false,
      canRecover: true,
    });
  });

  test("a failed station Recover retries the checkpoint", () => {
    expect(
      diagnoseFloorRecover({
        status: "needs_attention",
        pendingDecisionId: "station_failed",
        error: "Maker failed.",
      }),
    ).toMatchObject({
      action: "retry",
      considerNewRun: false,
      canRecover: true,
    });
  });
});
