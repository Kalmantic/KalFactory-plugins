import { createHash } from "node:crypto";
import {
  assertRecoveredManagedPiGoal,
  type ManagedPiAttempt,
} from "../engine/managed-pi-attempt.shared";
import type { StationSourceRecovery } from "./station-recovery-owner.server";
import { managedPiAttemptId } from "../engine/managed-pi-attempt.server";
import type { ManagedPiJournal, StationRunRequest, StationRunResult } from "../ports.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  FactorySessionGoal,
  HostedAgent,
} from "./agent-host.shared";

export class ManagedPiUncertainError extends Error {
  constructor(
    message = "The Pi goal or turn could not be confirmed. Manual recovery is required.",
  ) {
    super(message);
    this.name = "ManagedPiUncertainError";
  }
}

type ManagedPiCreationStage = "reservation" | "host_creation" | "goal_inspection" | "checkpoint";

const creationStageExplanation: Record<ManagedPiCreationStage, string> = {
  reservation: "The Pi attempt reservation could not be confirmed.",
  host_creation: "The Pi host creation outcome could not be confirmed.",
  goal_inspection: "The created Pi goal acknowledgement could not be inspected.",
  checkpoint: "The Pi goal acknowledgement could not be saved by the Factory.",
};

function managedPiCreateFailure(
  error: unknown,
  stage: ManagedPiCreationStage,
): ManagedPiUncertainError {
  // This only improves the explanation. The attempt remains uncertain: error
  // text is not proof that the process tree is quiescent and must never permit
  // automatic retry or failover.
  if (
    error instanceof Error &&
    error.message.includes(
      "Factory-managed Pi goal context cannot safely load required MCP extensions yet.",
    )
  ) {
    return new ManagedPiUncertainError(
      "The required Pi MCP tools are not supported in Factory-managed goals. Choose a different provider for a new Factory. Manual recovery is required for this attempt before continuing.",
    );
  }
  return new ManagedPiUncertainError(
    `${creationStageExplanation[stage]} Manual recovery is required.`,
  );
}

type ManagedPiTerminalReceipt = Extract<
  Awaited<ReturnType<NonNullable<HostedAgent["managedPi"]>["waitTurn"]>>,
  { status: "settled" }
>["receipt"];

export function assertManagedPiTerminalReceipt(
  goal: { goalId: string; generation: number },
  turn: { dispatchId: string; turnId: string },
  terminal: ManagedPiTerminalReceipt,
): void {
  if (
    terminal.version !== 1 ||
    terminal.dispatchId !== turn.dispatchId ||
    terminal.goalId !== goal.goalId ||
    terminal.generation !== goal.generation ||
    terminal.turnId !== turn.turnId ||
    !["completed", "failed", "canceled"].includes(terminal.outcome)
  )
    throw new ManagedPiUncertainError(
      "The terminal receipt did not match the admitted turn (version, dispatch, goal, generation, turn id or outcome).",
    );
}

