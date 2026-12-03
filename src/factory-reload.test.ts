import { describe, expect, test } from "vitest";
import { FACTORY_RELOAD_BLOCKED, factoryReloadBlockedReason } from "./factory-reload.shared";

describe("factoryReloadBlockedReason", () => {
  test("refuses reload while a Factory session is live", () => {
    expect(
      factoryReloadBlockedReason({
        startingCount: 0,
        liveSessionCount: 1,
        dispatchingCount: 0,
        runningLedgerCount: 0,
      }),
    ).toBe(FACTORY_RELOAD_BLOCKED);
  });

  test("refuses reload while dispatch is in flight or a ledger is running", () => {
    expect(
      factoryReloadBlockedReason({
        startingCount: 0,
        liveSessionCount: 0,
        dispatchingCount: 1,
        runningLedgerCount: 0,
      }),
    ).toBe(FACTORY_RELOAD_BLOCKED);
    expect(
      factoryReloadBlockedReason({
        startingCount: 0,
        liveSessionCount: 0,
        dispatchingCount: 0,
        runningLedgerCount: 1,
      }),
    ).toBe(FACTORY_RELOAD_BLOCKED);
  });

  test("allows reload when no Factory is running", () => {
    expect(
      factoryReloadBlockedReason({
        startingCount: 0,
        liveSessionCount: 0,
        dispatchingCount: 0,
        runningLedgerCount: 0,
      }),
    ).toBeNull();
  });

  test("refuses reload while a Factory start transaction is in flight", () => {
    expect(
      factoryReloadBlockedReason({
        startingCount: 1,
        liveSessionCount: 0,
        dispatchingCount: 0,
        runningLedgerCount: 0,
      }),
    ).toBe(FACTORY_RELOAD_BLOCKED);
  });
});
