import { describe, expect, it } from "vitest";
import { RelativeDirectorySchema, reaStartRpc, ReaAvailabilitySchema } from "./contracts.shared";

describe("REA closed admission", () => {
  it("admits only bounded normalized relative directories and explicit consent", () => {
    expect(RelativeDirectorySchema.parse("extracted app/literal;name")).toBe(
      "extracted app/literal;name",
    );
    for (const value of [
      "",
      ".",
      "..",
      "a/../b",
      "/tmp/app",
      "C:\\app",
      "a\\b",
      "a//b",
      "--help",
      "a/./b",
      "a\0b",
      "😀".repeat(257),
    ]) {
      expect(RelativeDirectorySchema.safeParse(value).success).toBe(false);
    }
    const input = {
      workspaceId: "workspace-a",
      cwd: "/owned/workspace",
      relativeDirectory: "extracted",
      consent: true,
    };
    expect(reaStartRpc.input.parse(input)).toEqual(input);
    expect(reaStartRpc.input.safeParse({ ...input, consent: false }).success).toBe(false);
    expect(reaStartRpc.input.safeParse({ ...input, executable: "other" }).success).toBe(false);
  });
  it("distinguishes expected bundle identity from verified runtime capability", () => {
    const unavailable = {
      state: "unavailable",
      reason: "runtime_unverified",
      bundleConfigured: true,
      bundleExpectedVersion: "6.5.0",
      runtimeVerified: false,
      version: null,
      capabilities: [],
    };
    expect(ReaAvailabilitySchema.parse(unavailable)).toEqual(unavailable);
    expect(ReaAvailabilitySchema.safeParse({ ...unavailable, state: "available" }).success).toBe(
      false,
    );
    expect(ReaAvailabilitySchema.safeParse({ ...unavailable, runtimeVerified: true }).success).toBe(
      false,
    );
  });
});