/** Create only after a durable reservation; every turn is admitted and settled separately. */
export async function createManagedPiAgent(input: {
  host: AgentHost;
  create: AgentCreateRequest;
  goal: FactorySessionGoal & { scope: "station" };
  journal: ManagedPiJournal;
  request: StationRunRequest;
  signal: AbortSignal;
  recovery?: ManagedPiAttempt;
}): Promise<{
  agent: HostedAgent;
  completion: NonNullable<StationRunResult["managedPi"]>;
  recovery: StationSourceRecovery;
}> {
  const { goal, journal, request } = input;
  if (
    !request.targetTaskGeneration ||
    !request.authority ||
    request.stationId !== goal.stationId ||
    request.factoryId !== goal.factoryId
  )
    throw new ManagedPiUncertainError();
  const identity = {
    factoryId: goal.factoryId,
    stationId: goal.stationId,
    engineGeneration: request.targetTaskGeneration,
    providerGeneration: goal.generation,
    goalId: goal.goalId,
  };
  const attemptId = managedPiAttemptId(identity);
  let hosted: HostedAgent;
  let revision: number;
  let sourceSessionId: string;
  let creationStage: ManagedPiCreationStage = "reservation";
  try {
    const reservation = {
      version: 1 as const,
      ...identity,
      attemptId,
      provider: input.create.provider,
      authority: request.authority,
      objectiveDigest: goal.objectiveDigest,
      ...(request.managedPiCheckerFinalSource
        ? { checkerFinalSource: request.managedPiCheckerFinalSource }
        : {}),
    };
    if (input.recovery) {
      const recovered = input.recovery;
      if (
        recovered.phase !== "active" ||
        recovered.turns.some((turn) => turn.phase !== "settled") ||
        !recovered.agentId ||
        Object.entries(reservation).some(
          ([key, value]) =>
            JSON.stringify(recovered[key as keyof ManagedPiAttempt]) !== JSON.stringify(value),
        )
      )
        throw new ManagedPiUncertainError();
    } else {
      await journal.reserve(reservation);
    }
    if (input.signal.aborted) throw new ManagedPiUncertainError();
    creationStage = "host_creation";
    hosted = input.recovery
      ? input.host.ref(input.recovery.agentId!)
      : await input.host.create({
          ...input.create,
          systemPrompt: undefined,
          factorySessionGoal: goal,
          factorySessionAttempt: { version: 1, attemptId },
        });
    if (input.recovery && hosted.id !== input.recovery.agentId) throw new ManagedPiUncertainError();
    creationStage = "goal_inspection";
    if (input.signal.aborted) throw new ManagedPiUncertainError();
    if (!hosted.managedPi) throw new Error("Managed Pi controls unavailable");
    const ack = await hosted.managedPi.getGoal();
    creationStage = "checkpoint";
    if (input.signal.aborted) throw new ManagedPiUncertainError();
    if (input.recovery) assertRecoveredManagedPiGoal(input.recovery, ack, "active");
    const saved = input.recovery ?? (await journal.created(attemptId, hosted.id, ack));
    if (saved.goalRevision === undefined) throw new Error("Goal revision unavailable");
    revision = saved.goalRevision;
    sourceSessionId = ack.sessionId;
  } catch (error) {
    if (error instanceof ManagedPiUncertainError) throw error;
    throw managedPiCreateFailure(error, creationStage);
  }
  const native = hosted.managedPi!;
  const recordedTurns = [...(input.recovery?.turns ?? [])];
  let recordedIndex = 0;
  let pending: { dispatchId: string; turnId: string; recorded?: true } | undefined;
  let lastTerminal: ManagedPiTerminalReceipt | undefined;
  let lastMessageId: string | undefined;
  let handingOff = false,
    retired = false;
  const agent: HostedAgent = {
    id: hosted.id,
    managedPi: native,
    ...(hosted.recoverQuota ? { recoverQuota: hosted.recoverQuota.bind(hosted) } : {}),
    async send(text, options) {
      try {
        if (pending || input.signal.aborted || options.activeTurnBehavior || handingOff || retired)
          throw new ManagedPiUncertainError();
        const dispatchId = `factory-turn-${createHash("sha256")
          .update(JSON.stringify([attemptId, options.messageId]))
          .digest("hex")}`;
        const digest = createHash("sha256").update(text, "utf8").digest("hex");
        const recorded = recordedTurns[recordedIndex];
        if (recorded) {
          if (
            recorded.phase !== "settled" ||
            recorded.dispatchId !== dispatchId ||
            recorded.promptDigest !== digest
          )
            throw new ManagedPiUncertainError();
          pending = { dispatchId, turnId: recorded.turnId, recorded: true };
          recordedIndex += 1;
          lastMessageId = options.messageId;
          return;
        }
        await journal.prepareTurn(attemptId, dispatchId, digest);
        if (input.signal.aborted) throw new ManagedPiUncertainError();
        const started = await native.startTurn({
          version: 1,
          dispatchId,
          goalId: goal.goalId,
          generation: goal.generation,
          expectedRevision: revision,
          prompt: text,
          messageId: options.messageId,
        });
        await journal.admitted(attemptId, dispatchId, started.turnId);
        pending = { dispatchId, turnId: started.turnId };
        lastMessageId = options.messageId;
      } catch (error) {
        throw new ManagedPiUncertainError(
          `The Pi goal or turn could not be confirmed. Manual recovery is required. Turn admission failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    async waitForFinish(timeoutMs) {
      try {
        const turn = pending;
        if (!turn || input.signal.aborted)
          throw new ManagedPiUncertainError("The turn wait was aborted.");
        const windowMs = timeoutMs ?? 60_000;
        let deadline = Date.now() + windowMs;
        let terminal: Extract<
          Awaited<ReturnType<typeof native.waitTurn>>,
          { status: "settled" }
        >["receipt"];
        for (;;) {
          const remaining = deadline - Date.now();
          if (input.signal.aborted) throw new ManagedPiUncertainError("The turn wait was aborted.");
          if (remaining <= 0)
            throw new ManagedPiUncertainError("The turn wait deadline was exceeded.");
          const observation = await native.waitTurn({
            version: 1,
            dispatchId: turn.dispatchId,
            goalId: goal.goalId,
            generation: goal.generation,
            expectedTurnId: turn.turnId,
            timeoutMs: Math.min(30_000, remaining),
          });
          // A pending observation means the turn is alive: refresh the wait
          // window. The station deadline still bounds the whole station, so
          // this only stops a live turn from tripping the per-wait deadline.
          if (observation.status === "pending") {
            deadline = Date.now() + windowMs;
            continue;
          }
          if (observation.status !== "settled") throw new ManagedPiUncertainError();
          terminal = observation.receipt;
          break;
        }
        assertManagedPiTerminalReceipt(goal, turn, terminal);
        if (!turn.recorded) await journal.settled(attemptId, turn.dispatchId, turn.turnId);
        if (input.signal.aborted) throw new ManagedPiUncertainError();
        pending = undefined;
        lastTerminal = terminal;
        return {
          status: terminal.outcome === "completed" ? "idle" : "error",
          error: terminal.error,
          lastMessage: terminal.resultText,
          usage: null,
        };
      } catch (error) {
        throw new ManagedPiUncertainError(
          `The Pi goal or turn could not be confirmed. Manual recovery is required. Turn settlement failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    async cancel() {
      throw new ManagedPiUncertainError();
    },
    async archive() {
      throw new ManagedPiUncertainError();
    },
    refresh: () => hosted.refresh(),
    current: () => hosted.current(),
  };
  return {
    agent,
    recovery: {
      async prepare(control) {
        if (
          input.signal.aborted ||
          pending ||
          retired ||
          !lastTerminal ||
          lastTerminal.outcome !== "failed" ||
          !control.sourceRequestId ||
          control.sourceRequestId !== lastMessageId ||
          recordedIndex !== recordedTurns.length
        )
          throw new ManagedPiUncertainError();
        const nativeState = await native.getGoal();
        if (
          input.signal.aborted ||
          nativeState.status !== "active" ||
          nativeState.revision !== revision ||
          nativeState.sessionId !== sourceSessionId ||
          nativeState.goalId !== goal.goalId ||
          nativeState.generation !== goal.generation ||
          nativeState.objectiveDigest !== goal.objectiveDigest
        )
          throw new ManagedPiUncertainError();
        handingOff = true;
        const pauseCommandId = `factory-quota-pause-${createHash("sha256")
          .update(
            JSON.stringify([
              attemptId,
              control.failureId,
              control.sourceRequestId,
              control.targetModel,
            ]),
          )
          .digest("hex")}`;
        const saved = await journal.prepareHandoff(
          attemptId,
          {
            failureId: control.failureId,
            sourceRequestId: control.sourceRequestId,
            targetBinding: control.targetModel,
            pauseCommandId,
          },
          lastTerminal,
        );
        if (input.signal.aborted || !saved.handoff) throw new ManagedPiUncertainError();
        return {
          goalId: goal.goalId,
          generation: goal.generation,
          sessionId: sourceSessionId,
          expectedRevision: saved.handoff.sourceGoalRevision,
          commandId: saved.handoff.pauseCommandId,
          recoveryRevision: control.recoveryRevision,
        };
      },
      async paused(control) {
        if (
          input.signal.aborted ||
          !handingOff ||
          retired ||
          control.control.sessionId !== sourceSessionId ||
          control.control.goalId !== goal.goalId ||
          control.control.generation !== goal.generation
        )
          throw new ManagedPiUncertainError();
        const saved = await journal.pausedHandoff(attemptId, {
          version: 1,
          goalId: goal.goalId,
          generation: goal.generation,
          objectiveDigest: goal.objectiveDigest,
          sessionId: sourceSessionId,
          status: "paused",
          revision: control.pausedRevision,
          visibility: "branch-visible",
        });
        if (saved.goalRevision === undefined) throw new ManagedPiUncertainError();
        revision = saved.goalRevision;
      },
      async confirmed(receipt) {
        if (input.signal.aborted || !handingOff) throw new ManagedPiUncertainError();
        await journal.confirmedHandoff(attemptId, receipt);
        retired = true;
      },
    },
    completion: {
      attemptId,
      assertResultReady() {
        if (
          input.signal.aborted ||
          pending ||
          handingOff ||
          retired ||
          recordedIndex !== recordedTurns.length
        )
          throw new ManagedPiUncertainError();
      },
      completeGoal: (transition) => native.transitionGoal(transition),
    },
  };
}
