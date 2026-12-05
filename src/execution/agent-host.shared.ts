export interface HostedAgentSnapshot {
  id: string;
  workspaceId?: string | null;
  cwd?: string | null;
  status: "initializing" | "idle" | "running" | "error" | "closed";
  labels: Record<string, string>;
  provider: string;
  attentionReason: "finished" | "error" | "permission" | null;
  lastError?: string;
  /** Durable ownership fence; independent of the current display error. */
  workerCleanupUnconfirmed?: true;
  /** Native goal may schedule another turn even while the daemon displays idle. */
  nativeGoalUnsettled?: true;
}

export interface AgentTurnResult {
  status: "idle" | "error" | "permission" | "timeout";
  error: string | null;
  lastMessage: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
  canceled?: { turnId: string };
  /** The station runner ended the wait: the turn gave no output past the stall limit. */
  stalled?: true;
}

interface FactorySessionGoalBase {
  version: 1;
  goalId: string;
  generation: number;
  objective: string;
  objectiveDigest: string;
}

export type FactorySessionGoal =
  | (FactorySessionGoalBase & { scope: "station"; factoryId: string; stationId: string })
  | (FactorySessionGoalBase & { scope: "intake"; intakeId: string })
  | (FactorySessionGoalBase & { scope: "governor"; factoryId: string });

export interface AgentCreateRequest {
  provider: string;
  cwd: string;
  workspaceId?: string;
  parentAgentId?: string;
  title?: string;
  labels: Record<string, string>;
  openkalsTools: "none";
  outputSchema?: Record<string, unknown>;
  autoArchive: false;
  modeId?: string;
  thinkingOptionId?: string;
  systemPrompt?: string;
  /** Structured Pi goal; the host must positively acknowledge it before returning. */
  factorySessionGoal?: FactorySessionGoal;
  factorySessionAttempt?: { version: 1; attemptId: string };
}

export interface AgentSendOptions {
  outputSchema?: Record<string, unknown>;
  messageId: string;
  activeTurnBehavior?: "interrupt" | "steer";
}

export interface HostedAgent {
  readonly id: string;
  nativeCodexGoal?: {
    start(input: { goalId: string; objective: string; deferActivation?: boolean }): Promise<void>;
    complete(input: { goalId: string; objective: string }): Promise<void>;
  };
  managedPi?: {
    getGoal(): Promise<import("../engine/managed-pi-attempt.shared").ManagedPiGoalState>;
    transitionGoal(input: {
      goalId: string;
      generation: number;
      expectedRevision: number;
      commandId: string;
      status: "active" | "paused" | "blocked" | "completed";
    }): Promise<import("../engine/managed-pi-attempt.shared").ManagedPiGoalState>;
    startTurn(input: {
      version: 1;
      dispatchId: string;
      goalId: string;
      generation: number;
      expectedRevision: number;
      prompt: string;
      messageId?: string;
    }): Promise<{ turnId: string }>;
    stopTurn(input: {
      version: 1;
      dispatchId: string;
      goalId: string;
      generation: number;
      expectedTurnId: string;
    }): Promise<{ status: "settled" | "refused" | "not_running" }>;
    waitTurn(input: {
      version: 1;
      dispatchId: string;
      goalId: string;
      generation: number;
      expectedTurnId?: string;
      expectedPromptDigest?: string;
      timeoutMs: number;
    }): Promise<
      | { status: "pending" }
      | {
          status: "settled";
          receipt: {
            version: 1;
            dispatchId: string;
            goalId: string;
            generation: number;
            turnId: string;
            outcome: "completed" | "failed" | "canceled";
            resultText: string | null;
            error: string | null;
          };
        }
    >;
  };
  send(text: string, options: AgentSendOptions): Promise<void>;
  /** Calls back on every stream event (text, tool call, tool result). Returns the unsubscribe. */
  onActivity?(handler: () => void): () => void;
  waitForFinish(timeoutMs?: number): Promise<AgentTurnResult>;
  recoverQuota?(input: {
    expectedMessageId: string;
  }): ReturnType<NonNullable<import("@openkals/client").openKalsAgentHandle["recoverQuota"]>>;
  /** Historical proof only; must never reconnect to the native provider. */
  inspectRecoveryHandoff?(input: {
    requestId: string;
  }): ReturnType<
    NonNullable<import("@openkals/client").openKalsAgentHandle["inspectRecoveryHandoff"]>
  >;
  inspectRecoveryTurnResult?(input: {
    requestId: string;
  }): ReturnType<
    NonNullable<import("@openkals/client").openKalsAgentHandle["inspectRecoveryTurnResult"]>
  >;
  inspectRetainedRecoveryTurn?(input: {
    requestId: string;
  }): ReturnType<
    NonNullable<import("@openkals/client").openKalsAgentHandle["inspectRetainedRecoveryTurn"]>
  >;
  reconcileRecoveryResult?(input: {
    requestId: string;
  }): ReturnType<
    NonNullable<import("@openkals/client").openKalsAgentHandle["reconcileRecoveryResult"]>
  >;
  inspectRecoveryGoalSettlement?(input: {
    requestId: string;
  }): ReturnType<
    NonNullable<import("@openkals/client").openKalsAgentHandle["inspectRecoveryGoalSettlement"]>
  >;
  completeRecoveryGoal?(input: {
    requestId: string;
    fence: string;
  }): ReturnType<
    NonNullable<import("@openkals/client").openKalsAgentHandle["completeRecoveryGoal"]>
  >;
  cancel(): Promise<void>;
  /** Conditional shutdown and archival; no later writer may start without its receipt. */
  retire?(input: {
    expectedMessageId: string;
    expectedBinding: string;
  }): Promise<
    { kind: "retired"; archivedAt: string } | { kind: "changed" } | { kind: "unconfirmed" }
  >;
  archive(): Promise<void>;
  refresh(): Promise<HostedAgentSnapshot | null>;
  current(): HostedAgentSnapshot | null;
}

export interface AgentHost {
  assertPromptOutputSchemaSupport?(): void;
  recoveryCoordination?: "daemon";
  supportsManagedPiGoals?(): Promise<boolean>;
  create(request: AgentCreateRequest): Promise<HostedAgent>;
  list(options?: {
    includeArchived?: boolean;
    labels?: Record<string, string>;
  }): Promise<HostedAgentSnapshot[]>;
  ref(id: string): HostedAgent;
}
