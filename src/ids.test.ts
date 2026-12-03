import { describe, expect, test } from "vitest";
import { ProviderModelRefSchema } from "./ids.shared";

describe("ProviderModelRefSchema", () => {
  test("keeps the first slash as the provider boundary for nested OpenCode model ids", () => {
    expect(ProviderModelRefSchema.parse("opencode/anthropic/claude-sonnet-4")).toBe(
      "opencode/anthropic/claude-sonnet-4",
    );
    expect(ProviderModelRefSchema.safeParse("opencode//claude-sonnet-4").success).toBe(false);
    expect(ProviderModelRefSchema.safeParse("opencode/anthropic/").success).toBe(false);
  });
});
