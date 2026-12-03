import { describe, expect, test } from "vitest";
import { shouldShowFactoryHostCheck } from "./factory-host-check-eligibility.shared";

const readyRunnable = { ready: true, crashed: false };

describe("shouldShowFactoryHostCheck", () => {
  test("keeps host recovery hidden when the runnable receipt is already satisfied", () => {
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: readyRunnable,
          receipts: { runnable: true },
        },
        "factory_test",
      ),
    ).toBe(false);
  });

  test("shows host recovery when a ready application lacks the required runnable receipt", () => {
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: readyRunnable,
          receipts: { runnable: false },
        },
        "factory_test",
      ),
    ).toBe(true);
  });

  test("shows host recovery for a crashed or non-ready runnable target", () => {
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: { ready: false, crashed: false },
          receipts: { runnable: true },
        },
        "factory_test",
      ),
    ).toBe(true);
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: { ready: true, crashed: true },
          receipts: { runnable: true },
        },
        "factory_test",
      ),
    ).toBe(true);
  });

  test("keeps recovery hidden while the Factory is running", () => {
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "running",
          runnable: { ready: false, crashed: true },
          receipts: { runnable: false },
        },
        "factory_test",
      ),
    ).toBe(false);
  });

  test("does not infer a reproof target from missing legacy receipt data", () => {
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: readyRunnable,
          receipts: undefined,
        },
        "factory_test",
      ),
    ).toBe(false);
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: null,
          receipts: { runnable: false },
        },
        "factory_test",
      ),
    ).toBe(false);
  });

  test("keeps the existing Host check available for the exact stale receipt contradiction", () => {
    expect(
      shouldShowFactoryHostCheck(
        {
          status: "needs_attention",
          runnable: readyRunnable,
          receipts: { runnable: true },
          error: "Delivery requires the runnable receipt",
        },
        "factory_test",
      ),
    ).toBe(true);
  });
});
