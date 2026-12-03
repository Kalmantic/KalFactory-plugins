import type { FactoryStationControlState } from "./factory-station-control.shared";

export interface StationControlsScope {
  key: string;
  cwd: string;
  workspaceId: string;
  factoryId: string;
  activityRevision: number;
}

function newStationControlSessionNonce(): string {
  const crypto = globalThis.crypto;
  if (crypto?.randomUUID) {
    return crypto.randomUUID();
  }
  const bytes = new Uint32Array(2);
  if (crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
    return `${bytes[0]!.toString(36)}${bytes[1]!.toString(36)}`;
  }
  return `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

export function createStationControlCommandIdAllocator(
  sessionNonce = newStationControlSessionNonce(),
) {
  let commandNonce = 0;
  return (input: { kind: string; stationId: string }): string => {
    commandNonce += 1;
    return `station_${sessionNonce}_${input.kind}_${String(commandNonce)}`;
  };
}

const nextStationControlCommandIdForSession = createStationControlCommandIdAllocator();

export function stationControlInFlightKey(
  scope: StationControlsScope,
  stationId: string,
  generation: number,
): string {
  return `${scope.key}:${stationId}:${String(generation)}`;
}

export function nextStationControlCommandId(input: { kind: string; stationId: string }): string {
  return nextStationControlCommandIdForSession(input);
}

export function stationControlsScope(input: {
  cwd: string;
  workspaceId: string;
  factoryId: string | null;
  activityRevision: number | undefined;
}): StationControlsScope | null {
  if (!input.factoryId || input.activityRevision === undefined) {
    return null;
  }
  const { cwd, workspaceId, factoryId, activityRevision } = input;
  return {
    key: JSON.stringify([cwd, workspaceId, factoryId, activityRevision]),
    cwd,
    workspaceId,
    factoryId,
    activityRevision,
  };
}

export function overlayAllowsFailedProviderSwitch(status: string | null | undefined): boolean {
  return status === "waiting_for_provider" || status === "needs_attention";
}

export function alternativeStationProviders(
  options: readonly string[],
  current: string | undefined,
): string[] {
  return options.filter((option) => option !== current);
}

export function providerIdFromRef(provider: string): string {
  const slash = provider.indexOf("/");
  return slash === -1 ? provider : provider.slice(0, slash);
}

export function providerSwitchCollapsesIndependentReview(input: {
  resolvedAssurance: string | undefined;
  currentProvider: string;
  nextProvider: string;
  nextIndependenceClass: string;
  counterpartClasses: readonly (string | undefined)[];
}): "ok" | "unknown_counterpart" | "conflict" {
  if (input.resolvedAssurance !== "independent") {
    return "ok";
  }
  if (providerIdFromRef(input.currentProvider) === providerIdFromRef(input.nextProvider)) {
    return "ok";
  }
  for (const counterpartClass of input.counterpartClasses) {
    if (!counterpartClass) {
      return "unknown_counterpart";
    }
    if (counterpartClass === input.nextIndependenceClass) {
      return "conflict";
    }
  }
  return "ok";
}

export function isCurrentStationControlsScope(
  current: StationControlsScope | null,
  candidate: StationControlsScope,
): boolean {
  return current?.key === candidate.key;
}

export interface StationControlPresentation {
  available: boolean;
  canPause: boolean;
  canResume: boolean;
  canSteer: boolean;
  canSwitchProvider: boolean;
  statusMessage: string | null;
}

/**
 * The runtime remains authoritative. This maps only its confirmed state to
 * controls, so a local press never claims that a station is already paused.
 */
export function stationControlPresentation(
  control: FactoryStationControlState | null | undefined,
  activityRevision: number | undefined,
): StationControlPresentation {
  if (!control || activityRevision === undefined) {
    return unavailable();
  }
  if (control.controlState === "pausing") {
    return {
      available: true,
      canPause: false,
      canResume: false,
      canSteer: false,
      canSwitchProvider: false,
      statusMessage: "Pausing this station pauses new dispatch while active siblings settle.",
    };
  }
  if (control.controlState === "paused") {
    return {
      available: true,
      canPause: false,
      canResume: true,
      canSteer: true,
      canSwitchProvider: true,
      statusMessage: "Paused. Resume this station or switch its provider.",
    };
  }
  if (control.status === "started" || control.status === "queued") {
    return {
      available: true,
      canPause: true,
      canResume: false,
      canSteer: control.status === "started",
      canSwitchProvider: false,
      statusMessage: null,
    };
  }
  if (control.status === "failed") {
    return {
      available: true,
      canPause: false,
      canResume: false,
      canSteer: false,
      canSwitchProvider: true,
      statusMessage:
        "This station failed. Factory selects another eligible provider when one remains.",
    };
  }
  return unavailable();
}

function unavailable(): StationControlPresentation {
  return {
    available: false,
    canPause: false,
    canResume: false,
    canSteer: false,
    canSwitchProvider: false,
    statusMessage: null,
  };
}
