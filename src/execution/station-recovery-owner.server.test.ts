import type { PluginHandlerContext } from "@openkals/plugin/server";
import { handleAgentRecoveryOwner } from "../coworkers/run-handlers.server";
import { stationRecoveryOwners } from "./station-recovery-owner.server";
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  AgentRecoveryOwnerReplySchema,
  type AgentRecoveryOwnerRequest,
  type RecoveryConstraints,
} from "@openkals/plugin/server";
import {
  StationRecoveryOwners,
  type StationRecoveryRegistration,
} from "./station-recovery-owner.server";

function fixture(
  change?: (input: StationRecoveryRegistration) => void,
  registry?: StationRecoveryOwners,
) {
  const controller = new AbortController();
  const clock = { now: 100 };
  const constraints: RecoveryConstraints = {
    goal: {
      kind: "recorded",
      id: "factory/station/command",
      revision: "goal-one",
      objective: "Finish the retained product",
      status: "active",
    },
    tokens: { kind: "unbounded" },
    spendMicros: { kind: "unbounded" },
    attempts: { kind: "recorded", limit: 3, used: 1 },
    deadline: { kind: "recorded", at: 1000 },
    pin: { kind: "preferred", binding: "claude/haiku" },
    allowedModels: ["claude/haiku", "codex/gpt-6-luna"],
    independentReview: { required: false, authorClass: null },
  };
  const input: StationRecoveryRegistration = {
    ownerId: "station-command",
    pluginId: "software-factory",
    source: {
      provider: "claude/haiku",
      cwd: "/tmp/retained-factory",
      workspaceId: "workspace-one",
      labels: { "openkals.factory.id": "factory-one", "openkals.factory.station": "maker-one" },
      openkalsTools: "none",
      autoArchive: false,
      systemPrompt: "Captured role, task and checklist",
    },
    constraints,
    targets: [
      { binding: "claude/haiku", independenceClass: "anthropic" },
      { binding: "codex/gpt-6-luna", independenceClass: "openai" },
    ],
    signal: controller.signal,
    now: () => clock.now,
  };
  change?.(input);
  const owners = registry ?? new StationRecoveryOwners();
  const lease = owners.register(input);
  lease.bindAgent("source-agent");
  lease.observeRequest("task-message");
  lease.yieldRequest("task-message");
  const request: AgentRecoveryOwnerRequest = {
    operation: "inspect",
    scope: "factory",
    ownerId: input.ownerId,
    agentId: "source-agent",
    failureId: "trusted-failure",
    workspaceId: input.source.workspaceId!,
    cwd: input.source.cwd,
    sourceModel: input.source.provider,
    sourceRequestId: "task-message",
    systemPromptSha256: createHash("sha256")
      .update("Captured role, task and checklist")
      .digest("hex"),
  };
  const inspect = () => AgentRecoveryOwnerReplySchema.parse(owners.handle(request));
  const admit = (targetModel = "codex/gpt-6-luna", requestId = "durable-dispatch") => {
    const current = inspect();
    if (current.kind !== "ready") throw new Error("Owner not ready");
    const admission: AgentRecoveryOwnerRequest = {
      ...request,
      operation: "admit",
      targetModel,
      requestId,
      revision: current.revision,
    };
    return {
      request: admission,
      reply: AgentRecoveryOwnerReplySchema.parse(owners.handle(admission)),
    };
  };
  return { input, owners, lease, request, inspect, admit, controller, clock };
}

test("a station retains its captured goal, pool, deadline, role and internal-tool grant", () => {
  const f = fixture();
  expect(f.lease.labels).toEqual({
    "openkals.recovery.scope": "factory",
    "openkals.recovery.owner-id": "station-command",
    "openkals.recovery.plugin-id": "software-factory",
  });
  expect(f.inspect()).toMatchObject({
    kind: "ready",
    allowedModels: ["claude/haiku", "codex/gpt-6-luna"],
    constraints: f.input.constraints,
  });
  f.input.source.systemPrompt = "New unapproved role";
  if (f.input.constraints.goal.kind === "recorded")
    f.input.constraints.goal.objective = "Different task";
  expect(f.inspect()).toMatchObject({
    kind: "ready",
    constraints: { goal: { objective: "Finish the retained product" } },
  });
  expect(f.admit().reply.kind).toBe("ready");
});

