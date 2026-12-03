import type { openKalsApi } from "@openkals/client";
import type { StationAuthority } from "../contracts.shared";
import type { FactoryAgentAccess } from "../harness/machine-instances.shared";

export interface ResolvedModeIds {
  read?: string;
  write?: string;
  verify?: string;
  /** The same authorities without a bypass or full-access mode, for scoped access. */
  scoped?: { read?: string; write?: string; verify?: string };
}

interface ListedMode {
  id: string;
  name?: string;
  label?: string;
}

export function fallbackModeIds(provider: string): ResolvedModeIds {
  if (provider === "factory-goose") {
    // Goose's auto mode runs tools without asking; approve asks and the host
    // answers what scoped access allows.
    return {
      read: "auto",
      write: "auto",
      verify: "auto",
      scoped: { read: "approve", write: "approve", verify: "approve" },
    };
  }
  if (provider === "codex") {
    return {
      read: "full-access",
      write: "full-access",
      verify: "full-access",
      scoped: { read: "auto-review", write: "auto-review", verify: "auto-review" },
    };
  }
  if (provider === "claude") {
    return {
      read: "bypassPermissions",
      write: "bypassPermissions",
      verify: "bypassPermissions",
      scoped: { read: "acceptEdits", write: "acceptEdits", verify: "acceptEdits" },
    };
  }
  if (provider === "cursor") {
    return { read: "agent", write: "agent", verify: "plan" };
  }
  if (provider === "agy") {
    // Antigravity offers Plan and Accept edits. Plan cannot run a Checker's tests, and the
    // name ranking below would pick it for read and verify, so every station accepts edits.
    return {
      read: "accept-edits",
      write: "accept-edits",
      verify: "accept-edits",
      scoped: { read: "accept-edits", write: "accept-edits", verify: "accept-edits" },
    };
  }
  return {};
}

export async function resolveProviderModeIds(
  api: openKalsApi,
  provider: string,
  cwd: string,
): Promise<ResolvedModeIds> {
  const fallback = fallbackModeIds(provider);
  // Goose's auto mode allows tools without approval, including writes. The host
  // independently enforces this mode and fails closed if it is unavailable.
  if (provider === "factory-goose" || provider === "agy") return fallback;
  let listed: { modes?: ListedMode[]; error?: string | null };
  try {
    listed = await api.providers.listModes(provider, { cwd });
  } catch {
    return fallback;
  }
  const modes = listed.modes ?? [];
  if (modes.length === 0) {
    return fallback;
  }
  return {
    read: pickMode(modes, "read") ?? fallback.read,
    write: pickMode(modes, "write") ?? fallback.write,
    verify: pickMode(modes, "verify") ?? fallback.verify,
    scoped: {
      read: pickMode(modes, "read", { bypass: false }) ?? fallback.scoped?.read,
      write: pickMode(modes, "write", { bypass: false }) ?? fallback.scoped?.write,
      verify: pickMode(modes, "verify", { bypass: false }) ?? fallback.scoped?.verify,
    },
  };
}

export function modeIdForAuthority(
  modes: ResolvedModeIds,
  authority: StationAuthority,
  access: FactoryAgentAccess = "full",
): string | undefined {
  if (access === "scoped" && modes.scoped) {
    const scoped = modeIdForAuthority(modes.scoped, authority);
    if (scoped) return scoped;
  }
  if (authority === "write") {
    return modes.write ?? modes.read;
  }
  if (authority === "verify") {
    return modes.verify ?? modes.read;
  }
  return modes.read ?? modes.write ?? modes.verify;
}

const ABSTRACT_MODE_IDS = new Set(["read", "write", "verify", "network_read"]);

