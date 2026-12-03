import { describe, expect, test } from "vitest";
import { checkpointProgressRequiresNewFactory } from "./factory-checkpoint-progress.shared";
import { floorNextRunOffer, floorShowsOtherDecision } from "./factory-next-run.shared";
import { outputActionsFor } from "./factory-output-actions.shared";
import {
  acceptPlanCommand,
  replacementRunCommand,
  reviewLegacyIntentCommand,
} from "./factory-resume.shared";
import { diagnoseFloorRecover } from "./factory-recover.shared";
import { recoverPrimaryLabel, startFollowUps } from "./factory-start.shared";
import { archivedRestartDecision, legacyIntentReviewDecision } from "./governor/decisions.shared";
import { rebaseFactoryPoolToLive } from "./harness/factory-pool.shared";

const PARENT = { factoryId: "factory_parent", revision: 7 };
const COMPLETED_WORKERS = [
  { role: "governor", status: "started" },
  { role: "implementation", status: "completed" },
  { role: "checking", status: "completed" },
];

/**
 * One file for Restart, old-contract, and Continue. Click-through coverage lives in
 * factory-ui-resume.test.ts and factory-station-controls-ui.test.ts. Live sidebar
 * Running / Paused / Completed lives in the host app factory-occupancy tests. Gitless continue and
 * leftover Codex/Claude rebind live in factory-prepare, git-artifact, and
 * factory-pool tests. Old Factory, New Factory, and New PR start whether Git
 * is already open in factory-git-open.test.ts.
 */
describe("Factory Floor experience", () => {
  test("Restart retries the same checkpoint; it is not a new Factory", () => {
    const restart = acceptPlanCommand(PARENT);
    expect(restart).toEqual({
      id: "cmd_accept_plan_factory_parent_7",
      kind: "accept_plan",
      expectedRevision: 7,
    });
    expect(acceptPlanCommand(PARENT)).toEqual(restart);
    expect(restart.kind).not.toBe("continue_improving");
    expect(recoverPrimaryLabel("archived")).toBe("Restart");
    expect(archivedRestartDecision().options.map((option) => option.label)).toEqual([
      "Restart",
      "Start a new run",
      "Leave stopped",
    ]);
    expect(outputActionsFor("archived")).toEqual(["continue_factory", "start_new_run"]);
  });

  test("Start a new run leaves the checkpoint empty until a goal is sent", () => {
    expect(startFollowUps("")).toEqual([]);
    expect(startFollowUps("   ")).toEqual([]);
    expect(
      archivedRestartDecision().options.find((option) => option.id === "new_run")?.tradeoff,
    ).toBe("Enter a different goal. This checkpoint stays.");
  });

  test("old-contract Simple apps offer Review and continue, not Retry", () => {
    const review = reviewLegacyIntentCommand(PARENT);
    expect(review).toEqual({
      id: "cmd_review_legacy_intent_factory_parent_7",
      kind: "review_legacy_intent",
      expectedRevision: 7,
    });
    expect(legacyIntentReviewDecision().options.map((option) => option.id)).toEqual([
      "review_legacy_intent",
      "stop",
    ]);
    expect(legacyIntentReviewDecision().options.map((option) => option.id)).not.toContain("retry");
  });

  test("Continue improving a delivered or gapped run is a linked child of the same parent", () => {
    const continueImproving = replacementRunCommand(PARENT);
    expect(continueImproving).toEqual({
      id: "cmd_continue_improving_factory_parent_7",
      kind: "continue_improving",
      expectedRevision: 7,
    });
    expect(outputActionsFor("verified")).toEqual(["continue_improving", "start_new_run"]);
    expect(outputActionsFor("verified_with_gaps")).toEqual(["continue_improving", "start_new_run"]);
    expect(
      floorNextRunOffer({
        status: "verified_with_gaps",
        deliveryLabel: "verified_with_gaps",
        tasks: COMPLETED_WORKERS,
      }),
    ).toMatchObject({ show: true, continueImproving: true });
  });

  test("unreadable or mismatched progress cannot Restart", () => {
    expect(checkpointProgressRequiresNewFactory({ code: "checkpoint_unreadable" })).toBe(true);
    expect(checkpointProgressRequiresNewFactory({ code: "checkpoint_mismatch" })).toBe(true);
    expect(checkpointProgressRequiresNewFactory({ code: "waiting_for_provider" })).toBe(false);
    expect(replacementRunCommand(PARENT).kind).toBe("continue_improving");
  });

  test("a finished Floor does not stack Retry on Start a new run", () => {
    expect(
      floorShowsOtherDecision({
        decisionId: "station_failed",
        stage: "floor",
        replacingCheckpoint: false,
        nextRunOfferShow: true,
      }),
    ).toBe(false);
    expect(
      floorNextRunOffer({
        status: "needs_attention",
        deliveryLabel: null,
        tasks: COMPLETED_WORKERS,
        pendingDecisionId: "archived_restart",
      }),
    ).toMatchObject({ show: false, continueImproving: false });
  });

  test("Continue after a Codex or Claude upgrade spins the live ranked models", () => {
    expect(
      rebaseFactoryPoolToLive(
        ["codex/gpt-5.4", "claude/opus"],
        ["codex/gpt-5.4", "codex/gpt-5.5", "claude/opus", "claude/claude-opus-5"],
      ),
    ).toEqual(["codex/gpt-5.5", "codex/gpt-5.4", "claude/claude-opus-5", "claude/opus"]);
  });

  test("Recover auto-fixes Git and retries quota instead of asking the user to init Git", () => {
    expect(
      diagnoseFloorRecover({
        status: "needs_attention",
        pendingDecisionId: "confirm_recovery",
        error: "this folder does not have git initialized",
        gitPresent: false,
      }),
    ).toMatchObject({ action: "retry", autoFixGit: true, canRecover: true });
    expect(
      diagnoseFloorRecover({
        status: "waiting_for_provider",
        error: "quota exceeded 429",
        providerCategory: "quota",
      }).considerNewRun,
    ).toBe(true);
  });
});
