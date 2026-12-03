import type {
  FactoryDependencyV1,
  FactoryTemplateStationV1,
  FactoryTemplateV1,
} from "./templates/template.shared";
import { templateAuthoringInvariants } from "./templates/template-builder-model.shared";
import { stationIdentityWithLayers } from "./station-identity.shared";

export interface TemplateEditResult {
  template: FactoryTemplateV1;
  error: string | null;
}

export interface TemplateCoreGate {
  makerId: string;
  checkerId: string;
}

/**
 * The Simple app profile is backed by a host acceptance gate for its original
 * Maker → Checker line. Duplicated stations are authorable, but this stable
 * pair must remain available for host execution.
 */
export function templateCoreGate(template: FactoryTemplateV1): TemplateCoreGate | null {
  if (template.executionProfile !== "app-maker-checker.v1") {
    return null;
  }
  const maker = template.stations.find((station) => station.id === "maker");
  const checker = template.stations.find((station) => station.id === "checker");
  if (maker?.role !== "maker" || checker?.role !== "checker") {
    return null;
  }
  return { makerId: maker.id, checkerId: checker.id };
}

function copyTemplate(template: FactoryTemplateV1): FactoryTemplateV1 {
  return {
    ...template,
    origin: { ...template.origin },
    defaultModelChoice: { ...template.defaultModelChoice },
    limits: { ...template.limits },
    stations: template.stations.map((station) => ({
      ...station,
      binding: { ...station.binding },
      modelChoice: station.modelChoice ? { ...station.modelChoice } : undefined,
      checks: [...station.checks],
    })),
    dependencies: template.dependencies.map((dependency) => ({ ...dependency })),
    layout: Object.fromEntries(
      Object.entries(template.layout).map(([id, position]) => [id, { ...position }]),
    ),
  };
}

function edgeKey(edge: Pick<FactoryDependencyV1, "from" | "to">): string {
  return `${edge.from}\u0000${edge.to}`;
}

