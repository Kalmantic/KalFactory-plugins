import { describe, expect, test } from "vitest";
import { healFailedStationPresentation } from "./factory-self-heal.shared";

describe("healFailedStationPresentation", () => {
  test("seals Retry when a writer failed under a running ledger with no decision", () => {
    const healed = healFailedStationPresentation({
      status: "running",
      overlay: {
        factoryId: "factory_demo",
        tasks: [
          { id: "station_maker", status: "failed", dependsOn: [] },
          { id: "station_checker", status: "canceled", dependsOn: ["station_maker"] },
        ],
        pendingDecision: null,
        error: null,
      },
    });
    expect(healed.healed).toBe(true);
    expect(healed.status).toBe("needs_attention");
    expect(healed.overlay.pendingDecision?.id).toBe("station_failed");
    expect(healed.overlay.pendingDecision?.options.map((option) => option.id)).toEqual([
      "retry",
      "stop",
    ]);
    expect(healed.overlay.error).toContain("station_maker");
  });

  test("keeps an existing station_failed decision and only flips running to needs_attention", () => {
    const healed = healFailedStationPresentation({
      status: "running",
      overlay: {
        tasks: [{ id: "station_maker", status: "failed", dependsOn: [] }],
        error: "Transport closed",
        pendingDecision: {
          id: "station_failed",
          question: "Transport closed",
          whyNow: "Retry",
          options: [
            { id: "retry", label: "Retry", tradeoff: "x" },
            { id: "stop", label: "Stop", tradeoff: "y" },
          ],
          recommendation: "retry",
          allowsFreeText: true,
        },
      },
    });
    expect(healed.status).toBe("needs_attention");
    expect(healed.overlay.pendingDecision?.question).toBe("Transport closed");
  });

  test("keeps a quota stall on Floor when the Checker is the failed station", () => {
    const overlay = {
      tasks: [
        { id: "station_maker", status: "completed" as const, dependsOn: [] },
        { id: "station_checker", status: "failed" as const, dependsOn: ["station_maker"] },
      ],
      error: "Provider usage limit reached.",
      pendingDecision: {
        id: "waiting_for_provider",
        question: "Provider usage limit reached.",
        whyNow: "This Factory did not change your provider account.",
        options: [
          { id: "retry", label: "Retry", tradeoff: "x" },
          { id: "stop", label: "Stop", tradeoff: "y" },
        ],
        recommendation: "retry" as const,
        allowsFreeText: true as const,
      },
    };
    expect(
      healFailedStationPresentation({
        status: "waiting_for_provider",
        overlay,
      }),
    ).toMatchObject({ healed: false, status: "waiting_for_provider" });
    expect(
      healFailedStationPresentation({
        status: "needs_attention",
        overlay,
      }),
    ).toMatchObject({ healed: true, status: "waiting_for_provider" });
  });

  test("does not invent a decision when no product station failed", () => {
    const healed = healFailedStationPresentation({
      status: "running",
      overlay: {
        tasks: [{ id: "station_maker", status: "completed", dependsOn: [] }],
        pendingDecision: null,
        error: null,
      },
    });
    expect(healed.healed).toBe(false);
    expect(healed.status).toBe("running");
    expect(healed.overlay.pendingDecision).toBeNull();
  });
});
