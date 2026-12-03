import { describe, expect, test } from "vitest";
import { isVerificationEnvironmentBlock } from "./host-browser-verification.shared";

describe("a Checker that could not open a browser", () => {
  test("names no product defect, whether written as an object or a string", () => {
    expect(isVerificationEnvironmentBlock({ id: "visual_inspection_unavailable" })).toBe(true);
    // Codex wrote it this way on 2026-11-09, and the run looped its Maker twice.
    expect(
      isVerificationEnvironmentBlock(
        "visual_inspection_unavailable: browser inspection could not be completed, so the required wide and compact screenshots are missing.",
      ),
    ).toBe(true);
  });

  test("a real finding still goes back to the Maker", () => {
    expect(isVerificationEnvironmentBlock("npm test fails as shipped")).toBe(false);
    expect(isVerificationEnvironmentBlock({ id: "invalid_input_handling" })).toBe(false);
    expect(
      isVerificationEnvironmentBlock("visual_inspection_unavailableish: not the same id"),
    ).toBe(false);
  });
});
