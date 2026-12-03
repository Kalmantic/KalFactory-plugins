import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import type { KnowledgeProvider } from "./ports.shared";
import { FLOOR_OVERLAY_RELATIVE, floorOverlayRelative } from "./projections/floor-overlay.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { ownedReviewFixture } from "./test-fixtures/owned-review-runtime";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  // A gate may be released during cleanup before its consumer resumes.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

async function within<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

interface HostEvent {
  sequence: number;
  kind: "create" | "send" | "wait" | "cancel" | "archive";
  role: string;
  provider: string;
  agentId?: string;
}

class HeldSendGovernor implements HostedAgent {
  readonly id = "controlled-governor-first";
  readonly sendEntered = deferred<void>();
  readonly cancelEntered = deferred<void>();
  cleanupGate?: Promise<void>;
  private readonly sending = deferred<void>();
  private readonly finished = deferred<AgentTurnResult>();
  private archived = false;
  private snapshot: HostedAgentSnapshot;

  constructor(
    private readonly request: AgentCreateRequest,
    private readonly record: (event: Omit<HostEvent, "sequence">) => void,
  ) {
    this.snapshot = {
      id: this.id,
      labels: request.labels,
      provider: request.provider,
      workspaceId: request.workspaceId,
      status: "initializing",
      attentionReason: null,
    };
  }

  private event(kind: HostEvent["kind"]): void {
    this.record({
      kind,
      role: this.request.labels[FACTORY_LABEL_ROLE],
      provider: this.request.provider,
      agentId: this.id,
    });
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.event("send");
    this.snapshot = { ...this.snapshot, status: "running" };
    this.sendEntered.resolve();
    await this.sending.promise;
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    this.event("wait");
    return this.finished.promise;
  }

  async cancel(): Promise<void> {
    this.event("cancel");
    this.snapshot = { ...this.snapshot, status: "closed" };
    this.sending.reject(new Error("Controlled admitted governor send canceled by Stop"));
    this.finished.resolve({ status: "error", error: "canceled", lastMessage: null, usage: null });
    this.cancelEntered.resolve();
    await this.cleanupGate;
  }

  async archive(): Promise<void> {
    this.event("archive");
    this.archived = true;
    this.snapshot = { ...this.snapshot, status: "closed" };
  }

  async refresh(): Promise<HostedAgentSnapshot> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot {
    return this.snapshot;
  }

  isArchived(): boolean {
    return this.archived;
  }

  releaseForCleanup(): void {
    this.sending.reject(new Error("Controlled test cleanup"));
    this.finished.resolve({ status: "error", error: "cleanup", lastMessage: null, usage: null });
  }
}

class PendingGovernorHost implements AgentHost {
  readonly events: HostEvent[] = [];
  first?: HeldSendGovernor;
  private readonly created = deferred<HeldSendGovernor>();
  readonly firstCreated = this.created.promise;

  private record = (event: Omit<HostEvent, "sequence">): void => {
    this.events.push({ sequence: this.events.length + 1, ...event });
  };

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const role = request.labels[FACTORY_LABEL_ROLE];
    this.record({ kind: "create", role, provider: request.provider });
    if (role === "governor" && !this.first) {
      this.first = new HeldSendGovernor(request, this.record);
      this.created.resolve(this.first);
      return this.first;
    }
    // An old uncanceled walk may continue. Settle every unexpected call so the
    // real dispatch reaches public quiescence; never manufacture a successful turn.
    throw new Error(`Controlled unexpected post-Stop ${role} create`);
  }

  async list(options?: { includeArchived?: boolean }): Promise<HostedAgentSnapshot[]> {
    return this.first && (options?.includeArchived || !this.first.isArchived())
      ? [this.first.current()]
      : [];
  }

  ref(id: string): HostedAgent {
    if (!this.first || id !== this.first.id) throw new Error(`Unknown controlled agent: ${id}`);
    return this.first;
  }
}

const noExternalKnowledge: KnowledgeProvider = {
  async generate() {
    throw new Error("Unexpected knowledge generation in pending-governor Stop regression");
  },
  async list() {
    return [];
  },
  async read() {
    throw new Error("Unexpected knowledge read in pending-governor Stop regression");
  },
};