test.each([
  "agentId",
  "workspaceId",
  "cwd",
  "sourceModel",
  "sourceRequestId",
  "systemPromptSha256",
] as const)("a mismatched %s cannot claim station work", (field) => {
  const f = fixture();
  const changed = { ...f.request, [field]: "different-source" };
  expect(f.owners.handle(changed).kind).toBe("blocked");
});

test.each([
  ["deadline", { kind: "not_recorded" }, "budget_not_recorded"],
  ["deadline", { kind: "recorded", at: 100 }, "budget_exhausted"],
  ["attempts", { kind: "recorded", limit: 3, used: 3 }, "budget_exhausted"],
  ["tokens", { kind: "recorded", limit: 100, used: 50 }, "limits_not_checked"],
  ["spendMicros", { kind: "recorded", limit: 100, used: 50 }, "limits_not_checked"],
] as const)("%s retains %s as an explicit pre-shutdown block", (field, value, reason) => {
  const f = fixture((input) => {
    Object.assign(input.constraints, { [field]: value });
  });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason });
});

test("additional native limits cannot disappear behind the Factory's host limits", () => {
  const f = fixture((input) => {
    input.extraConstraints = structuredClone(input.constraints);
    input.extraConstraints.tokens = { kind: "recorded", limit: 100, used: 99 };
  });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "limits_not_checked" });
});

test("required model pins and Checker independence restrict the daemon's candidate pool", () => {
  const pinned = fixture((input) => {
    input.constraints.pin.kind = "required";
  });
  expect(pinned.inspect()).toMatchObject({ kind: "ready", allowedModels: ["claude/haiku"] });
  expect(pinned.admit().reply).toMatchObject({ kind: "blocked", reason: "pin_required" });
  const checker = fixture((input) => {
    input.constraints.independentReview = { required: true, authorClass: "anthropic" };
  });
  expect(checker.inspect()).toMatchObject({ kind: "ready", allowedModels: ["codex/gpt-6-luna"] });
  expect(checker.admit("claude/haiku").reply).toMatchObject({
    kind: "blocked",
    reason: "review_not_independent",
  });
});

test("Stop and a deadline expiring after selection win before admission", () => {
  const f = fixture();
  const selected = f.inspect();
  expect(selected.kind).toBe("ready");
  if (selected.kind !== "ready") throw new Error("Missing selection");
  const request: AgentRecoveryOwnerRequest = {
    ...f.request,
    operation: "admit",
    revision: selected.revision,
    targetModel: "codex/gpt-6-luna",
    requestId: "dispatch",
  };
  f.clock.now = 1000;
  expect(f.owners.handle(request)).toMatchObject({ kind: "blocked", reason: "budget_exhausted" });
  f.controller.abort();
  expect(f.owners.handle(request)).toMatchObject({ kind: "blocked", reason: "canceled" });
});

test("an admission is idempotent and a lost startup receipt cannot authorize another dispatch", () => {
  const f = fixture();
  const admitted = f.admit();
  expect(admitted.reply.kind).toBe("ready");
  expect(f.owners.handle(admitted.request).kind).toBe("ready");
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
  expect(f.owners.handle({ ...admitted.request, requestId: "another-dispatch" })).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
});

test("a late receipt cannot revive Stop or authorize replay after settlement", () => {
  const f = fixture();
  expect(f.admit().reply.kind).toBe("ready");
  f.controller.abort();
  const receipt: AgentRecoveryOwnerRequest = {
    ...f.request,
    operation: "settle",
    outcome: "healed",
    targetModel: "codex/gpt-6-luna",
    message: "Native startup acknowledged",
  };
  expect(f.owners.handle(receipt)).toEqual({ kind: "recorded" });
  expect(f.owners.handle(receipt)).toEqual({ kind: "recorded" });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "canceled" });
});

test("the same goal text with a newer owner revision invalidates the old admission", () => {
  const f = fixture();
  const old = f.inspect();
  if (old.kind !== "ready") throw new Error("Missing old owner");
  const newer = f.owners.register(f.input);
  newer.bindAgent("newer-agent");
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "canceled" });
  expect(
    f.owners.handle({
      ...f.request,
      operation: "admit",
      revision: old.revision,
      targetModel: "codex/gpt-6-luna",
      requestId: "stale-dispatch",
    }),
  ).toMatchObject({ kind: "blocked", reason: "canceled" });
  newer.release();
});

