import type { FactoryExecutionStrategy } from "../contracts.shared";
import type {
  FactoryDependencyV1,
  FactoryTemplateV1,
  FactoryTemplateValidation,
  TemplateValidationIssue,
} from "./template.shared";
import { templateAuthoringInvariants } from "./template-builder-model.shared";
import { packEntryAppliesToExecutionStrategy } from "../packs/pack.shared";

const PACK_ROLES = {
  "app-maker-checker.v1": {
    implementation: "write",
    checking: "verify",
    architecture: "read",
    architectureReview: "verify",
    integration: "write",
  },
  "software-application.v1": {
    discovery: "read",
    research: "network_read",
    design: "read",
    approach: "read",
    approachReview: "verify",
    architecture: "read",
    architectureReview: "verify",
    implementation: "write",
    integration: "write",
    checking: "verify",
    documentation: "write",
    handoff: "read",
  },
  "pull-request.v1": {
    discovery: "read",
    design: "read",
    approach: "read",
    approachReview: "verify",
    implementation: "write",
    checking: "verify",
  },
  "pull-request-shaped.v1": {
    implementation: "write",
    checking: "verify",
  },
} as const;

const PACK_GATES = {
  "app-maker-checker.v1": [
    {
      author: "implementation",
      checker: "checking",
      executionStrategies: ["serial"] as const,
    },
    {
      author: "architecture",
      checker: "architectureReview",
      executionStrategies: ["parallel_modules"] as const,
    },
    {
      author: "integration",
      checker: "checking",
      executionStrategies: ["parallel_modules"] as const,
    },
  ],
  "software-application.v1": [
    { author: "approach", checker: "approachReview", executionStrategies: undefined },
    { author: "architecture", checker: "architectureReview", executionStrategies: undefined },
    { author: "integration", checker: "checking", executionStrategies: undefined },
  ],
  "pull-request.v1": [
    { author: "approach", checker: "approachReview", executionStrategies: undefined },
    { author: "implementation", checker: "checking", executionStrategies: undefined },
  ],
  "pull-request-shaped.v1": [
    { author: "implementation", checker: "checking", executionStrategies: undefined },
  ],
} as const;

const PACK_ROLE_STRATEGIES: Record<
  keyof typeof PACK_ROLES,
  Readonly<Record<string, readonly ("serial" | "parallel_modules")[] | undefined>>
> = {
  "app-maker-checker.v1": {
    architecture: ["parallel_modules"],
    architectureReview: ["parallel_modules"],
    integration: ["parallel_modules"],
  },
  "software-application.v1": {},
  "pull-request.v1": {},
  "pull-request-shaped.v1": {},
};

export function resolvedPackIdForTemplate(
  template: FactoryTemplateV1,
):
  | "app-maker-checker.v1"
  | "software-application.v1"
  | "pull-request.v1"
  | "pull-request-shaped.v1"
  | null {
  if (template.executionProfile === "app-maker-checker.v1") {
    return "app-maker-checker.v1";
  }
  if (template.executionProfile !== "software-delivery.v1") {
    return null;
  }
  const basedOn = template.origin.kind === "user" ? template.origin.basedOn : undefined;
  if (template.id === "intake-recommended-pr.v1" || basedOn === "pull-request-shaped.v1") {
    return "pull-request-shaped.v1";
  }
  return template.id === "maintenance.v1" ||
    template.id === "pull-request-template.v1" ||
    template.id === "requirement-pr-template.v1" ||
    basedOn === "maintenance.v1" ||
    basedOn === "pull-request-template.v1" ||
    basedOn === "requirement-pr-template.v1"
    ? "pull-request.v1"
    : "software-application.v1";
}

