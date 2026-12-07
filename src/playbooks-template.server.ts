import type { FactoryTemplateV1 } from "./templates/template.shared";
import type { PlaybookV1, PlaybookStepV1 } from "./playbooks.shared";

/**
 * Translate a validated playbook into a Factory template so the existing engine
 * executes playbook steps as stations — one orchestrator, no second engine.
 *
 * v1 runs under the app-maker-checker pack, whose quality contract shapes the
 * translation: work steps (station and agent) become implementation stations
 * chained in sequence with the first as the core Maker; checking steps become
 * checking stations with the first as the core Checker, reviewing every work
 * station and running after all of them. Gate, script and coworker steps are
 * refused with the step named rather than silently degraded; the Factory's own
 * intake review remains the human gate before any team starts.
 */
export type PlaybookTemplateResult =
  | {
      kind: "ok";
      template: FactoryTemplateV1;
    }
  | {
      kind: "unsupported";
      unsupportedSteps: Array<{ id: string; kind: string; reason: string }>;
    }
  | {
      kind: "needs_checker";
      reason: string;
    };

const UNSUPPORTED_KINDS: Readonly<Record<string, string>> = {
  gate: "Human gates flow through the Factory intake review and station permissions; playbook gate steps are not executable yet.",
  script: "Script steps are not executable yet.",
  coworker: "CoWorker run steps are not executable yet.",
};

function templateStationId(stepId: string): string {
  // Template station ids are lowercase with underscores only; playbook ids are
  // kebab-case, so the dash-to-underscore mapping is stable and reversible.
  return stepId.replace(/-/g, "_");
}

function isCheckerStep(step: PlaybookStepV1): boolean {
  return step.kind === "station" && (step.role === "checking" || step.role === "checker");
}