test("a fresh process cannot reconstruct live scheduling authority from saved source fields", () => {
  const f = fixture();
  expect(new StationRecoveryOwners().handle(f.request)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  f.lease.release();
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
  expect(() => f.lease.bindAgent("another-agent")).toThrow("cannot be rebound");
});

test("only the connected daemon can reach Factory owner admission through the plugin handler", async () => {
  const f = fixture(undefined, stationRecoveryOwners);
  try {
    const daemon = { caller: null } as PluginHandlerContext;
    expect(await handleAgentRecoveryOwner(f.request, daemon)).toMatchObject({ kind: "ready" });
    const viewer = { caller: { canSteer: true } } as unknown as PluginHandlerContext;
    expect(await handleAgentRecoveryOwner(f.request, viewer)).toMatchObject({
      kind: "blocked",
      reason: "owner_not_checked",
    });
  } finally {
    f.lease.release();
  }
});

test("a conflicting late receipt cannot turn an uncertain startup into success", () => {
  const f = fixture();
  expect(f.admit().reply.kind).toBe("ready");
  const receipt: AgentRecoveryOwnerRequest = {
    ...f.request,
    operation: "settle",
    outcome: "uncertain",
    targetModel: "codex/gpt-6-luna",
    message: "Startup acknowledgement was lost",
  };
  expect(f.owners.handle(receipt)).toEqual({ kind: "recorded" });
  expect(f.owners.handle({ ...receipt, outcome: "healed" })).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
});

test("an oversized goal keeps the original station available but withholds automatic recovery", () => {
  const f = fixture((input) => {
    if (input.constraints.goal.kind === "recorded")
      input.constraints.goal.objective = "x".repeat(64_001);
  });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "context_not_recorded" });
});

test("an unknown execution class is not an independent Checker", () => {
  const f = fixture((input) => {
    input.constraints.independentReview = { required: true, authorClass: "anthropic" };
    input.targets = [{ binding: "codex/gpt-6-luna", independenceClass: "unknown" }];
  });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "review_not_independent" });
});

test("read-only dispatch verification preserves admission fencing and loses to Stop", () => {
  const f = fixture();
  const admitted = f.admit();
  const verification = { ...admitted.request, operation: "verify" as const };
  expect(f.owners.handle(verification).kind).toBe("ready");
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
  expect(f.owners.handle({ ...verification, requestId: "different-dispatch" })).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  f.controller.abort();
  expect(f.owners.handle(verification)).toMatchObject({ kind: "blocked", reason: "canceled" });
});

test("native goal hooks without a verified transfer cannot claim owner enforcement", () => {
  const f = fixture((input) => {
    input.targets = input.targets.map((target) => ({ ...target, nativeGoalRequired: true }));
  });
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "limits_not_checked" });
});

test("a live owner cannot stop or replace work until its executor yields the exact request", () => {
  const f = fixture();
  f.lease.observeRequest("still-owned-task");
  const request = { ...f.request, sourceRequestId: "still-owned-task" };
  expect(f.owners.handle(request)).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
  expect(f.lease.yieldRequest("stale-task")).toBe(false);
  expect(f.lease.yieldRequest("still-owned-task")).toBe(true);
  expect(f.owners.handle(request).kind).toBe("ready");
});

test("only an acknowledged native goal and a capable host may admit its continuation", () => {
  const f = fixture((input) => {
    input.nativeGoal = "Finish the captured station goal";
    input.targets = input.targets.map((target) => ({ ...target, nativeGoalRequired: true }));
  });
  const capable = { ...f.request, nativeGoalTransferV1: true as const };
  expect(f.owners.handle(capable)).toMatchObject({ kind: "blocked", reason: "limits_not_checked" });
  expect(f.lease.acknowledgeNativeGoal()).toBe(true);
  expect(f.inspect()).toMatchObject({ kind: "blocked", reason: "limits_not_checked" });
  const ready = f.owners.handle(capable);
  expect(ready).toMatchObject({
    kind: "ready",
    nativeGoal: { objective: "Finish the captured station goal" },
  });
  if (ready.kind !== "ready") throw new Error("Expected live goal owner");
  const admission = {
    ...capable,
    operation: "admit" as const,
    revision: ready.revision,
    targetModel: "codex/gpt-6-luna",
    requestId: "native-goal-dispatch",
  };
  expect(f.owners.handle(admission)).toMatchObject({
    kind: "ready",
    nativeGoal: { objective: "Finish the captured station goal" },
  });
  expect(f.owners.handle({ ...admission, operation: "verify" })).toMatchObject({ kind: "ready" });
  f.controller.abort();
  expect(f.owners.handle({ ...admission, operation: "verify" })).toMatchObject({
    kind: "blocked",
    reason: "canceled",
  });
});

