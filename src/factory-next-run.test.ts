import { describe, expect, test } from "vitest";
import { MISSING_RUNNABLE_RECEIPT } from "./factory-host-check-eligibility.shared";
import {
  floorNextRunCopy,
  floorNextRunOffer,
  floorShowsOtherDecision,
  floorShowsSavedFactoryPicker,
} from "./factory-next-run.shared";

function workers(status: string) {
  return [
    { role: "governor", status: "started" },
    { role: "implementation", status },
    { role: "checking", status },
  ];
}

const hidden = { show: false, continueImproving: false, title: "", body: "" };
const blockedCopy = floorNextRunCopy({ delivered: false });
const doneCopy = floorNextRunCopy({ delivered: true });

describe("floorNextRunOffer", () => {
  test("waits while worker stations are still open", () => {
    expect(
      floorNextRunOffer({
        status: "running",
        deliveryLabel: null,
        tasks: workers("started"),
      }),
    ).toEqual(hidden);
  });

  test("pushes a new run after every worker station completes without calling delivery done", () => {
    expect(
      floorNextRunOffer({
        status: "running",
        deliveryLabel: null,
        tasks: workers("completed"),
      }),
    ).toEqual({ show: true, continueImproving: false, ...blockedCopy });
    expect(blockedCopy.title).not.toMatch(/This Factory is done/i);
  });

  test("a missing runnable receipt names the host check, not a finished Factory", () => {
    const offer = floorNextRunOffer({
      status: "needs_attention",
      deliveryLabel: null,
      tasks: workers("completed"),
      error: MISSING_RUNNABLE_RECEIPT,
    });
    expect(offer.show).toBe(true);
    expect(offer.continueImproving).toBe(false);
    expect(offer.title).toBe("Stations finished. Delivery is not done.");
    expect(offer.body).toMatch(/runnable receipt/i);
    expect(offer.body).toMatch(/Output/i);
    expect(offer.title).not.toMatch(/This Factory is done/i);
  });

  test("offers Continue improving only after delivery", () => {
    expect(
      floorNextRunOffer({
        status: "verified",
        deliveryLabel: "verified",
        tasks: workers("completed"),
      }),
    ).toEqual({ show: true, continueImproving: true, ...doneCopy });
  });

  test("a completed run with a station retry still offers Start a new run", () => {
    expect(
      floorNextRunOffer({
        status: "needs_attention",
        deliveryLabel: null,
        tasks: workers("completed"),
        pendingDecisionId: "station_failed",
      }),
    ).toEqual({ show: true, continueImproving: false, ...blockedCopy });
  });

  test("does not stack Retry on a finished Floor that already offers a new run", () => {
    expect(
      floorShowsOtherDecision({
        decisionId: "station_failed",
        stage: "floor",
        replacingCheckpoint: false,
        nextRunOfferShow: true,
      }),
    ).toBe(false);
    expect(
      floorShowsOtherDecision({
        decisionId: "station_failed",
        stage: "floor",
        replacingCheckpoint: false,
        nextRunOfferShow: false,
      }),
    ).toBe(true);
  });

  test("offers Choose a saved Factory when another saved Factory can be adopted", () => {
    expect(
      floorShowsSavedFactoryPicker({
        started: true,
        status: "verified_with_gaps",
        hasAdoptRevision: true,
        hasOtherSavedRuns: false,
      }),
    ).toBe(true);
    expect(
      floorShowsSavedFactoryPicker({
        started: true,
        status: "running",
        hasAdoptRevision: true,
        hasOtherSavedRuns: true,
      }),
    ).toBe(false);
    expect(
      floorShowsSavedFactoryPicker({
        started: true,
        status: "needs_attention",
        hasAdoptRevision: false,
        hasOtherSavedRuns: false,
      }),
    ).toBe(false);
    expect(
      floorShowsSavedFactoryPicker({
        started: true,
        status: "needs_attention",
        hasAdoptRevision: false,
        hasOtherSavedRuns: true,
      }),
    ).toBe(true);
  });

  test("defers to the stopped overlay and exhausted-review bars", () => {
    expect(
      floorNextRunOffer({
        status: "archived",
        tasks: workers("completed"),
        pendingDecisionId: "archived_restart",
      }),
    ).toEqual(hidden);
    expect(
      floorNextRunOffer({
        status: "needs_attention",
        tasks: workers("completed"),
        pendingDecisionId: "review_exhausted",
      }),
    ).toEqual(hidden);
  });
});