function uniqueStationId(template: FactoryTemplateV1, base: string): string {
  const slug = base
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const stem = slug || "station";
  const used = new Set(template.stations.map((station) => station.id));
  if (!used.has(stem)) {
    return stem;
  }
  for (let suffix = 2; suffix < 1_000; suffix += 1) {
    const candidate = `${stem}_${String(suffix)}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return `${stem}_${Date.now().toString(36)}`;
}

export function updateTemplate(
  template: FactoryTemplateV1,
  patch: Partial<Pick<FactoryTemplateV1, "name" | "description">>,
): FactoryTemplateV1 {
  return { ...copyTemplate(template), ...patch };
}

export function updateTemplateStation(
  template: FactoryTemplateV1,
  stationId: string,
  patch: Partial<FactoryTemplateStationV1>,
): FactoryTemplateV1 {
  return editTemplateStation(template, stationId, patch).template;
}

/**
 * Updates one station without allowing an otherwise valid user-authored
 * template to lose its minimum Maker, Checker, or review relation.
 */
export function editTemplateStation(
  template: FactoryTemplateV1,
  stationId: string,
  patch: Partial<FactoryTemplateStationV1>,
): TemplateEditResult {
  const source = template.stations.find((station) => station.id === stationId);
  if (!source) {
    return { template, error: "The station no longer exists." };
  }
  if (patch.id !== undefined && patch.id !== stationId) {
    return { template, error: "Station ids are stable and cannot be changed." };
  }
  const nextRole = patch.role ?? source.role;
  const coreGate = templateCoreGate(template);
  if (
    coreGate &&
    ((stationId === coreGate.makerId && nextRole !== "maker") ||
      (stationId === coreGate.checkerId && nextRole !== "checker"))
  ) {
    return { template, error: "The Simple app Maker and Checker roles are required." };
  }
  if (
    coreGate &&
    stationId === coreGate.checkerId &&
    patch.checks !== undefined &&
    !patch.checks.includes(coreGate.makerId)
  ) {
    return { template, error: "The Simple app Checker must check its Maker." };
  }
  const before = templateAuthoringInvariants(template);
  if (source.role !== nextRole) {
    if (source.role === "maker" && before.makerCount <= 1) {
      return { template, error: "A Factory needs at least one Maker." };
    }
    if (source.role === "checker" && before.checkerCount <= 1) {
      return { template, error: "A Factory needs at least one Checker." };
    }
  }

  const next = copyTemplate(template);
  next.stations = next.stations.map((station) => {
    if (station.id !== stationId) {
      return station;
    }
    const updated = { ...station, ...patch };
    if (patch.role === "checker" && station.role !== "checker" && !patch.authority) {
      updated.authority = "verify";
    }
    if (patch.role === "maker" && station.role !== "maker") {
      updated.checks = [];
      if (!patch.authority) {
        updated.authority = "write";
      }
    }
    return updated;
  });

  if (source.role === "maker" && nextRole === "checker") {
    next.stations = next.stations.map((station) =>
      station.id === stationId
        ? station
        : { ...station, checks: station.checks.filter((targetId) => targetId !== stationId) },
    );
  }

  const updated = next.stations.find((station) => station.id === stationId);
  if (!updated) {
    return { template, error: "The station no longer exists." };
  }
  if (patch.instructions !== undefined && patch.instructions !== source.instructions) {
    updated.identity = stationIdentityWithLayers({
      name: updated.identity?.name ?? updated.name,
      layers: [
        ...(source.identity?.charge.layers ?? [
          { origin: "pack_lens" as const, text: source.instructions },
        ]),
        { origin: "user_edit" as const, text: updated.instructions },
      ],
    });
  } else if (patch.name !== undefined && updated.identity) {
    updated.identity = { ...updated.identity, name: patch.name };
  }
  if (updated.role === "checker" && patch.checks !== undefined) {
    for (const targetId of updated.checks) {
      const target = next.stations.find((station) => station.id === targetId);
      if (!target || target.role !== "maker") {
        return { template, error: "A Checker can only check an existing Maker." };
      }
      if (
        !next.dependencies.some(
          (dependency) => dependency.from === targetId && dependency.to === stationId,
        )
      ) {
        next.dependencies.push({ from: targetId, to: stationId, condition: "success" });
      }
    }
    if (templateRanks(next).length === 0) {
      return { template, error: "That review would create a loop." };
    }
  }

  const after = templateAuthoringInvariants(next);
  if (before.hasValidReviewRelation && !after.hasValidReviewRelation) {
    return { template, error: "A Factory needs at least one Maker-to-Checker review." };
  }
  return { template: next, error: null };
}

export function changeTemplateStationRole(
  template: FactoryTemplateV1,
  stationId: string,
  role: FactoryTemplateStationV1["role"],
): TemplateEditResult {
  return editTemplateStation(template, stationId, { role });
}

export function duplicateTemplateStation(
  template: FactoryTemplateV1,
  stationId: string,
): TemplateEditResult {
  const source = template.stations.find((station) => station.id === stationId);
  if (!source) {
    return { template, error: "Select a station to duplicate." };
  }
  const next = copyTemplate(template);
  const id = uniqueStationId(next, `${source.id}-copy`);
  const copy: FactoryTemplateStationV1 = {
    ...source,
    id,
    name: `${source.name} copy`,
    binding: { ...source.binding },
    modelChoice: source.modelChoice ? { ...source.modelChoice } : undefined,
    checks: [...source.checks],
  };
  const index = next.stations.findIndex((station) => station.id === stationId);
  next.stations.splice(index + 1, 0, copy);
  const sourceLayout = next.layout[stationId] ?? { column: index, order: 0 };
  next.layout[id] = { column: sourceLayout.column, order: sourceLayout.order + 1 };
  for (const [candidateId, position] of Object.entries(next.layout)) {
    if (
      candidateId !== id &&
      candidateId !== stationId &&
      position.column === sourceLayout.column &&
      position.order > sourceLayout.order
    ) {
      next.layout[candidateId] = { ...position, order: position.order + 1 };
    }
  }
  next.dependencies.push(
    ...next.dependencies
      .filter((dependency) => dependency.to === stationId)
      .map((dependency) => ({ ...dependency, to: id })),
    ...next.dependencies
      .filter((dependency) => dependency.from === stationId)
      .map((dependency) => ({ ...dependency, from: id })),
  );
  if (template.executionProfile === "app-maker-checker.v1") {
    // Simple app work has one Maker chain followed by one Checker chain. Insert
    // a copy after its source and before the source's existing successors.
    next.dependencies.push({ from: stationId, to: id, condition: "success" });
  }
  return { template: next, error: null };
}

export function addTemplateStation(
  template: FactoryTemplateV1,
  source: FactoryTemplateStationV1,
): TemplateEditResult {
  if (template.stations.some((station) => station.id === source.id)) {
    return duplicateTemplateStation(template, source.id);
  }
  const next = copyTemplate(template);
  const id = uniqueStationId(next, source.id);
  const knownIds = new Set(next.stations.map((station) => station.id));
  const checks = source.checks.filter((targetId) => knownIds.has(targetId));
  next.stations.push({
    ...source,
    id,
    binding: { ...source.binding },
    modelChoice: source.modelChoice ? { ...source.modelChoice } : undefined,
    checks,
  });
  const lastColumn = Math.max(-1, ...Object.values(next.layout).map((position) => position.column));
  next.layout[id] = { column: lastColumn + 1, order: 0 };
  for (const targetId of checks) {
    next.dependencies.push({ from: targetId, to: id, condition: "success" });
  }
  return { template: next, error: null };
}

export function removeTemplateStation(
  template: FactoryTemplateV1,
  stationId: string,
): TemplateEditResult {
  const station = template.stations.find((candidate) => candidate.id === stationId);
  if (!station) {
    return { template, error: "The station no longer exists." };
  }
  const coreGate = templateCoreGate(template);
  if (coreGate && (stationId === coreGate.makerId || stationId === coreGate.checkerId)) {
    return { template, error: "The Simple app Maker and Checker are required." };
  }
  const before = templateAuthoringInvariants(template);
  if (station.role === "maker" && before.makerCount <= 1) {
    return { template, error: "A Factory needs at least one Maker." };
  }
  if (station.role === "checker" && before.checkerCount <= 1) {
    return { template, error: "A Factory needs at least one Checker." };
  }
  const next = copyTemplate(template);
  next.stations = next.stations
    .filter((station) => station.id !== stationId)
    .map((station) => ({
      ...station,
      checks: station.checks.filter((id) => id !== stationId),
    }));
  next.dependencies = next.dependencies.filter(
    (dependency) => dependency.from !== stationId && dependency.to !== stationId,
  );
  delete next.layout[stationId];
  if (before.hasValidReviewRelation && !templateAuthoringInvariants(next).hasValidReviewRelation) {
    return { template, error: "A Factory needs at least one Maker-to-Checker review." };
  }
  return { template: next, error: null };
}

/**
 * Removes an optional station while preserving the surrounding execution path.
 * The canonical Simple app Maker and Checker still use removeTemplateStation's
 * core-gate protection; only user-added stations may be rewired this way.
 */
export function removeTemplateStationAndReconnect(
  template: FactoryTemplateV1,
  stationId: string,
): TemplateEditResult {
  const station = template.stations.find((candidate) => candidate.id === stationId);
  if (!station) {
    return { template, error: "The station no longer exists." };
  }
  const coreGate = templateCoreGate(template);
  if (coreGate && (stationId === coreGate.makerId || stationId === coreGate.checkerId)) {
    return { template, error: "The Simple app Maker and Checker are required." };
  }
  const predecessors = template.dependencies
    .filter((dependency) => dependency.to === stationId)
    .map((dependency) => dependency.from);
  const successors = template.dependencies
    .filter((dependency) => dependency.from === stationId)
    .map((dependency) => dependency.to);
  const removed = removeTemplateStation(template, stationId);
  if (removed.error) {
    return removed;
  }
  const next = copyTemplate(removed.template);
  const existing = new Set(next.dependencies.map(edgeKey));
  for (const from of predecessors) {
    for (const to of successors) {
      if (from === to) continue;
      const dependency = { from, to, condition: "success" as const };
      const key = edgeKey(dependency);
      if (!existing.has(key)) {
        existing.add(key);
        next.dependencies.push(dependency);
      }
    }
  }
  if (templateRanks(next).length === 0) {
    return { template, error: "Removing that step would create a loop." };
  }
  return { template: next, error: null };
}

/** Returns only stations in earlier execution stages that can precede stationId. */
export function templateEarlierStations(
  template: FactoryTemplateV1,
  stationId: string,
): FactoryTemplateStationV1[] {
  const ranks = templateRanks(template);
  const targetRank = ranks.findIndex((rank) => rank.some((station) => station.id === stationId));
  if (targetRank <= 0) {
    return [];
  }
  return ranks.slice(0, targetRank).flat();
}

export function toggleTemplateDependency(
  template: FactoryTemplateV1,
  from: string,
  to: string,
): TemplateEditResult {
  if (from === to) {
    return { template, error: "A station cannot wait for itself." };
  }
  const known = new Set(template.stations.map((station) => station.id));
  if (!known.has(from) || !known.has(to)) {
    return { template, error: "That dependency references a missing station." };
  }
  const key = edgeKey({ from, to });
  const exists = template.dependencies.some((dependency) => edgeKey(dependency) === key);
  const coreGate = templateCoreGate(template);
  if (exists && coreGate && from === coreGate.makerId && to === coreGate.checkerId) {
    return { template, error: "The Simple app Checker must wait for its Maker." };
  }
  if (
    exists &&
    template.stations.some(
      (station) => station.id === to && station.role === "checker" && station.checks.includes(from),
    )
  ) {
    return { template, error: "Remove the check before removing its required wait." };
  }
  const before = templateAuthoringInvariants(template);
  const next = copyTemplate(template);
  next.dependencies = exists
    ? next.dependencies.filter((dependency) => edgeKey(dependency) !== key)
    : [...next.dependencies, { from, to, condition: "success" }];
  if (templateRanks(next).length === 0) {
    return { template, error: "That wait would create a loop." };
  }
  if (before.hasValidReviewRelation && !templateAuthoringInvariants(next).hasValidReviewRelation) {
    return { template, error: "A Factory needs at least one Maker-to-Checker review." };
  }
  return { template: next, error: null };
}

export function toggleCheckedStation(
  template: FactoryTemplateV1,
  checkerId: string,
  checkedId: string,
): TemplateEditResult {
  const checker = template.stations.find((station) => station.id === checkerId);
  if (!checker || checker.role !== "checker") {
    return { template, error: "Select a Checker station first." };
  }
  if (checkerId === checkedId) {
    return { template, error: "A Checker cannot check itself." };
  }
  const checked = template.stations.find((station) => station.id === checkedId);
  if (!checked || checked.role !== "maker") {
    return { template, error: "A Checker can only check an existing Maker." };
  }
  const hasCheck = checker.checks.includes(checkedId);
  const coreGate = templateCoreGate(template);
  if (hasCheck && coreGate && checkerId === coreGate.checkerId && checkedId === coreGate.makerId) {
    return { template, error: "The Simple app Checker must check its Maker." };
  }
  const before = templateAuthoringInvariants(template);
  let next = copyTemplate(template);
  next.stations = next.stations.map((station) =>
    station.id === checkerId
      ? {
          ...station,
          checks: hasCheck
            ? station.checks.filter((id) => id !== checkedId)
            : [...station.checks, checkedId],
        }
      : station,
  );
  if (hasCheck) {
    // V1 has no edge provenance. Retaining the success edge is compatibility-safe:
    // it may have been independently authored through Runs after before the check.
    if (
      before.hasValidReviewRelation &&
      !templateAuthoringInvariants(next).hasValidReviewRelation
    ) {
      return { template, error: "A Factory needs at least one Maker-to-Checker review." };
    }
    return { template: next, error: null };
  }
  const hasDependency = next.dependencies.some(
    (dependency) => dependency.from === checkedId && dependency.to === checkerId,
  );
  if (!hasDependency) {
    const dependency = toggleTemplateDependency(next, checkedId, checkerId);
    if (dependency.error) {
      return { template, error: dependency.error };
    }
    next = dependency.template;
  }
  return { template: next, error: null };
}

/** Changes card order inside one derived stage. Execution dependencies are unchanged. */
export function moveTemplateStationWithinStage(
  template: FactoryTemplateV1,
  stationId: string,
  direction: -1 | 1,
): FactoryTemplateV1 {
  const next = copyTemplate(template);
  const position = next.layout[stationId];
  if (!position) {
    return next;
  }
  const peers = templateRanks(next).find((rank) =>
    rank.some((station) => station.id === stationId),
  );
  const index = peers?.findIndex((station) => station.id === stationId) ?? -1;
  if (!peers?.[index + direction]) {
    return next;
  }
  const reordered = [...peers];
  [reordered[index], reordered[index + direction]] = [
    reordered[index + direction],
    reordered[index],
  ];
  reordered.forEach((station, order) => {
    const current = next.layout[station.id] ?? { column: position.column, order };
    next.layout[station.id] = { ...current, order };
  });
  return next;
}

/** @deprecated Use moveTemplateStationWithinStage to make its visual-only scope explicit. */
export function moveTemplateStation(
  template: FactoryTemplateV1,
  stationId: string,
  direction: -1 | 1,
): FactoryTemplateV1 {
  return moveTemplateStationWithinStage(template, stationId, direction);
}

export function canMoveTemplateStation(
  template: FactoryTemplateV1,
  stationId: string,
  direction: -1 | 1,
): boolean {
  const peers = templateRanks(template).find((rank) =>
    rank.some((station) => station.id === stationId),
  );
  const index = peers?.findIndex((station) => station.id === stationId) ?? -1;
  return index >= 0 && Boolean(peers?.[index + direction]);
}

export function templateRanks(template: FactoryTemplateV1): FactoryTemplateStationV1[][] {
  const stations = new Map(template.stations.map((station) => [station.id, station]));
  const incoming = new Map(template.stations.map((station) => [station.id, 0]));
  const outgoing = new Map(template.stations.map((station) => [station.id, [] as string[]]));
  for (const dependency of template.dependencies) {
    if (!stations.has(dependency.from) || !stations.has(dependency.to)) {
      return [];
    }
    incoming.set(dependency.to, (incoming.get(dependency.to) ?? 0) + 1);
    outgoing.get(dependency.from)?.push(dependency.to);
  }
  const ready = [...incoming.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  const rankById = new Map<string, number>();
  let visited = 0;
  while (ready.length > 0) {
    const id = ready.shift();
    if (!id) {
      continue;
    }
    visited += 1;
    const rank = rankById.get(id) ?? 0;
    for (const child of outgoing.get(id) ?? []) {
      rankById.set(child, Math.max(rankById.get(child) ?? 0, rank + 1));
      const count = (incoming.get(child) ?? 1) - 1;
      incoming.set(child, count);
      if (count === 0) {
        ready.push(child);
      }
    }
  }
  if (visited !== template.stations.length) {
    return [];
  }
  const ranks: FactoryTemplateStationV1[][] = [];
  for (const station of template.stations) {
    const rank = rankById.get(station.id) ?? 0;
    const row = ranks[rank] ?? [];
    row.push(station);
    ranks[rank] = row;
  }
  return ranks.map((rank) =>
    [...rank].sort((left, right) => {
      const leftLayout = template.layout[left.id] ?? { column: 0, order: 0 };
      const rightLayout = template.layout[right.id] ?? { column: 0, order: 0 };
      return leftLayout.order - rightLayout.order || left.name.localeCompare(right.name);
    }),
  );
}

export function sameTemplate(left: FactoryTemplateV1, right: FactoryTemplateV1): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
