import { describe, expect, test } from "vitest";
import {
  floorComposerAction,
  floorComposerSlot,
  shouldBindFactoryFloorStartComposer,
} from "./factory-composer.shared";
import { factoryRunControls } from "./factory-lifecycle.shared";
import { floorShowsOtherDecision } from "./factory-next-run.shared";
import {
  floorActionStripActions,
  floorActionStripOwnsDiagnostics,
  floorActionStripStatus,
  floorStripFailedStationLabel,
  isFloorActionStrip,
} from "./factory-stopped-strip.shared";
import { archivedRestartDecision, waitingForProviderDecision } from "./governor/decisions.shared";
import {
  displayNameForTask,
  watchHeaderPresentation,
  watchLead,
  watchTaskPresentation,
  type WatchTask,
} from "./projections/watch-squads.shared";
import { buildFactoryDiagnosticsFailureSummary } from "./factory-diagnostics-package.shared";

/**
 * Locks live Floor bugs raised for 1.2.9–1.2.11 so they cannot return:
 * Stop→Governor restart, FightAging provider stall chrome, decision echo,
 * empty-composer stop, and diagnostics thinness on provider stall.
 */
describe("Floor bug regressions", () => {
  test("after Stop, toolbar Resume is gone so archived Resume cannot restart the Governor", () => {
    const controls = factoryRunControls({
      status: "archived",
      engineAttached: false,
      activityRevision: 4,
      controls: [],
      pendingDecisionId: "archived_restart",
    });
    expect(controls.canResume).toBe(false);
    expect(controls.canRecover).toBe(false);
    expect(isFloorActionStrip("archived_restart")).toBe(true);
    expect(
      floorActionStripActions(archivedRestartDecision()).map((a) =>
        a.kind === "decision" ? a.optionId : a.kind,
      ),
    ).toEqual(["retry", "new_run", "stop", "diagnostics"]);
  });

  test("FightAging-class provider stall uses strip Retry/Stop/Diagnostics, not Recover echo", () => {
    const decision = waitingForProviderDecision({
      category: "unknown",
      detail: "The provider could not complete this station.",
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    expect(isFloorActionStrip(decision.id)).toBe(true);
    expect(floorActionStripOwnsDiagnostics(decision.id)).toBe(true);
    expect(floorActionStripStatus(decision, { failedStationLabel: "Checker" })).toBe(
      "Checker waiting · Provider could not finish · Retry against live pool",
    );
    expect(
      floorActionStripActions(decision).map((action) =>
        action.kind === "decision" ? `${action.label}:${action.tone}` : action.label,
      ),
    ).toEqual(["Retry:resume", "Stop:stop", "Run diagnostics"]);
    expect(
      factoryRunControls({
        status: "waiting_for_provider",
        engineAttached: false,
        activityRevision: 16,
        controls: [],
        pendingDecisionId: "waiting_for_provider",
        error: decision.question,
      }),
    ).toMatchObject({
      canStop: false,
      canRecover: false,
      canResume: false,
      recoverLead: null,
    });
  });

  test("strip names Checker from failed overlay/watch tasks (FightAging zip shape)", () => {
    expect(
      floorStripFailedStationLabel({
        overlayTasks: [
          { id: "station_maker", status: "completed" },
          { id: "station_checker", status: "failed" },
        ],
        watchTasks: [
          { id: "station_maker", role: "implementation", status: "completed" },
          {
            id: "station_checker",
            role: "checking",
            name: "Chrome Extension Checker",
            status: "failed",
          },
        ],
      }),
    ).toBe("Checker");
  });

  test("Watch lead never echoes strip decisions (no triple Restart/Retry copy)", () => {
    const loop =
      "PM Maya governs. Creators write. Reviewers check. Below the quality bar, work goes back to the creator.";
    expect(
      watchLead(false, {
        id: "archived_restart",
        question: "This Factory was stopped. Restart from the last checkpoint?",
        whyNow: "Stop archived the agents.",
      }),
    ).toBe(loop);
    expect(
      watchLead(false, {
        id: "waiting_for_provider",
        question: "A provider could not complete this station.",
        whyNow: "Retry against the live provider pool.",
      }),
    ).toBe(loop);
  });

  test("an old detached Floor has one Resume owner and consistent seat names", () => {
    const governor: WatchTask = {
      id: "station_governor",
      role: "governor",
      label: "Governor",
      status: "started",
      dependsOn: [],
      agentActivity: "running",
    };
    const product: WatchTask = {
      id: "station_product",
      role: "discovery",
      label: "Product Sam",
      status: "started",
      dependsOn: [],
      agentActivity: "running",
    };
    const tasks = [governor, product];

    expect(
      factoryRunControls({
        status: "running",
        engineAttached: false,
        activityRevision: 3,
        controls: [],
      }),
    ).toMatchObject({
      canResume: true,
      resumeLabel: "Resume Factory",
      canStop: true,
      canRecover: false,
      detachedLead:
        "Workers are not attached. Resume to continue this Factory, or Stop to release it.",
    });
    expect(watchHeaderPresentation(tasks, false, null, false)).toEqual({
      count: 0,
      label: "0 of 1 stations done · detached",
      live: false,
    });
    expect(watchTaskPresentation(product, false, false, false)).toEqual({
      statusLabel: "detached",
      footerLabel: "not attached",
      live: false,
    });
    expect(displayNameForTask(governor)).toBe("PM Maya");
  });

  test("ApprovalBar still shows for non-strip decisions; strip pathways still show as other decisions", () => {
    expect(
      floorShowsOtherDecision({
        decisionId: "archived_restart",
        stage: "floor",
        replacingCheckpoint: false,
        nextRunOfferShow: false,
      }),
    ).toBe(true);
    expect(
      floorShowsOtherDecision({
        decisionId: "waiting_for_provider",
        stage: "floor",
        replacingCheckpoint: false,
        nextRunOfferShow: false,
      }),
    ).toBe(true);
    expect(
      floorShowsOtherDecision({
        decisionId: "accept_plan",
        stage: "floor",
        replacingCheckpoint: false,
        nextRunOfferShow: false,
      }),
    ).toBe(false);
    expect(isFloorActionStrip("station_failed")).toBe(false);
  });

  test("empty composer never stops or archives — empty box is idle, not Stop", () => {
    expect(floorComposerAction({ status: "running", text: "", canSteer: true })).toMatchObject({
      kind: "idle",
      submitEnabled: false,
    });
    expect(floorComposerAction({ status: "archived", text: "" })).toMatchObject({
      kind: "idle",
      submitEnabled: false,
    });
    expect(floorComposerAction({ status: null, text: "" })).toMatchObject({
      kind: "idle",
      submitEnabled: false,
    });
  });

  test("after Stop / provider stall, composer stays on host bind slots that own Send", () => {
    expect(floorComposerSlot("archived")).toBe("new-run");
    expect(shouldBindFactoryFloorStartComposer("new-run")).toBe(true);
    expect(floorComposerSlot("waiting_for_provider")).toBe("steer");
    expect(shouldBindFactoryFloorStartComposer("steer", { hasSteerAgent: false })).toBe(true);
    expect(shouldBindFactoryFloorStartComposer("steer", { hasSteerAgent: true })).toBe(false);
  });

  test("failure-summary records pendingDecision, failed station, and stall category", () => {
    const summary = buildFactoryDiagnosticsFailureSummary({
      collectedAt: "2026-09-17T10:40:36.078Z",
      factoryId: "factory_9a24cd4bac74a205538c2d9a",
      cwdName: "FightAging",
      chromeBinary: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      overlay: {
        error: "A provider could not complete this station.",
        pendingDecision: {
          id: "waiting_for_provider",
          question: "A provider could not complete this station.",
        },
        tasks: [
          { id: "station_maker", status: "completed" },
          { id: "station_checker", status: "failed" },
        ],
      },
      snapshot: {
        status: "waiting_for_provider",
        watch: {
          tasks: [
            { id: "station_maker", role: "implementation", status: "completed" },
            { id: "station_checker", role: "checking", status: "failed" },
          ],
        },
      },
      hostReceipts: [],
    });
    expect(summary.pendingDecisionId).toBe("waiting_for_provider");
    expect(summary.failedStations).toEqual([
      { id: "station_checker", role: "checking", status: "failed" },
    ]);
    expect(summary.improvementHints).toEqual(
      expect.arrayContaining([
        expect.stringContaining("waiting_for_provider"),
        expect.stringContaining("station_checker"),
      ]),
    );
  });
});
