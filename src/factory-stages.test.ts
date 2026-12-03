import { describe, expect, test } from "vitest";
import {
  deriveFloorStage,
  FLOOR_STAGES,
  labelForFloorStage,
  productIsStartable,
  resolveFloorStage,
  stageIsReached,
} from "./factory-stages.shared";

describe("deriveFloorStage", () => {
  test("presents the stable floor stage as Agent Squad", () => {
    expect(labelForFloorStage("floor")).toBe("Agent Squad");
  });
  test("Floor is home before a run starts", () => {
    expect(deriveFloorStage(null)).toBe("floor");
  });

  test("keeps Start and Proven off the tab rail", () => {
    expect(FLOOR_STAGES).toEqual(["floor", "brief", "wiki", "verification", "output"]);
  });

  test("holds on Floor until the roster is accepted", () => {
    expect(
      deriveFloorStage({
        status: "forming",
        deliveryLabel: null,
        pendingDecision: { id: "accept_plan" },
      }),
    ).toBe("floor");
  });

  test("stays on Floor after the run starts", () => {
    expect(deriveFloorStage({ status: "running", deliveryLabel: null })).toBe("floor");
  });

  test("opens Verification for a knowledge-gap decision", () => {
    expect(
      deriveFloorStage({
        status: "running",
        plane: "verification",
        deliveryLabel: null,
        pendingDecision: { id: "accept_gap" },
      }),
    ).toBe("verification");
  });

  test("lands on Output when delivery is labeled", () => {
    expect(
      deriveFloorStage({
        status: "verified_with_gaps",
        deliveryLabel: "verified_with_gaps",
      }),
    ).toBe("output");
  });
});

describe("resolveFloorStage", () => {
  test("does not open Output before delivery", () => {
    expect(stageIsReached("floor", "output")).toBe(false);
    expect(resolveFloorStage("floor", "output")).toBe("floor");
  });

  test("opens Output during Floor once the tree has something to start", () => {
    const startable = {
      status: "needs_attention",
      deliveryLabel: null,
      runnable: {
        ready: false,
        crashed: false,
        startCommand: ["node", "server.mjs"],
      },
    };
    expect(productIsStartable(startable)).toBe(true);
    expect(stageIsReached("floor", "output", startable)).toBe(true);
    expect(resolveFloorStage("floor", "output", startable)).toBe("output");
    expect(deriveFloorStage(startable)).toBe("floor");
  });

  test("opens stopped Output for checkpoint restart even before an app was built", () => {
    const stopped = { status: "archived", deliveryLabel: null, runnable: null };
    expect(productIsStartable(stopped)).toBe(false);
    expect(stageIsReached("floor", "output", stopped)).toBe(true);
    expect(resolveFloorStage("floor", "output", stopped)).toBe("output");
  });

  test("does not treat a sealed prove miss as startable Output", () => {
    const failed = { status: "needs_attention", deliveryLabel: null, runnable: null };
    expect(productIsStartable(failed)).toBe(false);
    expect(stageIsReached("floor", "output", failed)).toBe(false);
  });

  test("opens Output during Floor once design or a crash-free prove exists", () => {
    const designed = {
      status: "running",
      deliveryLabel: null,
      receipts: { experience: true },
    };
    expect(stageIsReached("floor", "output")).toBe(false);
    expect(stageIsReached("floor", "output", designed)).toBe(true);
    expect(resolveFloorStage("floor", "output", designed)).toBe("output");
  });

  test("keeps Brief, Wiki, and Verification closed until a Factory exists", () => {
    expect(stageIsReached("floor", "brief")).toBe(false);
    expect(stageIsReached("floor", "wiki")).toBe(false);
    expect(stageIsReached("floor", "verification")).toBe(false);
    expect(resolveFloorStage("floor", "brief")).toBe("floor");
  });

  test("opens Brief during Floor for this Factory's numbers", () => {
    const running = { status: "running", deliveryLabel: null };
    expect(stageIsReached("floor", "brief", running)).toBe(true);
    expect(resolveFloorStage("floor", "brief", running)).toBe("brief");
  });

  test("opens Wiki during Floor for the recorded contracts", () => {
    const running = { status: "running", deliveryLabel: null };
    expect(stageIsReached("floor", "wiki", running)).toBe(true);
    expect(resolveFloorStage("floor", "wiki", running)).toBe("wiki");
  });

  test("opens Verification during Floor so maker/checker status is visible", () => {
    const running = { status: "running", deliveryLabel: null };
    expect(stageIsReached("floor", "verification", running)).toBe(true);
    expect(resolveFloorStage("floor", "verification", running)).toBe("verification");
  });

  test("does not land on Brief after a delivery label", () => {
    expect(
      deriveFloorStage({
        status: "verified_with_gaps",
        deliveryLabel: "verified_with_gaps",
      }),
    ).toBe("output");
  });

  test("keeps Verification reachable after Output instead of a Proven tab", () => {
    const delivered = {
      status: "verified_with_gaps",
      deliveryLabel: "verified_with_gaps",
    };
    expect(stageIsReached("output", "verification", delivered)).toBe(true);
    expect(resolveFloorStage("output", "verification", delivered)).toBe("verification");
  });
});
