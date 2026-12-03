import { describe, expect, test } from "vitest";
import type { FactoryStationControlState } from "./factory-station-control.shared";
import {
  alternativeStationProviders,
  createStationControlCommandIdAllocator,
  nextStationControlCommandId,
  overlayAllowsFailedProviderSwitch,
  providerSwitchCollapsesIndependentReview,
  stationControlPresentation,
  stationControlInFlightKey,
  stationControlsScope,
} from "./factory-station-controls-view.shared";

const running: FactoryStationControlState = {
  stationId: "station_maker",
  generation: 4,
  status: "started",
  controlState: null,
  pauseError: null,
  provider: "claude/opus",
};

describe("stationControlPresentation", () => {
  test("allows pause and steer only for a current running station", () => {
    expect(stationControlPresentation(running, 12)).toMatchObject({
      available: true,
      canPause: true,
      canSteer: true,
      canResume: false,
      canSwitchProvider: false,
    });
  });

  test("does not claim paused while the runtime is settling sibling work", () => {
    expect(stationControlPresentation({ ...running, controlState: "pausing" }, 12)).toEqual({
      available: true,
      canPause: false,
      canResume: false,
      canSteer: false,
      canSwitchProvider: false,
      statusMessage: "Pausing this station pauses new dispatch while active siblings settle.",
    });
  });

  test("allows paused guidance, resume, and provider switching only after runtime confirmation", () => {
    expect(stationControlPresentation({ ...running, controlState: "paused" }, 12)).toMatchObject({
      available: true,
      canPause: false,
      canResume: true,
      canSteer: true,
      canSwitchProvider: true,
    });
  });

  test("allows a queued station to pause before it starts", () => {
    expect(stationControlPresentation({ ...running, status: "queued" }, 12)).toMatchObject({
      canPause: true,
      canSteer: false,
    });
  });

  test("offers only provider switching for failed work before an explicit Factory Retry", () => {
    expect(stationControlPresentation({ ...running, status: "failed" }, 12)).toEqual({
      available: true,
      canPause: false,
      canResume: false,
      canSteer: false,
      canSwitchProvider: true,
      statusMessage:
        "This station failed. Factory selects another eligible provider when one remains.",
    });
  });

  test("keeps failed-station provider switch after the engine session settles", () => {
    expect(overlayAllowsFailedProviderSwitch("waiting_for_provider")).toBe(true);
    expect(overlayAllowsFailedProviderSwitch("needs_attention")).toBe(true);
    expect(overlayAllowsFailedProviderSwitch("running")).toBe(false);
    expect(overlayAllowsFailedProviderSwitch("archived")).toBe(false);
    expect(
      alternativeStationProviders(
        ["claude/claude-opus-4-6", "claude/claude-fable-5", "claude/claude-haiku-4-5"],
        "claude/claude-opus-4-6",
      ),
    ).toEqual(["claude/claude-fable-5", "claude/claude-haiku-4-5"]);
  });

  test("same-provider model switches keep independent review", () => {
    expect(
      providerSwitchCollapsesIndependentReview({
        resolvedAssurance: "independent",
        currentProvider: "claude/claude-opus-4-6",
        nextProvider: "claude/claude-fable-5",
        nextIndependenceClass: "anthropic-claude",
        counterpartClasses: ["anthropic-claude"],
      }),
    ).toBe("ok");
    expect(
      providerSwitchCollapsesIndependentReview({
        resolvedAssurance: "independent",
        currentProvider: "claude/claude-opus-4-6",
        nextProvider: "codex/gpt-5.4",
        nextIndependenceClass: "openai-codex",
        counterpartClasses: ["openai-codex"],
      }),
    ).toBe("conflict");
  });

  test("hides controls without an exact activity revision or for finished work", () => {
    expect(stationControlPresentation(running, undefined).available).toBe(false);
    expect(stationControlPresentation({ ...running, status: "completed" }, 12).available).toBe(
      false,
    );
  });

  test("keys in-flight commands by scope, station, and generation with remount-safe command ids", () => {
    const scope = stationControlsScope({
      cwd: "/tmp/project",
      workspaceId: "wks_one",
      factoryId: "factory_one",
      activityRevision: 12,
    })!;
    expect(stationControlInFlightKey(scope, "station_maker", 1)).not.toBe(
      stationControlInFlightKey(scope, "station_maker", 2),
    );
    expect(nextStationControlCommandId({ kind: "pause", stationId: "station_maker" })).not.toBe(
      nextStationControlCommandId({ kind: "pause", stationId: "station_maker" }),
    );
    expect(
      createStationControlCommandIdAllocator("session_one")({
        kind: "pause",
        stationId: "station_maker",
      }),
    ).not.toBe(
      createStationControlCommandIdAllocator("session_two")({
        kind: "pause",
        stationId: "station_maker",
      }),
    );
  });
});
