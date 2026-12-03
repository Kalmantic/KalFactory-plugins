import { describe, expect, test } from "vitest";
import { progressPercent } from "./factory-viz.shared";

describe("progressPercent", () => {
  test("clamps a fill to 0–100", () => {
    expect(progressPercent(0.5)).toBe(50);
    expect(progressPercent(2 / 3)).toBe(67);
    expect(progressPercent(0)).toBe(0);
    expect(progressPercent(1)).toBe(100);
    expect(progressPercent(-1)).toBe(0);
    expect(progressPercent(Number.NaN)).toBe(0);
  });
});
