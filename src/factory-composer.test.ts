import { describe, expect, test } from "vitest";
import {
  deliveredRunResumeAfterComposerSend,
  floorComposerAction,
  floorComposerSlot,
  floorSteerSubmitKind,
  shouldBindFactoryFloorStartComposer,
  shouldLeaveDeliveredRunOnComposerSend,
} from "./factory-composer.shared";

describe("floorComposerSlot", () => {
  test("picks start, steer, or new-run from Factory status", () => {
    expect(floorComposerSlot(null)).toBe("start");
    expect(floorComposerSlot("running")).toBe("steer");
    expect(floorComposerSlot("waiting_for_provider")).toBe("steer");
    expect(floorComposerSlot("verified")).toBe("new-run");
    expect(floorComposerSlot("failed")).toBe("new-run");
    expect(floorComposerSlot("archived")).toBe("new-run");
    expect(floorComposerSlot("running", { workerStationsComplete: true })).toBe("new-run");
  });
});

describe("shouldBindFactoryFloorStartComposer", () => {
  test("binds the host composer for start, after delivery, and live steer until a station agent exists", () => {
    expect(shouldBindFactoryFloorStartComposer("start")).toBe(true);
    expect(shouldBindFactoryFloorStartComposer("new-run")).toBe(true);
    expect(shouldBindFactoryFloorStartComposer("steer")).toBe(true);
    expect(shouldBindFactoryFloorStartComposer("steer", { hasSteerAgent: false })).toBe(true);
    expect(shouldBindFactoryFloorStartComposer("steer", { hasSteerAgent: true })).toBe(false);
  });

  test("retains the plugin binding during manual recovery even when a station agent exists", () => {
    expect(
      shouldBindFactoryFloorStartComposer("steer", {
        hasSteerAgent: true,
        requiresManualRecovery: true,
      }),
    ).toBe(true);
    expect(
      shouldBindFactoryFloorStartComposer("steer", {
        hasSteerAgent: true,
        requiresManualRecovery: false,
      }),
    ).toBe(false);
  });
});

describe("shouldLeaveDeliveredRunOnComposerSend", () => {
  test("leaves Output after delivery so the start thread can show the new goal", () => {
    expect(shouldLeaveDeliveredRunOnComposerSend("new-run")).toBe(true);
    expect(shouldLeaveDeliveredRunOnComposerSend("start")).toBe(false);
    expect(shouldLeaveDeliveredRunOnComposerSend("steer")).toBe(false);
  });

  test("keeps Continue this Factory as a resume item without asking recover again", () => {
    expect(
      deliveredRunResumeAfterComposerSend({
        factoryId: "factory_1",
        status: "verified",
        goal: "Build a shop",
      }),
    ).toEqual({
      resumeItems: [
        {
          factoryId: "factory_1",
          status: "verified",
          goal: "Build a shop",
        },
      ],
      recover: "fresh",
    });
  });
});

describe("floorComposerAction", () => {
  test("empty Factory sends a goal", () => {
    expect(floorComposerAction({ status: null, text: "" })).toEqual({
      kind: "idle",
      placeholder: "A goal, or a pull request URL",
      submitLabel: "Send",
      submitEnabled: false,
    });
    expect(floorComposerAction({ status: null, text: "Build a todo app" })).toEqual({
      kind: "send",
      placeholder: "A goal, or a pull request URL",
      submitLabel: "Send",
      submitEnabled: true,
    });
  });

  test("a live run steers when there is text and stays idle when empty", () => {
    const idle = floorComposerAction({ status: "running", text: "", canSteer: true });
    expect(idle).toEqual({
      kind: "idle",
      placeholder: "Steer the running Factory",
      submitLabel: "Steer",
      submitEnabled: false,
    });
    expect(floorSteerSubmitKind(idle)).toBeNull();
    const steer = floorComposerAction({
      status: "running",
      text: "use a list, not a poster",
      canSteer: true,
    });
    expect(steer).toEqual({
      kind: "steer",
      placeholder: "Steer the running Factory",
      submitLabel: "Steer",
      submitEnabled: true,
    });
    expect(floorSteerSubmitKind(steer)).toBe("steer");
  });

  test("forming without a steer target does not stop from an empty box", () => {
    const idle = floorComposerAction({ status: "forming", text: "", canSteer: false });
    expect(idle.kind).toBe("idle");
    expect(idle.submitEnabled).toBe(false);
    expect(floorSteerSubmitKind(idle)).toBeNull();
    expect(floorComposerAction({ status: "forming", text: "keep going", canSteer: false })).toEqual(
      {
        kind: "idle",
        placeholder: "Steer the running Factory",
        submitLabel: "Steer",
        submitEnabled: false,
      },
    );
  });

  test("a finished Factory starts a new run from the same box", () => {
    expect(floorComposerAction({ status: "verified", text: "" }).placeholder).toBe(
      "A new goal, or a pull request URL",
    );
    expect(floorComposerAction({ status: "failed", text: "Build the next one" })).toEqual({
      kind: "send",
      placeholder: "A new goal, or a pull request URL",
      submitLabel: "Send",
      submitEnabled: true,
    });
    expect(
      floorComposerAction({
        status: "running",
        text: "Build the next one",
        workerStationsComplete: true,
      }),
    ).toEqual({
      kind: "send",
      placeholder: "A new goal, or a pull request URL",
      submitLabel: "Send",
      submitEnabled: true,
    });
  });
});
