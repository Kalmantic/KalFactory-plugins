import type { FactoryStatus } from "./contracts.shared";

export type FloorComposerSlot = "start" | "steer" | "new-run";

export type FloorComposerKind = "idle" | "send" | "steer" | "stop";

export interface FloorComposerAction {
  kind: FloorComposerKind;
  placeholder: string;
  submitLabel: string;
  submitEnabled: boolean;
}

export const START_PLACEHOLDER = "A goal, or a pull request URL";
export const STEER_PLACEHOLDER = "Steer the running Factory";
export const NEW_RUN_PLACEHOLDER = "A new goal, or a pull request URL";

export function isLiveFactoryStatus(status: FactoryStatus | null | undefined): boolean {
  return (
    status === "forming" ||
    status === "running" ||
    status === "needs_attention" ||
    status === "waiting_for_provider"
  );
}

export function isSettledFactoryStatus(status: FactoryStatus | null | undefined): boolean {
  return (
    status === "verified" ||
    status === "verified_with_gaps" ||
    status === "delivered_single_path" ||
    status === "failed" ||
    status === "archived"
  );
}

export function floorComposerSlot(
  status: FactoryStatus | null | undefined,
  options?: { workerStationsComplete?: boolean },
): FloorComposerSlot {
  if (status == null) {
    return "start";
  }
  if (options?.workerStationsComplete) {
    return "new-run";
  }
  if (isLiveFactoryStatus(status)) {
    return "steer";
  }
  return "new-run";
}

export function shouldBindFactoryFloorStartComposer(
  slot: FloorComposerSlot,
  options?: { hasSteerAgent?: boolean; requiresManualRecovery?: boolean },
): boolean {
  if (slot === "start" || slot === "new-run") {
    return true;
  }
  // Live steer without a station agent yet: keep the start field bound so the
  // host composer does not spin on a null slot. Unbind only once a steer agent
  // exists (host then prefers that agent). new-run still binds even with leftover agents.
  if (slot === "steer") {
    // Retained Pi work cannot use ordinary station messaging. Keep the disabled
    // plugin binding mounted while the recovery decision offers diagnostics.
    return options?.requiresManualRecovery === true || options?.hasSteerAgent !== true;
  }
  return false;
}

export function shouldLeaveDeliveredRunOnComposerSend(slot: FloorComposerSlot): boolean {
  return slot === "new-run";
}

export function deliveredRunResumeAfterComposerSend(snapshot: {
  factoryId: string;
  status: FactoryStatus;
  goal: string;
}): {
  resumeItems: { factoryId: string; status: FactoryStatus; goal: string }[];
  recover: "fresh";
} {
  return {
    resumeItems: [
      {
        factoryId: snapshot.factoryId,
        status: snapshot.status,
        goal: snapshot.goal,
      },
    ],
    recover: "fresh",
  };
}

export function floorComposerAction(input: {
  status: FactoryStatus | null | undefined;
  text: string;
  canSteer?: boolean;
  workerStationsComplete?: boolean;
}): FloorComposerAction {
  const text = input.text.trim();
  if (input.status == null) {
    return sendAction(START_PLACEHOLDER, text);
  }
  if (input.workerStationsComplete || !isLiveFactoryStatus(input.status)) {
    return sendAction(NEW_RUN_PLACEHOLDER, text);
  }
  return liveComposerAction(text, input.canSteer !== false);
}

function liveComposerAction(text: string, canSteer: boolean): FloorComposerAction {
  if (!text || !canSteer) {
    return {
      kind: "idle",
      placeholder: STEER_PLACEHOLDER,
      submitLabel: "Steer",
      submitEnabled: false,
    };
  }
  return {
    kind: "steer",
    placeholder: STEER_PLACEHOLDER,
    submitLabel: "Steer",
    submitEnabled: true,
  };
}

export function floorSteerSubmitKind(action: FloorComposerAction): "interrupt" | "steer" | null {
  if (action.kind === "stop") {
    return "interrupt";
  }
  if (action.kind === "steer") {
    return "steer";
  }
  return null;
}

function sendAction(placeholder: string, text: string): FloorComposerAction {
  if (!text) {
    return {
      kind: "idle",
      placeholder,
      submitLabel: "Send",
      submitEnabled: false,
    };
  }
  return {
    kind: "send",
    placeholder,
    submitLabel: "Send",
    submitEnabled: true,
  };
}
