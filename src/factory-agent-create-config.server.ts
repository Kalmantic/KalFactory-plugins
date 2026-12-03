import { existsSync } from "node:fs";
import path from "node:path";

/** Isolated F08b writes this under OPENKALS_HOME so OpenCode still asks. */
export const FACTORY_ASK_PERMISSION_SENTINEL = "factory-ask-permission";

export function factoryAgentCreateConfig(
  provider: string,
  home = process.env.OPENKALS_HOME,
  access: "full" | "scoped" = "full",
):
  | { featureValues: { auto_accept: true } }
  | { featureValues: { fast_mode: true } }
  | { options: { permission: "ask" } }
  | Record<string, never> {
  if (provider === "claude/claude-opus-5") {
    return { featureValues: { fast_mode: true } };
  }
  if (!provider.startsWith("opencode/")) {
    return {};
  }
  const trimmed = home?.trim();
  // Scoped access: OpenCode asks; it has no folder-scoped approval of its own.
  if (
    access === "scoped" ||
    (trimmed && existsSync(path.join(trimmed, FACTORY_ASK_PERMISSION_SENTINEL)))
  ) {
    return { options: { permission: "ask" } };
  }
  return { featureValues: { auto_accept: true } };
}
