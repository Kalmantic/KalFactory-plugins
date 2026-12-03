export const EXECUTION_WORKSPACE_GONE_MESSAGE =
  "The selected openKals workspace is no longer available";

export const EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE =
  "The selected openKals workspace directory is no longer available";

export const EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE = "execution_workspace_lookup_failed";

export const EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE =
  "The openKals host could not confirm this workspace. Try again.";

export const FACTORY_BIND_LOG_PREFIX = "factory.bind";
export const FACTORY_BIND_LOG_MIN_INTERVAL_MS = 30_000;
export const FLOOR_POLL_USAGE_MIN_INTERVAL_MS = 30_000;

export type FactoryBindKind =
  | "lookup_skipped"
  | "lookup_failed"
  | "directory_gone"
  | "mismatch"
  | "missing_host";

export type FactoryBindCause =
  | "refresh_miss"
  | "listed_path_gone"
  | "cwd_gone"
  | "directory_mismatch"
  | "missing_openkals"
  | "missing_workspace_ref";

export interface FactoryBindRecord {
  kind: FactoryBindKind;
  cause: FactoryBindCause;
  op: string;
  workspaceId: string;
  factoryId: string | null;
  cwdName: string;
  requireListedHost: boolean;
  listed: boolean;
}

export function isHostWorkspaceListMiss(input: {
  code?: string | null;
  message?: string | null;
}): boolean {
  return (
    input.code === EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE ||
    input.message === EXECUTION_WORKSPACE_GONE_MESSAGE ||
    input.message === EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE
  );
}

/** List-miss copy must not paint over a live Floor. A deleted folder still uses directory_gone. */
export function hideHostWorkspaceListMiss(
  error: string | null | undefined,
  code?: string | null,
): string | null {
  if (!error) {
    return null;
  }
  return isHostWorkspaceListMiss({ code, message: error }) ? null : error;
}

/** A 1s Floor poll must not replace a live overlay with a host-list miss. */
export function keepFloorOverlayOnWorkspacePollError(input: {
  code?: string | null;
  message?: string | null;
  hasLiveSnapshot: boolean;
}): boolean {
  return input.hasLiveSnapshot && isHostWorkspaceListMiss(input);
}

const HOST_UNREACHABLE =
  /transport not connected|socket (?:hang up|closed)|websocket|econnrefused|econnreset|timed out/i;

/**
 * What the Floor says when its one-second refresh fails. A dropped connection is the host
 * restarting or the network blinking, and the next refresh clears it, so it reads as that and
 * never as the client's own error text ("Transport not connected (status: disconnected)").
 */
export function floorPollErrorCopy(message: string): string {
  return HOST_UNREACHABLE.test(message) ? "The host is not answering. Trying again." : message;
}

export function floorPollFailureUsage(input: {
  keptOverlay: boolean;
  code?: string | null;
  message?: string | null;
}): {
  name: "operation.failed";
  properties: {
    surface: "floor";
    component: "factory.floor.poll";
    error_code: string;
    recovery_action: "keep_overlay" | "show_banner";
  };
} {
  const code =
    input.code && input.code.length > 0 && input.code.length <= 64
      ? input.code
      : isHostWorkspaceListMiss(input)
        ? EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE
        : "workspace_poll";
  return {
    name: "operation.failed",
    properties: {
      surface: "floor",
      component: "factory.floor.poll",
      error_code: code,
      recovery_action: input.keptOverlay ? "keep_overlay" : "show_banner",
    },
  };
}

export function createIntervalGate(minIntervalMs: number) {
  let lastKey = "";
  let lastAt = 0;
  return {
    shouldPass(key: string, now = Date.now()): boolean {
      if (key === lastKey && now - lastAt < minIntervalMs) {
        return false;
      }
      lastKey = key;
      lastAt = now;
      return true;
    },
  };
}

export function formatFactoryBindLog(record: FactoryBindRecord & { suppressed?: number }): string {
  return `${FACTORY_BIND_LOG_PREFIX} ${JSON.stringify(record)}`;
}

export function createFactoryBindLogger(options: {
  write: (line: string) => void;
  now?: () => number;
  minIntervalMs?: number;
}) {
  const now = options.now ?? Date.now;
  const minIntervalMs = options.minIntervalMs ?? FACTORY_BIND_LOG_MIN_INTERVAL_MS;
  const last = new Map<string, { at: number; count: number }>();
  return {
    record(record: FactoryBindRecord): { wrote: boolean; suppressed: number } {
      const key = `${record.factoryId ?? ""}:${record.workspaceId}:${record.kind}:${record.op}:${record.cause}`;
      const t = now();
      const prev = last.get(key);
      if (prev && t - prev.at < minIntervalMs) {
        prev.count += 1;
        return { wrote: false, suppressed: prev.count };
      }
      const suppressed = prev?.count ?? 0;
      last.set(key, { at: t, count: 0 });
      options.write(formatFactoryBindLog(suppressed > 0 ? { ...record, suppressed } : record));
      return { wrote: true, suppressed };
    },
  };
}