export function advertisedFactoryModeId(
  provider: string,
  authority: StationAuthority,
  live?: ResolvedModeIds,
  access: FactoryAgentAccess = "full",
): string | undefined {
  if (provider === "factory-goose") return access === "full" ? "auto" : "approve";
  if (provider === "opencode") {
    const writeId = live ? modeIdForAuthority(live, "write") : undefined;
    if (writeId && !ABSTRACT_MODE_IDS.has(writeId)) {
      return writeId;
    }
    return "build";
  }
  const mapped = authority === "network_read" ? "read" : authority;
  const candidates = [
    live ? modeIdForAuthority(live, mapped, access) : undefined,
    modeIdForAuthority(fallbackModeIds(provider), mapped, access),
  ];
  for (const candidate of candidates) {
    if (candidate && !ABSTRACT_MODE_IDS.has(candidate)) {
      return candidate;
    }
  }
  return candidates.find((candidate) => candidate !== undefined);
}

export function sanitizeAdvertisedModeId(
  bindingOrProvider: string,
  modeId: string | undefined,
  access: FactoryAgentAccess = "full",
): string | undefined {
  const slash = bindingOrProvider.indexOf("/");
  const provider = slash === -1 ? bindingOrProvider : bindingOrProvider.slice(0, slash);
  if (provider === "factory-goose")
    return access === "full" && modeId === "auto" ? "auto" : "approve";
  if (access === "scoped" && modeId && isBypassMode({ id: modeId })) {
    // A cached dispatch or Governor mode cannot override the current access setting.
    const safe = modeIdForAuthority(fallbackModeIds(provider).scoped ?? {}, "read");
    if (!safe)
      throw new Error(
        `Provider ${provider} has no supported scoped permission mode. Choose another provider or configure a scoped mode.`,
      );
    return safe;
  }
  if (provider === "opencode" && (!modeId || ABSTRACT_MODE_IDS.has(modeId) || modeId === "plan")) {
    return advertisedFactoryModeId(provider, "write");
  }
  if (modeId && !ABSTRACT_MODE_IDS.has(modeId)) {
    return modeId;
  }
  const authority: StationAuthority = modeId === "write" || modeId === "verify" ? modeId : "read";
  return advertisedFactoryModeId(provider, authority, undefined, access);
}

function pickMode(
  modes: ListedMode[],
  authority: StationAuthority,
  options: { bypass?: boolean } = {},
): string | undefined {
  const allowed = options.bypass === false ? modes.filter((mode) => !isBypassMode(mode)) : modes;
  const ranked = allowed
    .map((mode) => ({ mode, score: scoreMode(mode, authority) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.mode.id ?? (options.bypass === false ? undefined : modes[0]?.id);
}

function isBypassMode(mode: ListedMode): boolean {
  return /bypass|full-access|full_access|yolo|dangerous/.test(
    `${mode.id} ${mode.name ?? ""} ${mode.label ?? ""}`.toLowerCase(),
  );
}

function scoreMode(mode: ListedMode, authority: StationAuthority): number {
  const hay = `${mode.id} ${mode.name ?? ""} ${mode.label ?? ""}`.toLowerCase();
  const bypass = /bypass|full-access|full_access|yolo/.test(hay);
  if (authority === "read") {
    if (bypass) {
      return 4;
    }
    if (/\b(read|explore)\b/.test(hay)) {
      return 3;
    }
    if (hay.includes("default") || /\b(auto)\b/.test(hay)) {
      return 2;
    }
    if (/\b(plan|ask)\b/.test(hay)) {
      return 1;
    }
    return 0;
  }
  if (authority === "write") {
    if (bypass) {
      return 5;
    }
    if (/\b(write|code|agent|accept|edit)\b/.test(hay)) {
      return 3;
    }
    if (hay.includes("default") || /\b(auto)\b/.test(hay)) {
      return 1;
    }
    return 0;
  }
  if (bypass) {
    return 5;
  }
  if (/\b(verify|review)\b/.test(hay)) {
    return 4;
  }
  if (/\b(ask)\b/.test(hay)) {
    return 2;
  }
  return hay.includes("default") || /\b(auto)\b/.test(hay) ? 1 : 0;
}
