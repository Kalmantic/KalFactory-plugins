import { requiresPullRequestRefresh } from "../factory-pr-onboarding.shared";

/** A short RPC starts preparation; subsequent short RPCs observe the durable job. */
export interface PrPrepareJob<Result> {
  ok: boolean;
  status: "pending" | "complete" | "failed" | "missing";
  result: Result | null;
  message?: string | null;
}

interface StoragePort {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STORAGE_PREFIX = "openfactory.pr-prepare.v1.";
const POLL_INTERVAL_MS = 1_000;
const MAX_POLL_MS = 10 * 60_000;

function defaultStorage(): StoragePort | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function requestIndexKey(hostId: string, requestId: string): string {
  return `${STORAGE_PREFIX}request.${encodeURIComponent(hostId)}.${encodeURIComponent(requestId)}`;
}

/** Forget a completed request only after its workspace was successfully opened. */
export function acknowledgePrPreparation(
  hostId: string,
  requestId: string,
  storage: StoragePort | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const index = requestIndexKey(hostId, requestId);
    const key = storage.getItem(index);
    if (key?.startsWith(STORAGE_PREFIX) && storage.getItem(key) === requestId) {
      storage.removeItem(key);
    }
    storage.removeItem(index);
  } catch {
    // Opening a ready workspace must not fail if browser storage is unavailable.
  }
}

async function storageKey(hostId: string, input: { requestId: string }): Promise<string | null> {
  if (!globalThis.crypto?.subtle || typeof TextEncoder === "undefined") return null;
  // Store a one-way digest, not project paths, PR text or instructions.
  const { requestId: _requestId, ...identity } = input;
  const bytes = new TextEncoder().encode(JSON.stringify({ hostId, input: identity }));
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return (
      STORAGE_PREFIX +
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
    );
  } catch {
    return null;
  }
}

function active(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("PR preparation view closed");
}

function waitForNextPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("PR preparation view closed"));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, POLL_INTERVAL_MS);
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("PR preparation view closed"));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Persist only the request identity, so a renderer restart can reattach to the
 * same operation. When storage is unavailable, the caller's in-memory ID still
 * provides idempotency for ordinary retries and component remounts.
 */
export async function preparePrWithPolling<
  Input extends { requestId: string; project: { cwd: string } },
  Result extends { ok: boolean; code?: string | null; workspaceId?: string | null },
>(options: {
  hostId: string;
  input: Input;
  signal: AbortSignal;
  start: (input: Input) => Promise<PrPrepareJob<Result>>;
  status: (input: { cwd: string; requestId: string }) => Promise<PrPrepareJob<Result>>;
  onRequestIdResolved?: (requestId: string) => void;
  storage?: StoragePort | null;
  wait?: (signal: AbortSignal) => Promise<void>;
  now?: () => number;
}): Promise<Result> {
  const { signal, input } = options;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const key = storage ? await storageKey(options.hostId, input) : null;
  active(signal);
  let requestId = input.requestId;
  if (storage && key) {
    try {
      requestId = storage.getItem(key) || requestId;
      storage.setItem(key, requestId);
      storage.setItem(requestIndexKey(options.hostId, requestId), key);
    } catch {
      // A partial write without the reverse index could never be acknowledged.
      // Roll it back where possible; the in-memory request ID still works.
      try {
        const index = requestIndexKey(options.hostId, requestId);
        if (storage.getItem(key) === requestId && storage.getItem(index) !== key) {
          storage.removeItem(key);
        }
      } catch {
        // Private browsing and unsupported hosts may reject all storage access.
      }
    }
  }
  options.onRequestIdResolved?.(requestId);
  active(signal);
  const request = { ...input, requestId };
  let job = await options.start(request);
  active(signal);
  const now = options.now ?? Date.now;
  const startedAt = now();
  let missingCount = 0;
  while (job.status === "pending") {
    if (now() - startedAt >= MAX_POLL_MS) {
      throw new Error("PM review is still preparing. You can safely retry to check its progress.");
    }
    await (options.wait ?? waitForNextPoll)(signal);
    active(signal);
    job = await options.status({ cwd: input.project.cwd, requestId });
    active(signal);
    if (job.status === "missing") {
      if (++missingCount > 1) {
        throw new Error("PM review status is temporarily unavailable. Please retry.");
      }
      // A restarted plugin can recreate the same operation safely by ID.
      job = await options.start(request);
      active(signal);
    }
  }
  if (!job.result) throw new Error(job.message ?? "Could not prepare the PM review. Try again.");
  if (!job.result.ok && !job.result.workspaceId && requiresPullRequestRefresh(job.result.code)) {
    acknowledgePrPreparation(options.hostId, requestId, storage);
  }
  return job.result;
}
