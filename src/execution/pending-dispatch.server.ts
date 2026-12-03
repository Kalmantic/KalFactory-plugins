import type { HostedAgent } from "./agent-host.shared";

export class DispatchCancelledError extends Error {
  constructor() {
    super("Factory dispatch canceled");
    this.name = "DispatchCancelledError";
  }
}

export interface PreparedDispatchResource {
  stop(deadline: number): void;
  cleanup(): Promise<void>;
  transfer(): void;
}

export interface PendingDispatchLease {
  readonly signal: AbortSignal;
  assertActive(): void;
  registerGovernor(agent: HostedAgent): Promise<void>;
  cancelGovernor(agent: HostedAgent): Promise<void>;
  registerPrepared(resource: PreparedDispatchResource): undefined;
}

// Own the original setup and exact returned handles, including arrivals after a
// caller's deadline. Deadline races bound observation, never the owned promise.
export class PendingDispatchAttempt implements PendingDispatchLease {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly governors = new Set<HostedAgent>();
  private readonly cleanups = new Map<HostedAgent, Promise<void>>();
  private readonly failedCleanups = new Set<HostedAgent>();
  private readonly cancelPhases = new Map<HostedAgent, Promise<void>>();
  private readonly failedCancels = new Set<HostedAgent>();
  private readonly archivePhases = new Map<HostedAgent, Promise<void>>();
  private readonly failedArchives = new Set<HostedAgent>();
  private prepared?: PreparedDispatchResource;
  private complete!: () => void;
  private readonly completion = new Promise<void>((resolve) => {
    this.complete = resolve;
  });
  private deadline = Number.POSITIVE_INFINITY;
  private readonly cancellation = new DispatchCancelledError();
  private cleanupFailed = false;
  private operationSettled = false;
  private resourcesSettled = false;
  reason?: "archive" | "shutdown";
  get safe(): boolean {
    return this.operationSettled && this.resourcesSettled && !this.cleanupFailed;
  }
  get admitting(): boolean {
    return !this.operationSettled && !this.signal.aborted;
  }

  constructor(private readonly current: () => boolean) {}

  assertActive(): void {
    if (this.signal.aborted || !this.current()) throw this.cancellation;
  }

  async registerGovernor(agent: HostedAgent): Promise<void> {
    this.governors.add(agent);
    this.resourcesSettled = false;
    if (this.signal.aborted) {
      await this.cleanGovernor(agent);
      throw this.cancellation;
    }
    this.assertActive();
  }

  registerPrepared(resource: PreparedDispatchResource): undefined {
    if (this.prepared) throw new Error("Dispatch resources already registered");
    this.prepared = resource;
    this.resourcesSettled = false;
    if (this.signal.aborted) resource.stop(this.deadline);
    return undefined;
  }

  cancelGovernor(agent: HostedAgent): Promise<void> {
    let cancellation = this.cancelPhases.get(agent);
    if (!cancellation) {
      cancellation = Promise.resolve().then(() => agent.cancel());
      this.cancelPhases.set(agent, cancellation);
      void cancellation.catch(() => {
        this.failedCancels.add(agent);
      });
    }
    return cancellation;
  }

  cancel(reason: "archive" | "shutdown", deadline: number): void {
    this.reason = reason;
    this.deadline = deadline;
    if (!this.signal.aborted) this.controller.abort(this.cancellation);
    // Only a settled rejection is retryable. Never replace an in-flight cleanup.
    for (const agent of this.failedCleanups) this.cleanups.delete(agent);
    this.failedCleanups.clear();
    for (const agent of this.failedCancels) this.cancelPhases.delete(agent);
    this.failedCancels.clear();
    for (const agent of this.failedArchives) this.archivePhases.delete(agent);
    this.failedArchives.clear();
    this.prepared?.stop(deadline);
    for (const agent of this.governors) void this.cleanGovernor(agent).catch(() => undefined);
  }

  finish(): void {
    this.operationSettled = true;
    this.complete();
  }

  isCancellation(error: unknown): boolean {
    return error === this.cancellation;
  }

  transfer(): void {
    this.assertActive();
    this.prepared?.transfer();
    this.resourcesSettled = true;
  }

  async cleanupResources(): Promise<void> {
    // This is called by dispatch unwind: never join completion here (self-cycle).
    try {
      this.resourcesSettled = false;
      await Promise.all([
        ...[...this.governors].map((agent) => this.cleanGovernor(agent)),
        ...(this.prepared ? [this.prepared.cleanup()] : []),
      ]);
      this.cleanupFailed = false;
      this.resourcesSettled = true;
    } catch (error) {
      this.cleanupFailed = true;
      throw error;
    }
  }

  async drain(deadline: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => {
          await this.completion;
          // Completion cannot precede any late create registration. Re-read the
          // exact sets after setup unwinds rather than snapshotting before await.
          await this.cleanupResources();
          return true;
        })(),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
        }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private cleanGovernor(agent: HostedAgent): Promise<void> {
    let task = this.cleanups.get(agent);
    if (!task) {
      task = (async () => {
        let failure: unknown;
        try {
          await this.cancelGovernor(agent);
        } catch (error) {
          failure = error;
        }
        try {
          let archive = this.archivePhases.get(agent);
          if (!archive) {
            archive = Promise.resolve().then(() => agent.archive());
            this.archivePhases.set(agent, archive);
            void archive.catch(() => {
              this.failedArchives.add(agent);
            });
          }
          await archive;
        } catch (error) {
          failure ??= error;
        }
        if (failure) throw failure;
      })();
      this.cleanups.set(agent, task);
      void task.catch(() => {
        this.failedCleanups.add(agent);
      });
    }
    return task;
  }
}
