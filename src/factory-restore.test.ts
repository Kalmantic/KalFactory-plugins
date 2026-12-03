import { describe, expect, test } from "vitest";
import { factoryRunControls } from "./factory-lifecycle.shared";
import { UNREADABLE_CHECKPOINT_MESSAGE } from "./factory-checkpoint-progress.shared";
import {
  factoryRestoreCopy,
  presentExactRestoreSnapshot,
  restoreHideStop,
  restoringHidesStop,
} from "./factory-restore.shared";

describe("Factory restore copy", () => {
  test("names the preflight and overlay reads so Restoring Factory is not a blank wait", () => {
    expect(factoryRestoreCopy("preflight")).toBe("Loading this Factory’s saved Agent Squad…");
    expect(factoryRestoreCopy("snapshot")).toBe("Loading the run…");
  });

  test("restore copy never hides Stop on a live Floor", () => {
    expect(restoringHidesStop()).toBe(false);
    expect(restoreHideStop({ restoring: true, nextRunOfferShow: true })).toBe(false);
    expect(restoreHideStop({ restoring: false, nextRunOfferShow: true })).toBe(true);
    expect(restoreHideStop({ restoring: false, nextRunOfferShow: false })).toBe(false);
    expect(
      factoryRunControls({
        status: "running",
        engineAttached: false,
        activityRevision: 1,
        controls: [],
        hideStop: restoreHideStop({ restoring: true, nextRunOfferShow: true }),
      }).canStop,
    ).toBe(true);
  });

  test("the first loaded overlay is enough to keep Stop on Watch while later histories load", () => {
    expect(restoringHidesStop()).toBe(false);
    const first = presentExactRestoreSnapshot([
      { status: "archived", factoryId: "factory_old", error: null },
    ]);
    expect(first?.status).toBe("archived");
    const live = presentExactRestoreSnapshot([
      { status: "archived", factoryId: "factory_old", error: null },
      { status: "running", factoryId: "factory_live", error: null },
    ]);
    expect(live?.factoryId).toBe("factory_live");
    expect(
      factoryRunControls({
        status: live?.status,
        engineAttached: false,
        activityRevision: 1,
        controls: [],
      }).canStop,
    ).toBe(true);
    expect(
      presentExactRestoreSnapshot([
        { status: "running", factoryId: "factory_live", error: UNREADABLE_CHECKPOINT_MESSAGE },
      ]),
    ).toBeNull();
    expect(
      presentExactRestoreSnapshot([
        {
          status: "running",
          factoryId: "factory_fresh",
          error: null,
          startThread: "fresh" as const,
        },
      ]),
    ).toBeNull();
  });
});
