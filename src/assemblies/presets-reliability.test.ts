import { describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "./presets.shared";

describe("softwareApplicationPreset reliability", () => {
  test("serializes writers and raises provider attempts on the long graph", () => {
    const assembly = softwareApplicationPreset({
      packDigest: `sha256:${"ab".repeat(32)}`,
      defaultMakerProvider: "claude/claude-opus-5",
      documentationProvider: "claude/claude-sonnet-5",
      providerPool: ["claude/claude-opus-5"],
      resolvedProviderClasses: { claude: "claude" },
      governorModeId: "gov",
      makerModeId: "maker",
      checkerModeId: "checker",
    });
    expect(assembly.limits.maxConcurrentWriters).toBe(1);
    expect(assembly.limits.maxConcurrentStations).toBe(2);
    expect(assembly.failover.maxProviderAttemptsPerStation).toBe(4);
    expect(assembly.failover.providerCooldownSeconds).toBe(180);
  });
});
