import { describe, expect, test } from "vitest";
import {
  INCOMPATIBLE_CHECKPOINT_MESSAGE,
  MISMATCHED_CHECKPOINT_MESSAGE,
  UNREADABLE_CHECKPOINT_MESSAGE,
  checkpointProgressRequiresNewFactory,
} from "./factory-checkpoint-progress.shared";

describe("checkpointProgressRequiresNewFactory", () => {
  test("treats unreadable, mismatched, or incompatible progress as a new Factory, not Restart", () => {
    expect(checkpointProgressRequiresNewFactory({ code: "checkpoint_unreadable" })).toBe(true);
    expect(checkpointProgressRequiresNewFactory({ code: "checkpoint_mismatch" })).toBe(true);
    expect(checkpointProgressRequiresNewFactory({ code: "checkpoint_incompatible" })).toBe(true);
    expect(checkpointProgressRequiresNewFactory({ message: UNREADABLE_CHECKPOINT_MESSAGE })).toBe(
      true,
    );
    expect(checkpointProgressRequiresNewFactory({ message: MISMATCHED_CHECKPOINT_MESSAGE })).toBe(
      true,
    );
    expect(checkpointProgressRequiresNewFactory({ message: INCOMPATIBLE_CHECKPOINT_MESSAGE })).toBe(
      true,
    );
  });

  test("does not replace a Factory that can still restart from its checkpoint", () => {
    expect(checkpointProgressRequiresNewFactory({ code: "waiting_for_provider" })).toBe(false);
    expect(
      checkpointProgressRequiresNewFactory({
        message: "Restart is blocked until the provider is available.",
      }),
    ).toBe(false);
    expect(checkpointProgressRequiresNewFactory({})).toBe(false);
  });
});