export function validateFactoryTemplate(
  template: FactoryTemplateV1,
  options: {
    availableProviders?: readonly string[];
    executionStrategy?: FactoryExecutionStrategy;
  } = {},
): FactoryTemplateValidation {
  const issues: TemplateValidationIssue[] = [];
  const byId = new Map<string, FactoryTemplateV1["stations"][number]>();
  const duplicateStationIds = new Set<string>();
  for (const station of template.stations) {
    if (byId.has(station.id)) {
      duplicateStationIds.add(station.id);
    } else {
      byId.set(station.id, station);
    }
  }
  for (const stationId of duplicateStationIds) {
    issues.push(
      error("duplicate_station_id", `Station id ${stationId} is used more than once.`, {
        stationId,
      }),
    );
  }

  const validEdges: FactoryDependencyV1[] = [];
  const edgeKeys = new Set<string>();
  for (const dependency of template.dependencies) {
    const key = `${dependency.from}\0${dependency.to}`;
    if (!byId.has(dependency.from) || !byId.has(dependency.to)) {
      issues.push(
        error(
          "unknown_dependency_endpoint",
          `Dependency ${dependency.from} → ${dependency.to} references a missing station.`,
          { dependency },
        ),
      );
      continue;
    }
    if (dependency.from === dependency.to) {
      issues.push(
        error("self_dependency", `Station ${dependency.from} cannot depend on itself.`, {
          stationId: dependency.from,
          dependency,
        }),
      );
      continue;
    }
    if (edgeKeys.has(key)) {
      issues.push(
        error(
          "duplicate_dependency",
          `Dependency ${dependency.from} → ${dependency.to} is duplicated.`,
          { dependency },
        ),
      );
      continue;
    }
    edgeKeys.add(key);
    validEdges.push(dependency);
  }

  const outgoing = adjacency(
    template.stations.map((station) => station.id),
    validEdges,
  );
  const incoming = reverseAdjacency(
    template.stations.map((station) => station.id),
    validEdges,
  );
  const cycleStation = findCycle(outgoing);
  if (cycleStation) {
    issues.push(
      error("cyclic_dependency", `The workflow contains a cycle at ${cycleStation}.`, {
        stationId: cycleStation,
      }),
    );
  }
  if (template.stations.length > 1) {
    for (const station of template.stations) {
      if ((outgoing.get(station.id)?.length ?? 0) + (incoming.get(station.id)?.length ?? 0) === 0) {
        issues.push(
          error("disconnected_station", `${station.name} is not connected to another station.`, {
            stationId: station.id,
          }),
        );
      }
    }
  }
  const executionStrategy = options.executionStrategy?.kind ?? "serial";
  if (template.executionProfile === "app-maker-checker.v1" && executionStrategy === "serial") {
    validateSimpleAppExecutionOrder(template, outgoing, byId, issues);
  }

  const authoring = templateAuthoringInvariants(template);
  if (authoring.makerCount === 0) {
    issues.push(error("missing_maker", "This template needs at least one Maker."));
  }
  if (authoring.checkerCount === 0) {
    issues.push(error("missing_checker", "This template needs at least one Checker."));
  }
  if (!authoring.hasValidReviewRelation) {
    issues.push(
      error(
        "missing_review_gate",
        "This template needs at least one Maker checked by a Checker that runs afterward.",
      ),
    );
  }
  for (const station of template.stations) {
    const modelChoice = station.modelChoice ?? template.defaultModelChoice;
    validateModelChoice(modelChoice, station.id, options.availableProviders, issues);
    if (station.role === "checker") {
      if (station.checks.length === 0) {
        issues.push(
          error("checker_without_target", `${station.name} needs a Maker to check.`, {
            stationId: station.id,
          }),
        );
      }
      if (
        station.checks.length > 1 &&
        (template.executionProfile === "software-delivery.v1" ||
          template.executionProfile === "app-maker-checker.v1")
      ) {
        issues.push(
          error(
            "multiple_review_targets_unsupported",
            `${station.name} can check one Maker in this execution profile.`,
            { stationId: station.id },
          ),
        );
      }
      if (station.authority !== "verify") {
        issues.push(
          error("checker_authority", `${station.name} must use Verify authority.`, {
            stationId: station.id,
          }),
        );
      }
      for (const targetId of new Set(station.checks)) {
        const target = byId.get(targetId);
        if (!target) {
          issues.push(
            error(
              "unknown_review_target",
              `${station.name} checks a missing station ${targetId}.`,
              {
                stationId: station.id,
              },
            ),
          );
          continue;
        }
        if (targetId === station.id) {
          issues.push(
            error("checker_reviews_self", `${station.name} cannot check itself.`, {
              stationId: station.id,
            }),
          );
          continue;
        }
        if (target.role !== "maker") {
          issues.push(
            error("checker_target_not_maker", `${station.name} must check a Maker.`, {
              stationId: station.id,
            }),
          );
        }
        if (!hasPath(outgoing, targetId, station.id)) {
          issues.push(
            error(
              "review_before_maker",
              `${station.name} can run before ${target.name}; add a dependency path from the Maker to the Checker.`,
              { stationId: station.id },
            ),
          );
        }
      }
      if (new Set(station.checks).size !== station.checks.length) {
        issues.push(
          error("duplicate_review_target", `${station.name} repeats a review target.`, {
            stationId: station.id,
          }),
        );
      }
    } else if (station.checks.length > 0) {
      issues.push(
        error("maker_has_review_target", `${station.name} must be a Checker to review a station.`, {
          stationId: station.id,
        }),
      );
    }
  }

  const resolvedPackId = resolvedPackIdForTemplate(template);
  if (!resolvedPackId) {
    issues.push(
      warning(
        "execution_profile_preview",
        "general.v1 is a preview and cannot start a Factory yet.",
      ),
    );
  } else {
    validatePackBindings(template, resolvedPackId, byId, outgoing, executionStrategy, issues);
  }

  const roots = template.stations.filter(
    (station) => (incoming.get(station.id)?.length ?? 0) === 0,
  );
  const maxParallel = Math.max(roots.length, peakColumnWidth(template));
  if (maxParallel > template.limits.maxConcurrentStations) {
    issues.push(
      warning(
        "high_parallelism",
        `The layout can expose ${maxParallel} parallel stations but the limit is ${template.limits.maxConcurrentStations}.`,
      ),
    );
  }

  const valid = !issues.some((issue) => issue.severity === "error");
  return {
    valid,
    runnable: valid && resolvedPackId !== null,
    resolvedPackId,
    issues,
  };
}

