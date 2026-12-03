import { describe, expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";

const overlay = "local-dirty-overlay-20260909";
const pairedHost = "/Users/k/work/Software-Factory-Core-0791-local-e2e";
const pairedPlugin = "/Users/k/work/Software-Factory-Plugins-0791-local-e2e";
const canonicalHost = "/Users/k/work/Software-Factory-Core";

describe("plugin host checkout pairing", () => {
  test("points Factory tests at the paired host instead of a parked overlay", () => {
    const present = new Set([pairedHost, canonicalHost]);
    const branches = new Map([
      [pairedHost, "main"],
      [canonicalHost, overlay],
    ]);
    expect(
      resolveOpenkalsHostCheckout(
        pairedPlugin,
        {},
        {
          exists: (root) => present.has(root),
          currentBranch: (root) => branches.get(root) ?? null,
        },
      ),
    ).toBe(pairedHost);
  });

  test("keeps OPENKALS_ROOT as an explicit override", () => {
    expect(
      resolveOpenkalsHostCheckout(pairedPlugin, { OPENKALS_ROOT: "/opt/Software-Factory-Core" }),
    ).toBe("/opt/Software-Factory-Core");
  });
});
