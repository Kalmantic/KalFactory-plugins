import type { FactoryStationControlState } from "../factory-station-control.shared";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import type { FactoryRunHealth } from "./contracts.shared";

// `factory.run.health` (R28): the facts Factory Medic diagnoses on, in one small payload, so
// Medic never parses the Floor's text.

const STATION_FAILED = /^Station failed: (\S+) — ([a-z][a-z0-9_.-]{0,79}):\s*([\s\S]*)$/;

/** The structured failure the Factory writes as "Station failed: role — code: message". */
export function parseStationFailure(
  detail: string | null | undefined,
): { role: string; code: string; message: string } | null {
  const match = detail?.trim().match(STATION_FAILED);
  if (!match) return null;
  return { role: match[1]!, code: match[2]!, message: match[3]!.trim() };
}

export function projectRunHealth(input: {
  snapshot: FactorySnapshot;
  controls: readonly Pick<
    FactoryStationControlState,
    "stationId" | "generation" | "controlState" | "provider" | "status" | "pausedBy" | "pauseError"
  >[];
  providerOptions: readonly string[];
  workspaceId?: string | null;
  healRequestedAt?: string | null;
  observedAt: string;
}): FactoryRunHealth {
  const { snapshot } = input;
  const tasks = snapshot.watch.tasks.filter((task) => task.role !== "governor");
  const controlById = new Map(input.controls.map((control) => [control.stationId, control]));
  const remainingById = new Map(
    (snapshot.workEstimate?.stations ?? []).map((station) => [
      station.id,
      station.remainingMinutes,
    ]),
  );
  const spentById = new Map(
    (snapshot.workEstimate?.stations ?? []).map((station) => [station.id, station.spentMinutes]),
  );
  const openSpanStart = new Map<string, string>();
  let firstStart: string | null = null;
  for (const span of snapshot.watch.spans) {
    if (span.endedAt === null) openSpanStart.set(span.stationId, span.startedAt);
    if (firstStart === null || Date.parse(span.startedAt) < Date.parse(firstStart)) {
      firstStart = span.startedAt;
    }
  }

  const detail = snapshot.error ?? snapshot.pendingDecision?.whyNow ?? null;
  const parsed = parseStationFailure(detail);
  // Several stations can share a role (a team with three Makers has three "implementation"
  // stations), so the role alone can name one that finished. The failed one is the one meant.
  const ofRole = parsed
    ? tasks.filter((task) => task.role === parsed.role || task.id.includes(parsed.role))
    : [];
  const failedTask =
    ofRole.find((task) => task.status === "failed") ??
    tasks.find((task) => task.status === "failed") ??
    ofRole[0] ??
    null;
  const failure =
    parsed || failedTask
      ? {
          stationId: failedTask?.id ?? null,
          role: parsed?.role ?? failedTask?.role ?? null,
          code: parsed?.code ?? null,
          message: parsed?.message ?? detail ?? "",
        }
      : null;

  return {
    factoryId: snapshot.factoryId,
    workspaceId: input.workspaceId ?? null,
    revision: snapshot.revision,
    activityRevision: snapshot.activityRevision ?? 0,
    retryActivityRevision: snapshot.retryActivityRevision ?? null,
    status: snapshot.status,
    engineAttached: snapshot.engineAttached !== false,
    decision: snapshot.pendingDecision
      ? {
          id: snapshot.pendingDecision.id,
          optionIds: snapshot.pendingDecision.options.map((option) => option.id),
        }
      : null,
    failure,
    stations: tasks.map((task) => {
      const control = controlById.get(task.id);
      return {
        id: task.id,
        role: task.role,
        label: task.label,
        status: task.status,
        agentId: task.agentId ?? null,
        agentActivity: task.agentActivity ?? null,
        controlState: control?.controlState ?? null,
        pausedBy: control?.pausedBy ?? null,
        pauseError: control?.pauseError ?? null,
        generation: control?.generation ?? null,
        provider: control?.provider ?? task.provider ?? null,
        startedAt: openSpanStart.get(task.id) ?? null,
        remainingMinutes: remainingById.get(task.id) ?? null,
        spentMinutes: spentById.get(task.id) ?? null,
        dependsOn: task.dependsOn,
      };
    }),
    providerOptions: [...input.providerOptions],
    mode: snapshot.mode,
    startedAt: firstStart,
    estimateMinutes: snapshot.workEstimate?.overallMinutes ?? null,
    healRequestedAt: input.healRequestedAt ?? null,
    observedAt: input.observedAt,
  };
}