function validateSimpleAppExecutionOrder(
  template: FactoryTemplateV1,
  outgoing: ReadonlyMap<string, readonly string[]>,
  byId: ReadonlyMap<string, FactoryTemplateV1["stations"][number]>,
  issues: TemplateValidationIssue[],
): void {
  const makers = template.stations.filter((station) => station.role === "maker");
  const checkers = template.stations.filter((station) => station.role === "checker");
  for (const [stations, code, label] of [
    [makers, "unordered_simple_app_makers", "Makers"],
    [checkers, "unordered_simple_app_checkers", "Checkers"],
  ] as const) {
    for (let index = 0; index < stations.length; index += 1) {
      const station = stations[index]!;
      for (const otherStation of stations.slice(index + 1)) {
        if (
          hasPath(outgoing, station.id, otherStation.id) ||
          hasPath(outgoing, otherStation.id, station.id)
        ) {
          continue;
        }
        issues.push(
          error(
            code,
            `Simple app ${label} must run in sequence; add a dependency path between ${station.name} and ${otherStation.name}.`,
            { stationId: otherStation.id },
          ),
        );
      }
    }
  }

  const coreMaker = byId.get("maker");
  if (coreMaker?.role !== "maker") {
    issues.push(
      error("missing_simple_app_core_maker", "The Simple app Maker is required.", {
        stationId: "maker",
      }),
    );
  }
  const coreChecker = byId.get("checker");
  if (coreChecker?.role !== "checker") {
    issues.push(
      error("missing_simple_app_core_checker", "The Simple app Checker is required.", {
        stationId: "checker",
      }),
    );
  }

  for (const checker of checkers) {
    for (const maker of makers) {
      if (!hasPath(outgoing, maker.id, checker.id)) {
        issues.push(
          error(
            "simple_app_checker_before_maker",
            `${checker.name} must wait for every Maker; add a dependency path from ${maker.name} to ${checker.name}.`,
            { stationId: checker.id },
          ),
        );
      }
    }
  }
}

