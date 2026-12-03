import { createHash } from "node:crypto";
import type { AgentRecoveryOwnerRequest, AgentRecoveryOwnerReply } from "@openkals/plugin/server";
import type { CoworkerRun } from "./run-contracts.shared";
import type { CoworkerRunService } from "./run-service.server";
import { assertCoworkerRunRoot } from "./run-evidence.server";

type Service = Pick<CoworkerRunService, "store" | "ports" | "settle">;
type Block = Extract<AgentRecoveryOwnerReply, { kind: "blocked" }>;
function blocked(reason: Block["reason"], message: string): Block {
  return { kind: "blocked", reason, message };
}
function revision(run: CoworkerRun): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        run.fingerprint,
        run.agentId,
        run.workspaceId,
        run.rootIdentity,
        run.systemPrompt,
        run.executionModel ?? run.model,
      ]),
    )
    .digest("hex");
}
function ready(run: CoworkerRun): AgentRecoveryOwnerReply {
  return {
    kind: "ready",
    revision: revision(run),
    allowedModels: null,
    constraints: {
      goal: {
        kind: "recorded",
        id: run.id,
        revision: run.fingerprint,
        objective: run.task,
        status: "active",
      },
      tokens: { kind: "unbounded" },
      spendMicros: { kind: "unbounded" },
      attempts: { kind: "unbounded" },
      deadline: { kind: "unbounded" },
      pin: { kind: "preferred", binding: run.model },
      allowedModels: null,
      independentReview: { required: false, authorClass: null },
    },
  };
}

async function loadRun(
  service: Service,
  input: AgentRecoveryOwnerRequest,
): Promise<CoworkerRun | Block> {
  let run = await service.store.get(input.ownerId);
  if (!run) return blocked("owner_not_checked", "This coworker run is not recorded.");
  if (!run.agentId && run.createIntent) {
    // A native startup quota event can precede the original creation RPC's
    // acknowledgement. Join that existing job; never issue another creation.
    await service.settle(run.id);
    run = await service.store.get(input.ownerId);
    if (!run) return blocked("owner_not_checked", "This coworker run is not recorded.");
  }
  if (!run.agentId && run.createIntent) {
    const found = await service.ports.findAgents(run.id);
    if (
      found.length === 1 &&
      found[0]!.id === input.agentId &&
      found[0]!.workspaceId === run.workspaceId
    )
      run = await service.store.update(run.id, run.revision, {
        agentId: input.agentId,
        phase: "observing",
      });
  }
  if (
    run.agentId !== input.agentId ||
    run.workspaceId !== input.workspaceId ||
    run.directory !== input.cwd ||
    createHash("sha256").update(run.systemPrompt).digest("hex") !== input.systemPromptSha256
  )
    return blocked(
      "context_not_recorded",
      "The conversation, workspace or captured role does not match this coworker run.",
    );
  await assertCoworkerRunRoot(run);
  return run;
}

async function inspect(
  service: Service,
  run: CoworkerRun,
  input: AgentRecoveryOwnerRequest,
): Promise<Block | null> {
  if (run.stopRequested || run.status === "stopped")
    return blocked(
      "canceled",
      "This coworker was stopped. Retained files and the conversation are unchanged.",
    );
  if (run.status === "completed")
    return blocked("paused", "This coworker run is already complete.");
  const agent = await service.ports.agent(input.agentId);
  if (!agent || agent.workspaceId !== run.workspaceId)
    return blocked("context_not_recorded", "The recorded coworker conversation is unavailable.");
  if (agent.workerCleanupUnconfirmed)
    return blocked("cleanup_unconfirmed", "Previous coworker work cleanup is not confirmed.");
  if (agent.model !== input.sourceModel)
    return blocked(
      "context_not_recorded",
      "The conversation model changed before recovery admission.",
    );
  return null;
}

