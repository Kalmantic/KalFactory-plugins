import { describe, expect, test } from "vitest";
import {
  archivedRestartDecision,
  managedPiRecoveryDecision,
  stationFailedDecision,
  waitingForProviderDecision,
} from "./governor/decisions.shared";
import { DecisionRequestSchema } from "./contracts.shared";
import { factoryRunControls } from "./factory-lifecycle.shared";
import { floorNextRunOffer, floorShowsOtherDecision } from "./factory-next-run.shared";
import {
  floorActionStripActions,
  floorActionStripOwnsDiagnostics,
  floorActionStripPresentation,
  floorActionStripStatus,
  floorStripFailedStationLabel,
  isFloorActionStrip,
  isFloorStoppedStrip,
} from "./factory-stopped-strip.shared";

describe("FloorActionStrip pathways A+B", () => {
  test("uncertain Pi work offers diagnostics only, never Retry or Restart", () => {
    const detail = "The previous Pi process cannot be proven stopped. Manual recovery is required.";
    const decision = managedPiRecoveryDecision(detail);
    expect(DecisionRequestSchema.parse(decision)).toEqual(decision);
    expect(decision.question).toBe(detail);
    expect(decision.whyNow).toMatch(/retained the workspace/i);
    expect(isFloorActionStrip(decision.id)).toBe(true);
    expect(floorActionStripStatus(decision)).toBe("Pi work retained · Manual recovery required");
    expect(floorActionStripActions(decision)).toEqual([
      { kind: "diagnostics", label: "Export diagnostics", tone: "diagnostics" },
    ]);
    const controls = factoryRunControls({
      status: "needs_attention",
      pendingDecisionId: decision.id,
      activityRevision: 1,
      controls: [],
    });
    expect(controls.canRecover).toBe(false);
    expect(controls.canResume).toBe(false);
    expect(controls.canStop).toBe(false);
    expect(
      floorNextRunOffer({
        status: "needs_attention",
        pendingDecisionId: decision.id,
        tasks: [{ role: "implementation", status: "completed" }],
      }).show,
    ).toBe(false);
    expect(
      floorShowsOtherDecision({
        decisionId: decision.id,
        stage: "watch",
        replacingCheckpoint: false,
        nextRunOfferShow: false,
      }),
    ).toBe(true);
    expect(
      stationFailedDecision("ordinary failure").options.some((option) => option.id === "retry"),
    ).toBe(true);
  });
  test("A archived_restart and B waiting_for_provider both use the strip", () => {
    expect(isFloorActionStrip("archived_restart")).toBe(true);
    expect(isFloorActionStrip("waiting_for_provider")).toBe(true);
    expect(isFloorStoppedStrip("archived_restart")).toBe(true);
    expect(isFloorStoppedStrip("waiting_for_provider")).toBe(false);
    expect(isFloorActionStrip("accept_plan")).toBe(false);
    expect(floorActionStripOwnsDiagnostics("waiting_for_provider")).toBe(true);
  });

  test("A status and buttons: Restart / new run / leave / diagnostics", () => {
    const decision = archivedRestartDecision();
    expect(floorActionStripStatus(decision)).toBe("Factory stopped · Restart to continue");
    expect(floorActionStripActions(decision)).toEqual([
      { kind: "decision", optionId: "retry", label: "Restart", tone: "resume" },
      { kind: "decision", optionId: "new_run", label: "Start a new run", tone: "recover" },
      { kind: "decision", optionId: "stop", label: "Leave stopped", tone: "leave" },
      { kind: "diagnostics", label: "Run diagnostics", tone: "diagnostics" },
    ]);
  });

  test("B status names Checker and buttons are Retry / Stop / diagnostics", () => {
    const decision = waitingForProviderDecision({
      category: "unknown",
      detail: "The provider could not complete this station.",
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    expect(floorActionStripStatus(decision, { failedStationLabel: "Checker" })).toBe(
      "Checker waiting · Provider could not finish · Retry against live pool",
    );
    expect(floorActionStripActions(decision)).toEqual([
      { kind: "decision", optionId: "retry", label: "Retry", tone: "resume" },
      { kind: "decision", optionId: "stop", label: "Stop", tone: "stop" },
      { kind: "diagnostics", label: "Run diagnostics", tone: "diagnostics" },
    ]);
  });

  test("partial checkpoint keeps Retry checkpoint label", () => {
    const decision = archivedRestartDecision({ partialWorkRetained: true });
    expect(floorActionStripStatus(decision)).toBe(
      "Partial work retained · Retry checkpoint to continue",
    );
  });

  test("two-line provider presentation names the station without inventing an outage", () => {
    const decision = waitingForProviderDecision({
      category: "quota",
      detail: "Usage exceeded",
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    expect(floorActionStripPresentation(decision, { failedStationLabel: " Creator Kai " })).toEqual(
      {
        title: "Creator Kai is waiting for a provider",
        detail: "Provider usage limit reached. Retry checks the available provider pool.",
      },
    );
    expect(floorActionStripPresentation(decision).detail).not.toMatch(
      /unavailable|resolved|switched/,
    );
    expect(floorActionStripStatus(decision, { failedStationLabel: "Creator Kai" })).toBe(
      "Creator Kai waiting · Provider usage limit reached · Retry against live pool",
    );
  });

  test("provider cause preserves service, authentication, permission, and unknown distinctions", () => {
    for (const [category, cause] of [
      ["service", "Provider service is unavailable"],
      ["authentication", "The selected provider needs authentication"],
      ["permission", "The provider needs an approval or permission"],
      ["model_unavailable", "The selected model is not available for this provider account"],
      ["unknown", "Provider could not finish"],
    ] as const) {
      const decision = waitingForProviderDecision({
        category,
        detail: "Diagnostic detail",
        retryAt: null,
        retryHint: null,
        attempts: [],
      });
      expect(floorActionStripPresentation(decision, { failedStationLabel: " " })).toEqual({
        title: "Station is waiting for a provider",
        detail: `${cause}. Retry checks the available provider pool.`,
      });
    }
  });

  test("provider copy offers retry only when the decision offers it", () => {
    const decision = waitingForProviderDecision();
    const presentation = floorActionStripPresentation({
      ...decision,
      question: "A provider could not complete this station.",
      options: decision.options.filter((option) => option.id !== "retry"),
    });
    expect(presentation.detail).toBe("Provider could not finish.");
  });

  test("archived presentation distinguishes restart from unverified partial checkpoint work", () => {
    expect(floorActionStripPresentation(archivedRestartDecision())).toEqual({
      title: "Factory stopped",
      detail: "Restart from the last checkpoint, or start a new run.",
    });
    expect(
      floorActionStripPresentation(archivedRestartDecision({ partialWorkRetained: true })),
    ).toEqual({
      title: "Partial work retained",
      detail: "Retry checkpoint before restarting; partial work is not verified.",
    });
  });

  test("archive copy never offers a missing restart or new-run action", () => {
    const decision = archivedRestartDecision();
    expect(floorActionStripPresentation({ ...decision, options: [] }).detail).toBe(
      "The Factory remains stopped.",
    );
    expect(
      floorActionStripPresentation({
        ...decision,
        options: decision.options.filter((option) => option.id === "new_run"),
      }).detail,
    ).toBe("Start a new run for a different goal; this checkpoint stays.");
    expect(
      floorActionStripPresentation({
        ...decision,
        options: decision.options.filter((option) => option.id === "retry"),
      }).detail,
    ).toBe("Restart from the last checkpoint.");
  });

  test("unsupported decisions retain their supplied question and explanation", () => {
    const decision = {
      ...archivedRestartDecision(),
      id: "custom_attention",
      question: "Review the scope",
      whyNow: "A decision is needed",
    };
    expect(floorActionStripPresentation(decision)).toEqual({
      title: "Review the scope",
      detail: "A decision is needed",
    });
  });

  test("failed station label prefers Checker from maker-checker overlay", () => {
    expect(
      floorStripFailedStationLabel({
        overlayTasks: [{ id: "station_checker", status: "failed" }],
        watchTasks: [{ id: "station_checker", role: "checking", status: "failed" }],
      }),
    ).toBe("Checker");
  });

  test("failed Discovery outranks a waiting Governor regardless of Watch order", () => {
    expect(
      floorStripFailedStationLabel({
        watchTasks: [
          { id: "station_governor", role: "governor", label: "PM Maya", status: "waiting" },
          { id: "station_discovery", role: "discovery", label: "Product Sam", status: "failed" },
        ],
      }),
    ).toBe("Discovery");
  });

  test("a waiting Governor is the fallback when no worker has stalled", () => {
    expect(
      floorStripFailedStationLabel({
        watchTasks: [
          { id: "station_governor", role: "governor", label: "PM Maya", status: "waiting" },
          { id: "station_discovery", role: "discovery", label: "Discovery", status: "completed" },
        ],
      }),
    ).toBe("Governor");
  });

  test("a waiting worker outranks a failed Governor", () => {
    expect(
      floorStripFailedStationLabel({
        watchTasks: [
          { id: "station_governor", role: "governor", label: "PM Maya", status: "failed" },
          { id: "station_design", role: "design", label: "Design", status: "waiting" },
        ],
      }),
    ).toBe("Design");
  });

  test("overlay failure outranks a stale Watch Governor status", () => {
    expect(
      floorStripFailedStationLabel({
        overlayTasks: [{ id: "station_discovery", status: "failed" }],
        watchTasks: [
          { id: "station_governor", role: "governor", label: "PM Maya", status: "waiting" },
          { id: "station_discovery", role: "discovery", label: "Discovery", status: "started" },
        ],
      }),
    ).toBe("Discovery");
  });

  test("overlay-only failed Discovery can be named before Watch catches up", () => {
    expect(
      floorStripFailedStationLabel({
        overlayTasks: [{ id: "station_discovery", status: "failed" }],
        watchTasks: [
          { id: "station_governor", role: "governor", label: "PM Maya", status: "waiting" },
        ],
      }),
    ).toBe("Discovery");
  });

  test("overlay status is authoritative when the same Watch task disagrees", () => {
    expect(
      floorStripFailedStationLabel({
        overlayTasks: [{ id: "station_discovery", status: "completed" }],
        watchTasks: [
          { id: "station_discovery", role: "discovery", label: "Discovery", status: "failed" },
          { id: "station_governor", role: "governor", label: "Governor", status: "waiting" },
        ],
      }),
    ).toBe("Governor");
  });

  test("uses the Watch label for a custom role", () => {
    expect(
      floorStripFailedStationLabel({
        watchTasks: [
          { id: "station_audit", role: "audit", label: "Security Audit", status: "failed" },
        ],
      }),
    ).toBe("Security Audit");
  });

  test("ties retain task order and a failed worker outranks a waiting worker", () => {
    expect(
      floorStripFailedStationLabel({
        watchTasks: [
          { id: "station_research", role: "research", label: "Research", status: "waiting" },
          { id: "station_design", role: "design", label: "Design", status: "failed" },
          { id: "station_audit", role: "audit", label: "Audit", status: "failed" },
        ],
      }),
    ).toBe("Design");
  });
});