function validatePackBindings(
  template: FactoryTemplateV1,
  packId: keyof typeof PACK_ROLES,
  byId: ReadonlyMap<string, FactoryTemplateV1["stations"][number]>,
  outgoing: ReadonlyMap<string, readonly string[]>,
  executionStrategy: "serial" | "parallel_modules",
  issues: TemplateValidationIssue[],
): void {
  const roles = PACK_ROLES[packId] as Readonly<Record<string, string>>;
  const bound = new Map<string, FactoryTemplateV1["stations"][number][]>();
  for (const station of template.stations) {
    if (station.binding.kind !== "pack_role") {
      issues.push(
        error(
          "general_station_in_software_profile",
          `${station.name} needs a software-delivery station binding.`,
          { stationId: station.id },
        ),
      );
      continue;
    }
    const expectedAuthority = roles[station.binding.role];
    if (!expectedAuthority) {
      issues.push(
        error(
          "unknown_pack_role",
          `${station.name} uses unsupported role ${station.binding.role}.`,
          { stationId: station.id },
        ),
      );
      continue;
    }
    if (station.authority !== expectedAuthority) {
      issues.push(
        error(
          "authority_mismatch",
          `${station.name} must use ${expectedAuthority} authority for ${station.binding.role}.`,
          { stationId: station.id },
        ),
      );
    }
    const existing = bound.get(station.binding.role) ?? [];
    existing.push(station);
    bound.set(station.binding.role, existing);
  }
  for (const role of Object.keys(roles)) {
    const applicability = PACK_ROLE_STRATEGIES[packId][role];
    if (applicability && !applicability.includes(executionStrategy)) continue;
    if (!bound.has(role)) {
      issues.push(
        packId === "pull-request.v1" && role === "design"
          ? error(
              "missing_design_owner",
              "PR-family templates need one Design Maker bound to the design role between Discovery and Approach. Add it before running this saved template.",
            )
          : error("skipped_pack_role", `Template is missing required station role ${role}.`),
      );
    }
  }
  const designOwners = bound.get("design") ?? [];
  if (designOwners.length > 0) {
    for (const writer of template.stations.filter((station) => station.authority === "write")) {
      if (designOwners.some((design) => !hasPath(outgoing, design.id, writer.id))) {
        issues.push(
          error(
            "writer_before_design",
            `${writer.name} must run after Design. Add a dependency path from every Design owner before this write-authority station.`,
            { stationId: writer.id },
          ),
        );
      }
    }
  }
  if (packId === "pull-request.v1") {
    const discoveries = bound.get("discovery") ?? [];
    const designs = bound.get("design") ?? [];
    const approaches = bound.get("approach") ?? [];
    if (designs.length > 1) {
      issues.push(
        error(
          "duplicate_design_owner",
          "PR-family templates need exactly one Design Maker. Remove duplicate design-role stations before running this saved template.",
        ),
      );
    }
    if (
      designs.length > 0 &&
      (designs.some((design) =>
        discoveries.some((discovery) => !hasPath(outgoing, discovery.id, design.id)),
      ) ||
        approaches.some((approach) =>
          designs.some((design) => !hasPath(outgoing, design.id, approach.id)),
        ))
    ) {
      issues.push(
        error(
          "misordered_design_owner",
          "PR-family Design must run after every Discovery station and before every Approach station. Add dependency paths that enforce that order.",
        ),
      );
    }
    const approachIds = new Set(approaches.map((approach) => approach.id));
    const reviewedApproaches = (bound.get("approachReview") ?? []).filter(
      (review) =>
        review.checks.some((targetId) => approachIds.has(targetId)) &&
        approaches.some((approach) => hasPath(outgoing, approach.id, review.id)),
    );
    for (const implementation of bound.get("implementation") ?? []) {
      if (!reviewedApproaches.some((review) => hasPath(outgoing, review.id, implementation.id))) {
        issues.push(
          error(
            "implementation_before_approach_review",
            `${implementation.name} must run after a reviewed Approach. Add a dependency path from an Approach check that reviews an Approach before this Implementation.`,
            { stationId: implementation.id },
          ),
        );
      }
    }
  }
  for (const gate of PACK_GATES[packId]) {
    if (!packEntryAppliesToExecutionStrategy(gate, executionStrategy)) continue;
    const authors = bound.get(gate.author) ?? [];
    const checkers = bound.get(gate.checker) ?? [];
    const covered = checkers.some((checker) =>
      checker.checks.some((targetId) => authors.some((author) => author.id === targetId)),
    );
    if (!covered) {
      issues.push(
        error("skipped_pack_gate", `Required ${gate.checker} review of ${gate.author} is missing.`),
      );
    }
  }
  for (const station of template.stations) {
    for (const targetId of station.checks) {
      const target = byId.get(targetId);
      if (!target || station.binding.kind !== "pack_role" || target.binding.kind !== "pack_role") {
        continue;
      }
      const expectedTarget = reviewOutputFor(packId, station.binding.role, executionStrategy);
      if (expectedTarget && target.binding.role !== expectedTarget) {
        issues.push(
          error(
            "pack_review_target_mismatch",
            `${station.name} must check a ${expectedTarget} station.`,
            { stationId: station.id },
          ),
        );
      }
    }
  }
}

