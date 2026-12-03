import { describe, expect, test } from "vitest";
import {
  acceptPlanCommand,
  pickFactoryToDisplay,
  repairRunCommand,
  replacementRunCommand,
  reviewLegacyIntentCommand,
} from "./factory-resume.shared";

describe("pickFactoryToDisplay", () => {
  test("prefers a running Factory over archived and idle ones", () => {
    expect(
      pickFactoryToDisplay([
        { factoryId: "old", status: "archived" as const },
        { factoryId: "done", status: "verified" as const },
        { factoryId: "live", status: "running" as const },
      ])?.factoryId,
    ).toBe("live");
  });

  test.each([
    "archived",
    "verified",
    "verified_with_gaps",
    "delivered_single_path",
    "failed",
  ] as const)("restores %s results for inspection without restarting agents", (status) => {
    const snapshot = { factoryId: "saved", status };
    expect(pickFactoryToDisplay([snapshot])).toBe(snapshot);
  });

  test("returns null for a new project with no saved Factory", () => {
    expect(pickFactoryToDisplay([])).toBeNull();
  });

  test("Start a new run stays an empty start thread across restore", () => {
    expect(
      pickFactoryToDisplay([
        { factoryId: "live", status: "running" as const, startThread: "fresh" as const },
      ]),
    ).toBeNull();
    expect(
      pickFactoryToDisplay([
        { factoryId: "fresh", status: "running" as const, startThread: "fresh" as const },
        { factoryId: "older", status: "archived" as const },
      ])?.factoryId,
    ).toBe("older");
  });
});

describe("repairRunCommand", () => {
  test("retries and reopened views address the same exhausted checkpoint", () => {
    const parent = { factoryId: "factory_parent", revision: 7, activityRevision: 63 };
    const first = repairRunCommand(parent);
    expect(first).toEqual({
      id: "cmd_start_repair_factory_parent_63",
      kind: "start_repair",
      expectedRevision: 7,
      expectedActivityRevision: 63,
    });
    expect(repairRunCommand(parent)).toEqual(first);
    expect(repairRunCommand({ ...parent, revision: 8 }).id).toBe(first.id);
    expect(repairRunCommand({ ...parent, factoryId: "factory_other" }).id).not.toBe(first.id);
    expect(repairRunCommand({ ...parent, activityRevision: 64 }).id).not.toBe(first.id);
  });

  test("uses the recorded retry checkpoint rather than an unavailable newer activity view", () => {
    expect(
      repairRunCommand({
        factoryId: "factory_parent",
        revision: 7,
        activityRevision: 64,
        retryActivityRevision: 63,
      }),
    ).toEqual({
      id: "cmd_start_repair_factory_parent_63",
      kind: "start_repair",
      expectedRevision: 7,
      expectedActivityRevision: 63,
    });
  });
});

describe("replacementRunCommand", () => {
  test("retries the same linked Factory when saved progress cannot restart", () => {
    const parent = { factoryId: "factory_parent", revision: 7 };
    const first = replacementRunCommand(parent);
    expect(first).toEqual({
      id: "cmd_continue_improving_factory_parent_7",
      kind: "continue_improving",
      expectedRevision: 7,
    });
    expect(replacementRunCommand(parent)).toEqual(first);
    expect(replacementRunCommand({ ...parent, revision: 8 }).id).not.toBe(first.id);
  });
});

describe("acceptPlanCommand", () => {
  test("retries Restart and Start Factory against the same checkpoint", () => {
    const snapshot = { factoryId: "factory_parent", revision: 7, activityRevision: 12 };
    const first = acceptPlanCommand(snapshot);
    expect(first).toEqual({
      id: "cmd_accept_plan_factory_parent_7",
      kind: "accept_plan",
      expectedRevision: 7,
      expectedActivityRevision: 12,
    });
    expect(acceptPlanCommand(snapshot)).toEqual(first);
  });

  test("uses the recorded retry checkpoint rather than a newer activity view", () => {
    expect(
      acceptPlanCommand({
        factoryId: "factory_parent",
        revision: 7,
        activityRevision: 64,
        retryActivityRevision: 63,
      }),
    ).toEqual({
      id: "cmd_accept_plan_factory_parent_7",
      kind: "accept_plan",
      expectedRevision: 7,
      expectedActivityRevision: 63,
    });
  });
});

describe("reviewLegacyIntentCommand", () => {
  test("retries the same linked review for a Simple app that predates reviewed intent", () => {
    const parent = { factoryId: "factory_parent", revision: 7 };
    const first = reviewLegacyIntentCommand(parent);
    expect(first).toEqual({
      id: "cmd_review_legacy_intent_factory_parent_7",
      kind: "review_legacy_intent",
      expectedRevision: 7,
    });
    expect(reviewLegacyIntentCommand(parent)).toEqual(first);
  });
});