export function playbookTemplateFromPlaybook(playbook: PlaybookV1): PlaybookTemplateResult {
  const unsupportedSteps = playbook.steps
    .filter((step) => step.kind in UNSUPPORTED_KINDS)
    .map((step) => ({
      id: step.id,
      kind: step.kind,
      reason: UNSUPPORTED_KINDS[step.kind]!,
    }));
  if (unsupportedSteps.length > 0) return { kind: "unsupported", unsupportedSteps };

  const checkers = playbook.steps.filter(isCheckerStep);
  if (checkers.length === 0) {
    return {
      kind: "needs_checker",
      reason:
        "Factory runs require at least one independent Checker. Add a station step with role 'checking'.",
    };
  }
  const workDependsOnChecker = playbook.steps.find(
    (step) => !isCheckerStep(step) && step.needs.some((need) => isCheckerStepById(playbook, need)),
  );
  if (workDependsOnChecker) {
    return {
      kind: "unsupported",
      unsupportedSteps: [
        {
          id: workDependsOnChecker.id,
          kind: workDependsOnChecker.kind,
          reason:
            "Work steps cannot depend on checking steps: the Checker reviews the finished work.",
        },
      ],
    };
  }

  // Station ids: kebab to underscore, with the first work step as the core
  // Maker and the first checking step as the core Checker.
  const workSteps = playbook.steps.filter((step) => !isCheckerStep(step));
  const idFor = new Map<string, string>();
  for (const step of playbook.steps) idFor.set(step.id, templateStationId(step.id));
  if (workSteps.length > 0 && ![...idFor.values()].includes("maker")) {
    idFor.set(workSteps[0]!.id, "maker");
  }
  if (![...idFor.values()].includes("checker")) {
    idFor.set(checkers[0]!.id, "checker");
  }

  const edgeSet = new Set<string>();
  const addEdge = (from: string, to: string) => {
    if (from !== to) edgeSet.add(`${from}\0${to}`);
  };
  for (const step of playbook.steps) {
    for (const need of step.needs) addEdge(idFor.get(need)!, idFor.get(step.id)!);
  }
  // The pack runs work stations in sequence and every Checker after all of them.
  for (let index = 0; index < workSteps.length - 1; index += 1) {
    addEdge(idFor.get(workSteps[index]!.id)!, idFor.get(workSteps[index + 1]!.id)!);
  }
  for (const checker of checkers) {
    for (const work of workSteps) addEdge(idFor.get(work.id)!, idFor.get(checker.id)!);
  }
  for (let index = 0; index < checkers.length - 1; index += 1) {
    addEdge(idFor.get(checkers[index]!.id)!, idFor.get(checkers[index + 1]!.id)!);
  }

  const stationIds = [...idFor.values()];
  const hasPath = (from: string, to: string): boolean => {
    if (from === to) return true;
    const queue = [from];
    const seen = new Set(queue);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of edgeSet) {
        const [edgeFrom, edgeTo] = edge.split("\0") as [string, string];
        if (edgeFrom !== current || seen.has(edgeTo)) continue;
        if (edgeTo === to) return true;
        seen.add(edgeTo);
        queue.push(edgeTo);
      }
    }
    return false;
  };
  // Keep only edges that are not already implied transitively.
  const dependencies = [...edgeSet]
    .map((edge) => edge.split("\0") as [string, string])
    .filter(([from, to]) => {
      for (const via of stationIds) {
        if (via === from || via === to) continue;
        if (hasPath(from, via) && hasPath(via, to)) return false;
      }
      return true;
    })
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]))
    .map(([from, to]) => ({ from, to, condition: "success" as const }));

  const workStationIds = workSteps.map((step) => idFor.get(step.id)!);
  const stations = playbook.steps.map((step) => {
    const isChecker = isCheckerStep(step);
    return {
      id: idFor.get(step.id)!,
      name: step.id,
      role: (isChecker ? "checker" : "maker") as "checker" | "maker",
      instructions: instructionsFor(step),
      authority: (isChecker ? "verify" : "write") as "verify" | "write",
      binding: {
        kind: "pack_role" as const,
        role: isChecker ? "checking" : "implementation",
      },
      // The serial profile lets a Checker review exactly one Maker; the last
      // work station holds the finished product the Checker reviews.
      checks: isChecker ? [workStationIds.at(-1)!] : [],
      ...(step.model ? { modelChoice: { mode: "require" as const, binding: step.model } } : {}),
    };
  });

  // Layout: each station sits in the column of its dependency depth.
  const depth = new Map<string, number>();
  const depthOf = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    let deepest = 0;
    for (const edge of edgeSet) {
      const [from, to] = edge.split("\0") as [string, string];
      if (to !== id) continue;
      if (from === id) continue;
      deepest = Math.max(deepest, depthOf(from) + 1);
    }
    depth.set(id, deepest);
    return deepest;
  };
  const layout = Object.fromEntries(
    stationIds.map((id) => [id, { column: depthOf(id), order: 0 }]),
  );

  return {
    kind: "ok",
    template: {
      schemaVersion: 1 as const,
      executionPolicyVersion: 1 as const,
      id: `playbook-${playbook.id}`,
      revision: 0,
      name: playbook.name,
      description: playbook.description ?? `Factory run for playbook ${playbook.id}.`,
      origin: { kind: "user" as const },
      executionProfile: "app-maker-checker.v1",
      target: "existing_workspace",
      defaultModelChoice: { mode: "auto" as const },
      stations,
      dependencies,
      layout,
      limits: { maxConcurrentStations: 1, stationTimeoutMinutes: null },
    },
  };
}

function isCheckerStepById(playbook: PlaybookV1, id: string): boolean {
  const step = playbook.steps.find((candidate) => candidate.id === id);
  return Boolean(step && isCheckerStep(step));
}

function instructionsFor(step: PlaybookStepV1): string {
  const goal = "goal" in step ? step.goal : "";
  return [
    `Playbook step ${step.id}.`,
    goal,
    step.kind === "station"
      ? `Fulfill the ${step.role} responsibility for this step.`
      : "Complete this step as an independent agent run.",
  ]
    .filter(Boolean)
    .join(" ");
}