function reviewOutputFor(
  packId: keyof typeof PACK_GATES,
  checkerRole: string,
  executionStrategy: "serial" | "parallel_modules",
): string | null {
  return (
    PACK_GATES[packId].find(
      (gate) =>
        gate.checker === checkerRole &&
        packEntryAppliesToExecutionStrategy(gate, executionStrategy),
    )?.author ?? null
  );
}

function validateModelChoice(
  choice: FactoryTemplateV1["defaultModelChoice"],
  stationId: string,
  availableProviders: readonly string[] | undefined,
  issues: TemplateValidationIssue[],
): void {
  if (choice.mode === "auto" || !availableProviders) {
    return;
  }
  if (availableProviders.includes(choice.binding)) {
    return;
  }
  const vendor = choice.binding.slice(0, choice.binding.indexOf("/"));
  const vendorAvailable = availableProviders.some(
    (binding) => binding === vendor || binding.startsWith(`${vendor}/`),
  );
  if (choice.mode === "require") {
    issues.push(
      error(
        "required_binding_unavailable",
        `${choice.binding} is required but is not available on this host.`,
        { stationId },
      ),
    );
    return;
  }
  if (!vendorAvailable || !availableProviders.includes(choice.binding)) {
    issues.push(
      warning(
        "preferred_binding_unavailable",
        `${choice.binding} is not currently available; Auto will choose an eligible fallback.`,
        { stationId },
      ),
    );
  }
}

function adjacency(
  ids: readonly string[],
  edges: readonly FactoryDependencyV1[],
): Map<string, string[]> {
  const graph = new Map(ids.map((id) => [id, [] as string[]]));
  for (const edge of edges) {
    graph.get(edge.from)?.push(edge.to);
  }
  return graph;
}

function reverseAdjacency(
  ids: readonly string[],
  edges: readonly FactoryDependencyV1[],
): Map<string, string[]> {
  const graph = new Map(ids.map((id) => [id, [] as string[]]));
  for (const edge of edges) {
    graph.get(edge.to)?.push(edge.from);
  }
  return graph;
}

function findCycle(graph: ReadonlyMap<string, readonly string[]>): string | null {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): string | null => {
    if (visiting.has(id)) return id;
    if (visited.has(id)) return null;
    visiting.add(id);
    for (const next of graph.get(id) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    visiting.delete(id);
    visited.add(id);
    return null;
  };
  for (const id of graph.keys()) {
    const cycle = visit(id);
    if (cycle) return cycle;
  }
  return null;
}

function hasPath(
  graph: ReadonlyMap<string, readonly string[]>,
  start: string,
  target: string,
): boolean {
  const queue = [start];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    if (current === target) return true;
    seen.add(current);
    queue.push(...(graph.get(current) ?? []));
  }
  return false;
}

function peakColumnWidth(template: FactoryTemplateV1): number {
  const counts = new Map<number, number>();
  for (const station of template.stations) {
    const column = template.layout[station.id]?.column ?? 0;
    counts.set(column, (counts.get(column) ?? 0) + 1);
  }
  return Math.max(1, ...counts.values());
}

function error(
  code: string,
  message: string,
  context: Pick<TemplateValidationIssue, "stationId" | "dependency"> = {},
): TemplateValidationIssue {
  return { severity: "error", code, message, ...context };
}

function warning(
  code: string,
  message: string,
  context: Pick<TemplateValidationIssue, "stationId" | "dependency"> = {},
): TemplateValidationIssue {
  return { severity: "warning", code, message, ...context };
}