test("oversized captured native goals stay explicit before SDK reply validation", () => {
  const f = fixture((input) => {
    input.nativeGoal = "x".repeat(32_001);
  });
  f.lease.acknowledgeNativeGoal();
  expect(
    AgentRecoveryOwnerReplySchema.parse(
      f.owners.handle({ ...f.request, nativeGoalTransferV1: true }),
    ),
  ).toMatchObject({ kind: "blocked", reason: "context_not_recorded" });
});

test("managed source RPCs prepare and pause the journal before target admission and retire only after startup ACK", async () => {
  const effects: string[] = [];
  const nativeControl = {
    goalId: "native-goal",
    generation: 1,
    sessionId: "native-source",
    expectedRevision: 0,
    commandId: "journal-pause",
    recoveryRevision: "native-revision",
  };
  const f = fixture((input) => {
    input.nativeGoal = "Captured native station goal";
    input.sourceRecovery = {
      prepare: async (request) => {
        effects.push("prepare");
        expect(request.sourceRequestId).toBe("task-message");
        return nativeControl;
      },
      paused: async (request) => {
        expect(request.pausedRevision).toBe(1);
        effects.push("paused");
      },
      confirmed: async (receipt) => {
        expect(receipt.sourceStopped).toBe(true);
        effects.push("confirmed");
      },
    };
  });
  f.lease.acknowledgeNativeGoal();
  const base = { ...f.request, nativeGoalTransferV1: true as const };
  const ready = await f.owners.handleAsync(base);
  expect(ready).toMatchObject({ kind: "ready", sourcePreparationV1: true });
  if (ready.kind !== "ready") throw Error("Owner unavailable");
  const target = { ...base, revision: ready.revision, targetModel: "codex/gpt-6-luna" };
  const admission = { ...target, operation: "admit" as const, requestId: "target-message" };
  expect(await f.owners.handleAsync(admission)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  expect(
    await f.owners.handleAsync({
      ...target,
      operation: "prepare_source",
      recoveryRevision: "native-revision",
    }),
  ).toMatchObject({ kind: "ready", sourceControl: nativeControl });
  expect(await f.owners.handleAsync(admission)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  expect(
    await f.owners.handleAsync({
      ...target,
      operation: "source_paused",
      control: nativeControl,
      pausedRevision: 1,
    }),
  ).toEqual({ kind: "recorded" });
  expect(await f.owners.handleAsync(admission)).toMatchObject({ kind: "ready" });
  const settled = {
    ...base,
    operation: "settle" as const,
    outcome: "healed" as const,
    targetModel: target.targetModel,
    message: "Continued",
  };
  expect(await f.owners.handleAsync(settled)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  const sourceRetirement = {
    sourceStopped: true as const,
    sourceSessionId: "native-source",
    sourceGoalRevision: 1,
    agentId: "source-agent",
    targetBinding: target.targetModel,
    providerGeneration: 2,
    requestId: "target-message",
  };
  const receipt = { ...settled, sourceRetirement };
  expect(await Promise.all([f.owners.handleAsync(receipt), f.owners.handleAsync(receipt)])).toEqual(
    [{ kind: "recorded" }, { kind: "recorded" }],
  );
  expect(
    await f.owners.handleAsync({
      ...receipt,
      sourceRetirement: { ...sourceRetirement, requestId: "another-dispatch" },
    }),
  ).toMatchObject({ kind: "blocked" });
  expect(effects).toEqual(["prepare", "paused", "confirmed"]);
});

function managedSourceFixture() {
  const control = {
    goalId: "native-goal",
    generation: 1,
    sessionId: "native-source",
    expectedRevision: 0,
    commandId: "journal-pause",
    recoveryRevision: "native-revision",
  };
  const effects: string[] = [];
  const f = fixture((input) => {
    input.nativeGoal = "Captured native station goal";
    input.sourceRecovery = {
      prepare: async () => {
        effects.push("prepare");
        return control;
      },
      paused: async () => {
        effects.push("paused");
      },
      confirmed: async () => {
        effects.push("confirmed");
      },
    };
  });
  f.lease.acknowledgeNativeGoal();
  const ready = f.owners.handle({ ...f.request, nativeGoalTransferV1: true });
  if (ready.kind !== "ready") throw Error("Expected source readiness");
  const target = {
    ...f.request,
    nativeGoalTransferV1: true as const,
    revision: ready.revision,
    targetModel: "codex/gpt-6-luna",
  };
  return { ...f, control, effects, target };
}

test.each(["pin", "deadline", "attempt budget", "goal paused", "newer request"])(
  "managed source refuses %s before journal effects",
  async (boundary) => {
    const f = managedSourceFixture();
    if (boundary === "pin") f.input.constraints.pin = { kind: "required", binding: "claude/haiku" };
    if (boundary === "deadline") f.clock.now = 1000;
    if (boundary === "attempt budget")
      f.input.constraints.attempts = { kind: "recorded", limit: 3, used: 3 };
    if (boundary === "goal paused" && f.input.constraints.goal.kind === "recorded")
      f.input.constraints.goal.status = "paused";
    if (boundary === "newer request") f.lease.observeRequest("new-user-work");
    // Registration captures constraints; mutable caller data cannot alter its policy.
    if (["pin", "attempt budget", "goal paused"].includes(boundary)) {
      const policy = f.input.constraints;
      f.lease.release();
      const lease = f.owners.register({ ...f.input, constraints: policy });
      lease.bindAgent("source-agent");
      lease.observeRequest("task-message");
      lease.yieldRequest("task-message");
      lease.acknowledgeNativeGoal();
      const ready = f.owners.handle({ ...f.request, nativeGoalTransferV1: true });
      if (ready.kind === "ready") f.target.revision = ready.revision;
    }
    expect(
      await f.owners.handleAsync({
        ...f.target,
        operation: "prepare_source",
        recoveryRevision: "native-revision",
      }),
    ).toMatchObject({ kind: "blocked" });
    expect(f.effects).toEqual([]);
  },
);

test.each(["prepare_source", "source_paused"] as const)(
  "Stop during %s withholds target admission",
  async (operation) => {
    const f = managedSourceFixture();
    let entered!: () => void, release!: () => void;
    const starting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const source = f.input.sourceRecovery!;
    const wrapped = {
      prepare: async () => {
        if (operation === "prepare_source") {
          entered();
          await held;
        }
        return f.control;
      },
      paused: async () => {
        if (operation === "source_paused") {
          entered();
          await held;
        }
      },
      confirmed: source.confirmed,
    };
    f.lease.release();
    const lease = f.owners.register({ ...f.input, sourceRecovery: wrapped });
    lease.bindAgent("source-agent");
    lease.observeRequest("task-message");
    lease.yieldRequest("task-message");
    lease.acknowledgeNativeGoal();
    const ready = f.owners.handle({ ...f.request, nativeGoalTransferV1: true });
    if (ready.kind !== "ready") throw Error("Expected source");
    const base = { ...f.target, revision: ready.revision };
    const prepare = {
      ...base,
      operation: "prepare_source" as const,
      recoveryRevision: "native-revision",
    };
    if (operation === "source_paused") await f.owners.handleAsync(prepare);
    const pending = f.owners.handleAsync(
      operation === "prepare_source"
        ? prepare
        : { ...base, operation, control: f.control, pausedRevision: 1 },
    );
    await starting;
    f.controller.abort();
    release();
    expect(await pending).toMatchObject({ kind: "blocked", reason: "canceled" });
    expect(
      await f.owners.handleAsync({ ...base, operation: "admit", requestId: "must-not-start" }),
    ).toMatchObject({ kind: "blocked", reason: "canceled" });
  },
);
