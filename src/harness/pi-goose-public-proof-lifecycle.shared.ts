export const WORKFLOW_TERMINAL_STATUSES = new Set([
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
  "failed",
  "archived",
]);

export type ActorObservation = {
  status: "initializing" | "idle" | "running" | "error" | "closed";
  activeTurn?: unknown;
  pendingPermissions: unknown[];
};

export type SettlementObservation = {
  workflowStatus: string;
  actors: ActorObservation[];
  attempts: Array<{ status: string; hasForegroundTurn: boolean }>;
};

export type ManagedAttemptObservation = {
  phase: string;
  agentId?: string;
  providerGeneration: number;
  turns: Array<{ phase: string }>;
};

export type PiActorIdentity = { id: string; generation?: string };

export function reconcileManagedAttempts(
  attempts: ManagedAttemptObservation[],
  actors: PiActorIdentity[],
): Array<{ status: string; hasForegroundTurn: boolean }> {
  const result = attempts.map((attempt) => {
    const exactActors = attempt.agentId
      ? actors.filter(
          (actor) =>
            actor.id === attempt.agentId && actor.generation === String(attempt.providerGeneration),
        )
      : [];
    const created = attempt.phase !== "reserved";
    const identityUncertain = created && exactActors.length !== 1;
    const lastTurn = attempt.turns.at(-1);
    return {
      status: identityUncertain ? "uncertain" : attempt.phase,
      hasForegroundTurn: lastTurn?.phase === "pending" || lastTurn?.phase === "running",
    };
  });
  for (const actor of actors) {
    const matches = attempts.filter(
      (attempt) =>
        attempt.agentId === actor.id && actor.generation === String(attempt.providerGeneration),
    );
    if (matches.length !== 1) result.push({ status: "uncertain", hasForegroundTurn: false });
  }
  return result;
}

export type OwnershipDecision =
  | { kind: "observe"; reason: "workflow_live" | "actors_live" | "checkpoint_live" }
  | { kind: "settled_terminal"; productSucceeded: boolean };

const UNSETTLED_ATTEMPT_STATUSES = new Set([
  "pending",
  "reserved",
  "running",
  "receipt_accepted",
  "uncertain",
]);

export function decideOwnership(observation: SettlementObservation): OwnershipDecision {
  if (!WORKFLOW_TERMINAL_STATUSES.has(observation.workflowStatus)) {
    return { kind: "observe", reason: "workflow_live" };
  }
  if (
    observation.actors.some(
      (actor) =>
        actor.status === "initializing" ||
        actor.status === "running" ||
        actor.activeTurn != null ||
        actor.pendingPermissions.length > 0,
    )
  ) {
    return { kind: "observe", reason: "actors_live" };
  }
  if (
    observation.attempts.some(
      (attempt) =>
        UNSETTLED_ATTEMPT_STATUSES.has(attempt.status) ||
        (attempt.status === "active" && attempt.hasForegroundTurn),
    )
  ) {
    return { kind: "observe", reason: "checkpoint_live" };
  }
  if (
    observation.workflowStatus === "verified" &&
    (observation.attempts.length === 0 ||
      observation.attempts.some((attempt) => attempt.status !== "completed"))
  ) {
    return { kind: "observe", reason: "checkpoint_live" };
  }
  return {
    kind: "settled_terminal",
    productSucceeded: observation.workflowStatus === "verified",
  };
}

export async function handleLiveObservationWindow(effects: {
  record: () => Promise<void>;
  closeOwner: () => Promise<void>;
  submitAcceptOrStart: () => Promise<void>;
}): Promise<void> {
  await effects.record();
}

export function admissionFailureDisposition(
  admissionStarted: boolean,
): { closeOwner: true } | { closeOwner: false; retryAdmission: false; inspectOwnedContext: true } {
  return admissionStarted
    ? { closeOwner: false, retryAdmission: false, inspectOwnedContext: true }
    : { closeOwner: true };
}

export function permissionAdmissionOpen(stopRequested: boolean, ownerStopping: boolean): boolean {
  return !stopRequested && !ownerStopping;
}

export const OWNER_STOP_EXIT_CODE = 24;

export function isExactOwnerStopCommand(line: string, runNonce: string): boolean {
  return line.trim() === `stop-owner ${runNonce}`;
}

export function onceAsync(action: () => Promise<void>): () => Promise<void> {
  let result: Promise<void> | null = null;
  return () => {
    result ??= action();
    return result;
  };
}

export function shouldSubmitAcceptPlan(input: {
  pendingDecisionId?: string;
  submitted: boolean;
  securityFailure: boolean;
  ownerStopping: boolean;
}): boolean {
  return (
    input.pendingDecisionId === "accept_plan" &&
    !input.submitted &&
    !input.securityFailure &&
    !input.ownerStopping
  );
}

export function canonicalPathsOverlap(left: string, right: string): boolean {
  const contains = (candidate: string, owner: string) => {
    const relative = candidate === owner ? "" : candidate.slice(owner.length + 1);
    return candidate === owner || (candidate.startsWith(`${owner}/`) && relative.length > 0);
  };
  return contains(left, right) || contains(right, left);
}

type PermissionShellRequest = {
  name: string;
  detail?: unknown;
};

export function strictPermissionShellCommand(
  request: PermissionShellRequest,
  canonicalCwd: string,
): string | null {
  if (typeof request.detail !== "object" || request.detail === null) return null;
  const detail = request.detail as Record<string, unknown>;
  if (detail.type === "shell") {
    if (typeof detail.command !== "string") return null;
    if (detail.cwd !== undefined && detail.cwd !== canonicalCwd) return null;
    return detail.command;
  }
  if (detail.type !== "unknown") return null;
  if (typeof detail.input !== "object" || detail.input === null || Array.isArray(detail.input)) {
    return null;
  }
  const keys = Object.keys(detail.input);
  if (keys.length !== 1 || keys[0] !== "command") return null;
  const command = (detail.input as { command?: unknown }).command;
  if (typeof command !== "string" || request.name !== `shell · ${command}`) return null;
  return command;
}

export function matchesExactPermissionShellCommand(
  request: PermissionShellRequest,
  expectedCommand: string,
  canonicalCwd: string,
): boolean {
  return strictPermissionShellCommand(request, canonicalCwd) === expectedCommand;
}
