import { expect, test } from "vitest";
import { reportReaCleanupFailure, type ReaCleanupFailure } from "./cleanup-diagnostics.server";

const failure: ReaCleanupFailure = {
  scope: "runner",
  stage: "post_runtime",
  deadlineExpired: true,
  pendingIO: true,
  uncertain: false,
};

test("cleanup diagnostics freeze fixed facts and never replace the cleanup outcome", () => {
  const received: ReaCleanupFailure[] = [];
  reportReaCleanupFailure(
    (value) => received.push(value),
    () => ({ ...failure }),
  );
  expect(received).toEqual([failure]);
  expect(Object.isFrozen(received[0])).toBe(true);
  expect(() =>
    reportReaCleanupFailure(
      () => {
        throw Error("sink failed");
      },
      () => failure,
    ),
  ).not.toThrow();
  expect(() =>
    reportReaCleanupFailure(
      () => undefined,
      () => {
        throw Error("clock failed");
      },
    ),
  ).not.toThrow();
});

test("absent diagnostic sink does not collect facts", () => {
  let collected = false;
  reportReaCleanupFailure(undefined, () => {
    collected = true;
    return failure;
  });
  expect(collected).toBe(false);
});
