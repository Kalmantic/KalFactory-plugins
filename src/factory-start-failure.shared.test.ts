import { describe, expect, it } from "vitest";
import { factoryStartFailureCopy } from "./factory-start-failure.shared";

describe("factoryStartFailureCopy", () => {
  it("keeps a known provider reason and the saved brief", () => {
    expect(
      factoryStartFailureCopy({
        message: "The required Codex model is unavailable.",
        code: "provider_unavailable",
      }),
    ).toEqual({
      title: "Factory could not start",
      reason: "The required Codex model is unavailable.",
      preserved: "Your brief and workflow are saved.",
      action: "Retry",
      detail: "provider_unavailable",
    });
  });

  it("hides a raw exception behind a user-facing reason", () => {
    expect(
      factoryStartFailureCopy({
        message: "Error: connect ECONNREFUSED 127.0.0.1:6768\n    at Socket.connect",
        code: null,
      }).reason,
    ).toBe("The host could not start this Factory.");
  });
});
