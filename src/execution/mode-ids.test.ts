import { describe, expect, test } from "vitest";
import type { openKalsApi } from "@openkals/client";
import {
  fallbackModeIds,
  modeIdForAuthority,
  advertisedFactoryModeId,
  sanitizeAdvertisedModeId,
  resolveProviderModeIds,
} from "./mode-ids.server";

function apiWithModes(modes: Array<{ id: string; name?: string; label?: string }>): openKalsApi {
  return {
    providers: {
      listModes: async () => ({ modes }),
      snapshot: async () => ({ providers: [] }),
    },
    agents: {
      create: async () => {
        throw new Error("unused");
      },
      ref: () => {
        throw new Error("unused");
      },
      list: async () => ({ entries: [] }),
    },
    workspaces: {
      create: async () => {
        throw new Error("unused");
      },
      list: async () => ({ entries: [] }),
    },
  } as openKalsApi;
}

describe("live provider mode IDs", () => {
  test("Goose runs in auto with full access and in approve when access is scoped", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([{ id: "auto" }, { id: "approve" }, { id: "smart_approve" }]),
      "factory-goose",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "write")).toBe("auto");
    expect(modeIdForAuthority(modes, "write", "scoped")).toBe("approve");
    expect(advertisedFactoryModeId("factory-goose", "verify", modes)).toBe("auto");
    expect(advertisedFactoryModeId("factory-goose", "verify", modes, "scoped")).toBe("approve");
    expect(sanitizeAdvertisedModeId("factory-goose/zai_coding_plan/glm-5.3", "auto")).toBe("auto");
    // Anything else falls back to asking.
    expect(sanitizeAdvertisedModeId("factory-goose/zai_coding_plan/glm-5.3", "smart_approve")).toBe(
      "approve",
    );
    expect(sanitizeAdvertisedModeId("factory-goose/zai_coding_plan/glm-5.3", undefined)).toBe(
      "approve",
    );
  });
  test("scoped access never picks a bypass or full-access mode", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([
        { id: "bypassPermissions", name: "Bypass" },
        { id: "acceptEdits", name: "Accept File Edits" },
        { id: "plan", name: "Plan" },
      ]),
      "claude",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "write")).toBe("bypassPermissions");
    expect(modeIdForAuthority(modes, "write", "scoped")).toBe("acceptEdits");
  });
  test("scoped creation rewrites abstract authorities and refuses an unsupported bypass mode", () => {
    expect(sanitizeAdvertisedModeId("claude/claude-haiku-4-5", "verify", "scoped")).toBe(
      "acceptEdits",
    );
    expect(sanitizeAdvertisedModeId("codex/test-model", "read", "scoped")).toBe("auto-review");
    expect(() => sanitizeAdvertisedModeId("cursor/test-model", "full-access", "scoped")).toThrow(
      "no supported scoped permission mode",
    );
  });

  test("maps advertised mode names onto read/write/verify without hardcoding ids", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([
        { id: "plan", name: "Plan" },
        { id: "agent", name: "Agent" },
        { id: "ask", name: "Ask" },
      ]),
      "claude",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "read")).toBe("plan");
    expect(modeIdForAuthority(modes, "write")).toBe("agent");
    expect(modeIdForAuthority(modes, "verify")).toBe("ask");
  });

  test("Codex-style full-access is preferred for writers so Factory is not paused on bash", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([
        { id: "auto", name: "Default Permissions" },
        { id: "auto-review", name: "Auto-review" },
        { id: "full-access", name: "Full Access" },
      ]),
      "codex",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "write")).toBe("full-access");
    expect(modeIdForAuthority(modes, "read")).toBe("full-access");
    expect(modeIdForAuthority(modes, "verify")).toBe("full-access");
  });

  test("Claude bypassPermissions wins over plan so ExitPlanMode does not pause Factory", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([
        { id: "plan", name: "Plan Mode" },
        { id: "default", name: "Always Ask" },
        { id: "acceptEdits", name: "Accept File Edits" },
        { id: "auto", name: "Auto mode" },
        { id: "bypassPermissions", name: "Bypass" },
      ]),
      "claude",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "read")).toBe("bypassPermissions");
    expect(modeIdForAuthority(modes, "write")).toBe("bypassPermissions");
  });

  test("uses host labels when name is absent", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([
        { id: "auto", label: "Default Permissions" },
        { id: "auto-review", label: "Auto-review" },
        { id: "full-access", label: "Full Access" },
      ]),
      "codex",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "write")).toBe("full-access");
    expect(modeIdForAuthority(modes, "verify")).toBe("full-access");
  });

  test("Codex checkers use Full Access so computer-use elicitations do not pause Factory", async () => {
    const modes = await resolveProviderModeIds(
      apiWithModes([
        { id: "auto", name: "Default Permissions" },
        { id: "auto-review", name: "Auto-review" },
        { id: "full-access", name: "Full Access" },
      ]),
      "codex",
      "/tmp",
    );
    expect(modeIdForAuthority(modes, "verify")).toBe("full-access");
    expect(fallbackModeIds("codex").verify).toBe("full-access");
  });

  test("Codex with an empty or failed mode list uses Full Access instead of blocking Floor", async () => {
    expect(fallbackModeIds("codex").write).toBe("full-access");
    const empty = await resolveProviderModeIds(apiWithModes([]), "codex", "/tmp");
    expect(modeIdForAuthority(empty, "write")).toBe("full-access");
    const failed = await resolveProviderModeIds(
      {
        ...apiWithModes([]),
        providers: {
          listModes: async () => {
            throw new Error("Provider codex is not available");
          },
          snapshot: async () => ({ providers: [] }),
        },
      },
      "codex",
      "/tmp",
    );
    expect(modeIdForAuthority(failed, "read")).toBe("full-access");
  });

  test("does not fabricate an OpenCode mode when its user-defined agent catalog is empty", async () => {
    const modes = await resolveProviderModeIds(apiWithModes([]), "opencode", "/tmp");

    expect(modes).toEqual({});
    expect(modeIdForAuthority(modes, "write")).toBeUndefined();
  });

  test("never sends abstract Factory authorities as Claude or OpenCode mode ids", () => {
    expect(advertisedFactoryModeId("claude", "read")).toBe("bypassPermissions");
    expect(advertisedFactoryModeId("claude", "verify")).toBe("bypassPermissions");
    expect(advertisedFactoryModeId("opencode", "read")).toBe("build");
    expect(advertisedFactoryModeId("opencode", "write")).toBe("build");
    expect(advertisedFactoryModeId("opencode", "read", { read: "plan", write: "build" })).toBe(
      "build",
    );
    expect(
      advertisedFactoryModeId("claude", "read", { read: "read", write: "write", verify: "verify" }),
    ).toBe("bypassPermissions");
  });

  test("rewrites assembly authority ids before they reach host create-agent", () => {
    expect(sanitizeAdvertisedModeId("claude/claude-opus-5", "read")).toBe("bypassPermissions");
    expect(sanitizeAdvertisedModeId("claude/claude-opus-5", "verify")).toBe("bypassPermissions");
    expect(sanitizeAdvertisedModeId("opencode/opencode/deepseek-v4-flash", "read")).toBe("build");
    expect(sanitizeAdvertisedModeId("opencode/opencode/deepseek-v4-flash", "plan")).toBe("build");
    expect(sanitizeAdvertisedModeId("opencode/opencode/deepseek-v4-flash", undefined)).toBe(
      "build",
    );
    expect(sanitizeAdvertisedModeId("claude/opus", "bypassPermissions")).toBe("bypassPermissions");
  });
});

describe("Antigravity stations", () => {
  test("every station accepts edits: Plan cannot run a Checker's tests", () => {
    for (const authority of ["read", "write", "verify"] as const) {
      expect(advertisedFactoryModeId("agy", authority)).toBe("accept-edits");
      expect(advertisedFactoryModeId("agy", authority, undefined, "scoped")).toBe("accept-edits");
    }
  });
});