async function settle(
  service: Service,
  run: CoworkerRun,
  input: Extract<AgentRecoveryOwnerRequest, { operation: "settle" }>,
): Promise<AgentRecoveryOwnerReply | null> {
  const recovery = run.recovery;
  if (!recovery || recovery.failureId !== input.failureId) return { kind: "recorded" };
  if (input.targetModel && input.targetModel !== recovery.targetModel)
    return blocked("owner_not_checked", "The recovery acknowledgement names a different model.");
  const stopped = run.status === "stopped";
  const retainedStatus = stopped || run.status === "completed" ? run.status : null;
  const next = await service.store.update(run.id, run.revision, {
    recovery: { ...recovery, phase: input.outcome, message: input.message, reason: input.reason },
    ...(input.outcome === "healed" ? { executionModel: recovery.targetModel } : {}),
    status: retainedStatus ?? (input.outcome === "healed" ? "working" : "needs_input"),
    reason: run.stopRequested
      ? (run.reason ?? "Stopped. The conversation and partial files are retained.")
      : input.message,
  });
  return next.revision === run.revision + 1 ? { kind: "recorded" } : null;
}

/** The host owns failure evidence and native startup; this owner admits its captured task. */
export async function recoverCoworkerRun(
  service: Service,
  input: AgentRecoveryOwnerRequest,
): Promise<AgentRecoveryOwnerReply> {
  if (input.operation === "prepare_source" || input.operation === "source_paused")
    return blocked(
      "owner_not_checked",
      "Managed source journal controls belong to Factory stations.",
    );
  if (input.operation === "verify")
    return blocked(
      "owner_not_checked",
      "Factory dispatch verification is unavailable for coworker runs.",
    );
  for (let attempt = 0; attempt < 4; attempt++) {
    const loaded = await loadRun(service, input);
    if ("kind" in loaded) return loaded;
    const run = loaded;
    if (input.operation === "settle") {
      const result = await settle(service, run, input);
      if (result) return result;
      continue;
    }
    const withheld = await inspect(service, run, input);
    if (withheld) return withheld;
    const pending = run.recovery;
    if (pending?.phase === "admitted" || pending?.phase === "uncertain") {
      if (
        pending.failureId !== input.failureId &&
        [pending.sourceModel, pending.targetModel].includes(input.sourceModel)
      ) {
        // A newer daemon terminal event proves which retained conversation is
        // current. A stale acknowledgement must not overwrite its next admission.
        await service.store.update(run.id, run.revision, {
          executionModel: input.sourceModel,
          recovery: {
            ...pending,
            phase: "blocked",
            message: "A newer confirmed conversation failure superseded this attempt.",
          },
        });
        continue;
      }
      if (
        input.operation === "admit" &&
        pending.failureId === input.failureId &&
        pending.requestId === input.requestId &&
        pending.targetModel === input.targetModel &&
        pending.phase === "admitted"
      )
        return ready(run);
      return blocked(
        "owner_not_checked",
        "Recovery startup is not yet acknowledged. Automatic replay is withheld.",
      );
    }
    if ((run.executionModel ?? run.model) !== input.sourceModel)
      return blocked(
        "context_not_recorded",
        "The conversation does not use the model acknowledged for this run.",
      );
    if (input.operation === "inspect") return ready(run);
    if (input.revision !== revision(run))
      return blocked("canceled", "Newer coworker activity replaced this recovery attempt.");
    const next = await service.store.update(run.id, run.revision, {
      recovery: {
        failureId: input.failureId,
        requestId: input.requestId,
        sourceModel: input.sourceModel,
        targetModel: input.targetModel,
        phase: "admitted",
        message: `Recovering from ${input.sourceModel} to ${input.targetModel}.`,
      },
      status: "working",
      reason: `Recovering from ${input.sourceModel} to ${input.targetModel}.`,
    });
    if (next.revision === run.revision + 1) return ready(next);
  }
  return blocked(
    "owner_not_checked",
    "Coworker activity changed while recording recovery. No replacement was authorized.",
  );
}