test("Stop while the pre-session governor send is pending cannot admit fallback or publish late work", async () => {
  const owned = await ownedReviewFixture();
  const cwd = owned.cwd;
  const host = new PendingGovernorHost();
  const runtime = createFactoryRuntime({
    host,
    openkals: owned.openkals,
    knowledge: noExternalKnowledge,
    skipLiveModes: true,
  });
  let shutdownComplete = false;
  try {
    const started = await runtime.start({
      cwd,
      workspaceId: owned.workspaceId,
      reviewWorkspaceOwnership: owned.ownership,
      goal: "Keep the existing local README unchanged",
      packId: "pull-request.v1",
      defaultMakerProvider: "claude/opus",
      defaultCheckerProvider: "codex/gpt-5.5",
      providerPool: ["claude/opus", "codex/gpt-5.5"],
    });
    expect(started.status).toBe("forming");
    const accepted = await runtime.command({
      cwd,
      workspaceId: owned.workspaceId,
      factoryId: started.factoryId,
      command: {
        id: "accept-before-pending-governor-stop",
        kind: "accept_plan",
        expectedRevision: started.revision,
      },
    });
    const first = await within(host.firstCreated, "Fixture never entered actual governor create");
    await within(first.sendEntered.promise, "Fixture never entered actual governor send");
    expect(host.events.filter((event) => event.kind === "create")).toHaveLength(1);
    const current = await runtime.snapshot({
      cwd,
      workspaceId: owned.workspaceId,
      factoryId: started.factoryId,
    });
    expect(current.revision).toBe(accepted.revision);
    const beforeStopSequence = host.events.length;
    const archived = await runtime.command({
      cwd,
      workspaceId: owned.workspaceId,
      factoryId: started.factoryId,
      command: {
        id: "stop-during-pending-governor-send",
        kind: "archive",
        expectedRevision: current.revision,
      },
    });
    expect(archived.status).toBe("archived");
    await expect
      .poll(async () => (await runtime.reloadGuard()).ok, { timeout: 10_000, interval: 10 })
      .toBe(true);
    const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
    const publicSnapshot = await runtime.snapshot({
      cwd,
      workspaceId: owned.workspaceId,
      factoryId: started.factoryId,
    });
    const persisted = JSON.parse(await readFile(path.join(root, "snapshot.json"), "utf8"));
    const events = (await readFile(path.join(root, "events.ndjson"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const namedOverlay = JSON.parse(
      await readFile(path.join(cwd, floorOverlayRelative(started.factoryId)), "utf8"),
    );
    const legacyOverlay = JSON.parse(
      await readFile(path.join(cwd, FLOOR_OVERLAY_RELATIVE), "utf8"),
    );
    const checkpoint = await readFile(path.join(root, "engine-checkpoint.json")).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    const live = await runtime.sidebarLiveState(started.factoryId, cwd, publicSnapshot.status);
    console.info(
      "PENDING_GOVERNOR_STOP_OBSERVATION",
      JSON.stringify({
        factoryId: started.factoryId,
        beforeStopSequence,
        hostEvents: host.events,
        publicStatus: publicSnapshot.status,
        persistedStatus: persisted.status,
        ledgerEventKinds: events.map((event) => event.kind),
        checkpoint,
        live,
        namedDecision: namedOverlay.pendingDecision?.id,
        legacyDecision: legacyOverlay.pendingDecision?.id,
      }),
    );
    // This is the first product assertion after the admitted send and real Stop
    // have settled. Cancellation must terminate the actual governor provider walk.
    expect(
      host.events.filter((event) => event.kind === "create" && event.role === "governor"),
      "Stop must prevent a second governor binding after canceling the admitted send",
    ).toHaveLength(1);
    expect(
      host.events.filter(
        (event) =>
          event.sequence > beforeStopSequence && ["create", "send", "wait"].includes(event.kind),
      ),
    ).toEqual([]);
    expect(publicSnapshot.status).toBe("archived");
    expect(persisted.status).toBe("archived");
    expect(events.some((event) => ["engine_started", "dispatch_failed"].includes(event.kind))).toBe(
      false,
    );
    expect(checkpoint).toBe(false);
    expect(live.engineAttached).toBe(false);
    expect(namedOverlay.pendingDecision?.id).toBe("archived_restart");
    expect(legacyOverlay).toEqual(namedOverlay);
    expect(await host.list()).toEqual([]);
  } finally {
    host.first?.releaseForCleanup();
    await within(runtime.shutdown(), "Controlled runtime shutdown did not settle");
    shutdownComplete = true;
    console.info(
      "PENDING_GOVERNOR_STOP_CLEANUP",
      JSON.stringify({ shutdownComplete, activeControlledAgents: (await host.list()).length }),
    );
    if (shutdownComplete) await owned.cleanup();
  }
}, 30_000);

class HeldCreateHost implements AgentHost {
  readonly createEntered = deferred<void>();
  readonly releaseCreate = deferred<void>();
  readonly nextCreateEntered = deferred<void>();
  readonly releaseNextCreate = deferred<void>();
  readonly releaseCleanup = deferred<void>();
  allowNextCreate = false;
  holdCleanup = false;
  readonly events: HostEvent[] = [];
  first?: HeldSendGovernor;
  private record = (event: Omit<HostEvent, "sequence">): void => {
    this.events.push({ sequence: this.events.length + 1, ...event });
  };
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.record({
      kind: "create",
      role: request.labels[FACTORY_LABEL_ROLE],
      provider: request.provider,
    });
    const createCount = this.events.filter((event) => event.kind === "create").length;
    if (
      request.labels[FACTORY_LABEL_ROLE] !== "governor" ||
      (createCount !== 1 && !(createCount === 2 && this.allowNextCreate))
    )
      throw new Error("Unexpected late create admission");
    if (createCount === 1) {
      this.createEntered.resolve();
      await this.releaseCreate.promise;
    } else {
      this.nextCreateEntered.resolve();
      await this.releaseNextCreate.promise;
    }
    this.first = new HeldSendGovernor(request, this.record);
    if (this.holdCleanup) this.first.cleanupGate = this.releaseCleanup.promise;
    return this.first;
  }
  async list(): Promise<HostedAgentSnapshot[]> {
    return this.first && !this.first.isArchived() ? [this.first.current()] : [];
  }
  ref(id: string): HostedAgent {
    if (!this.first || this.first.id !== id) throw new Error("Unknown controlled late handle");
    return this.first;
  }
}

async function pendingCreateFixture(stopCaptureTimeoutMs: number) {
  const owned = await ownedReviewFixture();
  const cwd = owned.cwd;
  const host = new HeldCreateHost();
  const runtime = createFactoryRuntime({
    host,
    openkals: owned.openkals,
    knowledge: noExternalKnowledge,
    skipLiveModes: true,
    stopCaptureTimeoutMs,
  });
  try {
    const started = await runtime.start({
      cwd,
      workspaceId: owned.workspaceId,
      reviewWorkspaceOwnership: owned.ownership,
      goal: "Preserve this README",
      packId: "pull-request.v1",
      defaultMakerProvider: "claude/opus",
      defaultCheckerProvider: "codex/gpt-5.5",
      providerPool: ["claude/opus", "codex/gpt-5.5"],
    });
    await runtime.command({
      cwd,
      workspaceId: owned.workspaceId,
      factoryId: started.factoryId,
      command: {
        id: "accept-pending-create",
        kind: "accept_plan",
        expectedRevision: started.revision,
      },
    });
    await within(host.createEntered.promise, "Fixture never admitted governor create");
    const current = () =>
      runtime.snapshot({ cwd, workspaceId: owned.workspaceId, factoryId: started.factoryId });
    const commands = new Set<Promise<unknown>>();
    const command = (kind: "archive" | "accept_plan", id: string, expectedRevision: number) => {
      const operation = runtime.command({
        cwd,
        workspaceId: owned.workspaceId,
        factoryId: started.factoryId,
        command: { kind, id, expectedRevision },
      });
      commands.add(operation);
      void operation.catch(() => undefined);
      return operation;
    };
    const cleanup = async () => {
      host.releaseCreate.resolve();
      host.releaseNextCreate.resolve();
      host.releaseCleanup.resolve();
      await within(
        Promise.allSettled(commands),
        "Original public commands did not settle; fixture retained",
      );
      await within(runtime.shutdown(), "Pending create fixture did not drain on shutdown");
      expect(await host.list()).toEqual([]);
      await owned.cleanup();
    };
    return { cwd, owned, host, runtime, started, current, command, cleanup };
  } catch (error) {
    host.releaseCreate.resolve();
    host.releaseNextCreate.resolve();
    host.releaseCleanup.resolve();
    await within(
      runtime.shutdown(),
      "Fixture construction cleanup incomplete; owned repository retained",
    );
    await owned.cleanup();
    throw error;
  }
}

test("held create across Stop cannot acknowledge until exact returned handle cleanup settles", async () => {
  const fixture = await pendingCreateFixture(1_000);
  fixture.host.holdCleanup = true;
  try {
    const snapshot = await fixture.current();
    let acknowledged = false;
    const stopping = fixture
      .command("archive", "stop-held-create", snapshot.revision)
      .then((result) => {
        acknowledged = true;
        return result;
      });
    void stopping.catch(() => undefined);
    fixture.host.releaseCreate.resolve();
    await expect
      .poll(() => Boolean(fixture.host.first), { timeout: 1_000, interval: 5 })
      .toBe(true);
    await within(
      fixture.host.first!.cancelEntered.promise,
      "Stop never entered exact handle cleanup",
    );
    expect(acknowledged).toBe(false);
    expect((await fixture.runtime.reloadGuard()).ok).toBe(false);
    fixture.host.releaseCleanup.resolve();
    expect((await stopping).status).toBe("archived");
    expect(fixture.host.events.filter((event) => event.kind === "create")).toHaveLength(1);
    expect(fixture.host.events.filter((event) => event.kind === "cancel")).toHaveLength(1);
    expect(fixture.host.events.at(-1)?.kind).toBe("archive");
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    const root = factoryRoot(await resolveGitCommonDir(fixture.cwd), fixture.started.factoryId);
    await expect(readFile(path.join(root, "engine-checkpoint.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await fixture.cleanup();
  }
});

test("unknown create Stop fails bounded, blocks Restart before ledger mutation, and late cleanup permits archive retry", async () => {
  const fixture = await pendingCreateFixture(20);
  try {
    await expect(
      fixture.command("archive", "stop-unknown-create", (await fixture.current()).revision),
    ).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
    const archived = await fixture.current();
    expect(archived.status).toBe("archived");
    expect((await fixture.runtime.reloadGuard()).ok).toBe(false);
    await expect(
      fixture.command("accept_plan", "unsafe-restart", archived.revision),
    ).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
    expect((await fixture.current()).status).toBe("archived");
    const ledger = JSON.parse(
      await readFile(
        path.join(
          factoryRoot(await resolveGitCommonDir(fixture.cwd), fixture.started.factoryId),
          "snapshot.json",
        ),
        "utf8",
      ),
    );
    expect(ledger.status).toBe("archived");
    expect(ledger.commandIds).not.toContain("unsafe-restart");
    fixture.host.releaseCreate.resolve();
    await expect
      .poll(() => fixture.host.first?.isArchived(), { timeout: 1_000, interval: 5 })
      .toBe(true);
    expect(
      (
        await fixture.command(
          "archive",
          "retry-stop-unknown-create",
          (
            await fixture.current()
          ).revision,
        )
      ).status,
    ).toBe("archived");
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    expect(fixture.host.events.map((event) => event.kind)).toEqual(["create", "cancel", "archive"]);
  } finally {
    await fixture.cleanup();
  }
});

test("stale archive cannot revoke a still-admitted pending governor create", async () => {
  const fixture = await pendingCreateFixture(1_000);
  try {
    const current = await fixture.current();
    await expect(
      fixture.command("archive", "stale-stop", current.revision - 1),
    ).rejects.toMatchObject({ code: "stale_revision" });
    expect((await fixture.current()).status).toBe("running");
    expect(fixture.host.events.map((event) => event.kind)).toEqual(["create"]);
    expect((await fixture.runtime.reloadGuard()).ok).toBe(false);
  } finally {
    await fixture.cleanup();
  }
});

test("shutdown retains an unknown create through its deadline and joins its exact late cleanup on retry", async () => {
  const fixture = await pendingCreateFixture(20);
  try {
    await expect(fixture.runtime.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
    expect((await fixture.runtime.reloadGuard()).ok).toBe(false);
    expect(fixture.host.events.map((event) => event.kind)).toEqual(["create"]);
    const root = factoryRoot(await resolveGitCommonDir(fixture.cwd), fixture.started.factoryId);
    // Shutdown did not acknowledge success, mutate the run into archived, or
    // forget the late original create. It remains owned without an engine.
    expect(JSON.parse(await readFile(path.join(root, "snapshot.json"), "utf8")).status).toBe(
      "running",
    );
    fixture.host.releaseCreate.resolve();
    await expect
      .poll(() => fixture.host.first?.isArchived(), { timeout: 1_000, interval: 5 })
      .toBe(true);
    await fixture.runtime.shutdown();
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    expect(fixture.host.events.map((event) => event.kind)).toEqual(["create", "cancel", "archive"]);
    await expect(readFile(path.join(root, "engine-checkpoint.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await fixture.cleanup();
  }
});

test("shutdown cancels an admitted governor send without fallback or late engine publication", async () => {
  const fixture = await pendingCreateFixture(1_000);
  try {
    fixture.host.releaseCreate.resolve();
    await expect
      .poll(() => Boolean(fixture.host.first), { timeout: 1_000, interval: 5 })
      .toBe(true);
    await within(
      fixture.host.first!.sendEntered.promise,
      "Shutdown fixture never entered governor send",
    );
    await fixture.runtime.shutdown();
    expect(fixture.host.events.map((event) => event.kind)).toEqual([
      "create",
      "send",
      "cancel",
      "archive",
    ]);
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    const root = factoryRoot(await resolveGitCommonDir(fixture.cwd), fixture.started.factoryId);
    expect(JSON.parse(await readFile(path.join(root, "snapshot.json"), "utf8")).status).toBe(
      "running",
    );
    await expect(readFile(path.join(root, "engine-checkpoint.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await fixture.cleanup();
  }
});

test("safe archived Restart admits a fresh owner and Stop cannot be cleared by the prior attempt", async () => {
  const fixture = await pendingCreateFixture(20);
  const root = factoryRoot(await resolveGitCommonDir(fixture.cwd), fixture.started.factoryId);
  try {
    const stopping = fixture.command(
      "archive",
      "first-stop-before-restart",
      (await fixture.current()).revision,
    );
    await expect(stopping).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
    fixture.host.releaseCreate.resolve();
    await expect
      .poll(() => fixture.host.first?.isArchived(), { timeout: 1_000, interval: 5 })
      .toBe(true);
    const archived = await fixture.command(
      "archive",
      "drain-before-restart",
      (await fixture.current()).revision,
    );
    const previous = fixture.host.first;
    expect(previous?.isArchived()).toBe(true);
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    fixture.host.allowNextCreate = true;
    const restarted = await fixture.command(
      "accept_plan",
      "approved-fresh-restart",
      archived.revision,
    );
    await within(
      fixture.host.nextCreateEntered.promise,
      "Restart did not admit a new governor owner",
    );
    expect(restarted.status).toBe("running");
    expect((await fixture.runtime.reloadGuard()).ok).toBe(false);
    const secondStop = fixture.command(
      "archive",
      "stop-fresh-restart",
      (await fixture.current()).revision,
    );
    await expect(secondStop).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
    fixture.host.releaseNextCreate.resolve();
    await expect
      .poll(() => fixture.host.first !== previous && fixture.host.first?.isArchived(), {
        timeout: 1_000,
        interval: 5,
      })
      .toBe(true);
    expect(
      (await fixture.command("archive", "drain-restart-only", (await fixture.current()).revision))
        .status,
    ).toBe("archived");
    expect(fixture.host.first).not.toBe(previous);
    expect(fixture.host.events.map((event) => event.kind)).toEqual([
      "create",
      "cancel",
      "archive",
      "create",
      "cancel",
      "archive",
    ]);
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    expect(
      JSON.parse(await readFile(path.join(root, "snapshot.json"), "utf8")).commandIds,
    ).toContain("approved-fresh-restart");
  } finally {
    await fixture.cleanup();
  }
}, 20_000);

test("draining one archived Factory never clears another Factory's pending owner", async () => {
  const fixture = await pendingCreateFixture(20);
  let otherStop: Promise<unknown> | undefined;
  try {
    await expect(
      fixture.command("archive", "first-incomplete-stop", (await fixture.current()).revision),
    ).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
    fixture.host.allowNextCreate = true;
    const other = await fixture.runtime.start({
      cwd: fixture.cwd,
      workspaceId: fixture.owned.workspaceId,
      reviewWorkspaceOwnership: fixture.owned.ownership,
      goal: "Keep this second independently owned README",
      packId: "pull-request.v1",
      defaultMakerProvider: "claude/opus",
      defaultCheckerProvider: "codex/gpt-5.5",
      providerPool: ["claude/opus", "codex/gpt-5.5"],
    });
    expect(other.factoryId).not.toBe(fixture.started.factoryId);
    await fixture.runtime.command({
      cwd: fixture.cwd,
      workspaceId: fixture.owned.workspaceId,
      factoryId: other.factoryId,
      command: { id: "accept-other-owner", kind: "accept_plan", expectedRevision: other.revision },
    });
    await within(
      fixture.host.nextCreateEntered.promise,
      "Other Factory never admitted its own governor",
    );
    fixture.host.releaseCreate.resolve();
    await expect
      .poll(() => fixture.host.first?.isArchived(), { timeout: 1_000, interval: 5 })
      .toBe(true);
    expect(
      (await fixture.command("archive", "drain-first-only", (await fixture.current()).revision))
        .status,
    ).toBe("archived");
    expect((await fixture.runtime.reloadGuard()).ok).toBe(false);
    const otherCurrent = await fixture.runtime.snapshot({
      cwd: fixture.cwd,
      workspaceId: fixture.owned.workspaceId,
      factoryId: other.factoryId,
    });
    expect(otherCurrent.status).toBe("running");
    otherStop = fixture.runtime.command({
      cwd: fixture.cwd,
      workspaceId: fixture.owned.workspaceId,
      factoryId: other.factoryId,
      command: { id: "stop-other-owner", kind: "archive", expectedRevision: otherCurrent.revision },
    });
    void otherStop.catch(() => undefined);
    await expect(otherStop).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
    const previous = fixture.host.first;
    fixture.host.releaseNextCreate.resolve();
    await expect
      .poll(() => fixture.host.first !== previous && fixture.host.first?.isArchived(), {
        timeout: 1_000,
        interval: 5,
      })
      .toBe(true);
    const archivedOther = await fixture.runtime.snapshot({
      cwd: fixture.cwd,
      workspaceId: fixture.owned.workspaceId,
      factoryId: other.factoryId,
    });
    await fixture.runtime.command({
      cwd: fixture.cwd,
      workspaceId: fixture.owned.workspaceId,
      factoryId: other.factoryId,
      command: {
        id: "drain-other-only",
        kind: "archive",
        expectedRevision: archivedOther.revision,
      },
    });
    expect((await fixture.runtime.reloadGuard()).ok).toBe(true);
    expect(fixture.host.events.map((event) => event.kind)).toEqual([
      "create",
      "create",
      "cancel",
      "archive",
      "cancel",
      "archive",
    ]);
  } finally {
    fixture.host.releaseNextCreate.resolve();
    if (otherStop)
      await within(
        Promise.allSettled([otherStop]),
        "Other original archive must settle before cleanup",
      );
    await fixture.cleanup();
  }
}, 20_000);
