import { stationPersonNames } from "../projections/watch-squads.shared";
import { bindingIndependenceClass } from "../harness/provider-binding-identity.shared";
import type {
  FactoryAssemblyV1,
  FactoryExecutionStrategy,
  FactoryPlan,
  StationAssignment,
} from "../contracts.shared";
import type { HealthyBinding } from "../formation/form-team.shared";
import { formTeam } from "../formation/form-team.shared";
import type { ProviderModelRef } from "../ids.shared";
import type { FactoryPack } from "../packs/pack.shared";
import type { FactoryTemplateV1, TemplateValidationIssue } from "./template.shared";
import { pinTemplate } from "./snapshot.server";
import { resolvedPackIdForTemplate, validateFactoryTemplate } from "./validate.shared";
import { withConfiguredRoleGuidance } from "./role-prompts.shared";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import { stationIdentityWithLayers } from "../station-identity.shared";

export class FactoryTemplateCompileError extends Error {
  readonly code: string;
  readonly issues: TemplateValidationIssue[];

  constructor(code: string, message: string, issues: TemplateValidationIssue[] = []) {
    super(message);
    this.name = "FactoryTemplateCompileError";
    this.code = code;
    this.issues = issues;
  }
}

export interface CompiledFactoryTemplate {
  plan: FactoryPlan;
  warnings: TemplateValidationIssue[];
}

export function withRequiredSlotBindings(
  template: FactoryTemplateV1,
  maker: ProviderModelRef,
  checker?: ProviderModelRef | null,
): FactoryTemplateV1 {
  return {
    ...template,
    defaultModelChoice:
      template.defaultModelChoice.mode === "auto"
        ? { mode: "require", binding: maker }
        : template.defaultModelChoice,
    stations: template.stations.map((station) => {
      // Run choices keep both their binding and mode. Slot pins fill only
      // automatic roles; promoting a preference would forbid quota recovery.
      const choice = station.modelChoice ?? template.defaultModelChoice;
      if (choice.mode !== "auto") return station;
      if (station.role === "maker") {
        return { ...station, modelChoice: { mode: "require", binding: maker } };
      }
      if (station.role === "checker" && checker) {
        return { ...station, modelChoice: { mode: "require", binding: checker } };
      }
      return station;
    }),
  };
}

export function compileFactoryTemplate(input: {
  template: FactoryTemplateV1;
  pack: FactoryPack;
  assembly: FactoryAssemblyV1;
  bindings: HealthyBinding[];
  /** Server-owned reviewed metadata; omitted callers keep legacy serial behavior. */
  executionStrategy?: FactoryExecutionStrategy;
  preferredCheckerProvider?: ProviderModelRef;
}): CompiledFactoryTemplate {
  const availableBindings = input.bindings
    .filter((binding) => binding.healthy)
    .map((binding) => binding.provider);
  const sourceValidation = validateFactoryTemplate(input.template, {
    availableProviders: availableBindings,
  });
  if (!sourceValidation.runnable) {
    const first = sourceValidation.issues.find((issue) => issue.severity === "error");
    throw new FactoryTemplateCompileError(
      first?.code ?? "template_not_runnable",
      first?.message ?? "This Factory template cannot run yet.",
      sourceValidation.issues,
    );
  }
  const expectedPackId = resolvedPackIdForTemplate(input.template);
  if (!expectedPackId || expectedPackId !== input.pack.id) {
    throw new FactoryTemplateCompileError(
      "template_pack_mismatch",
      `Template ${input.template.id} requires ${expectedPackId ?? "an unavailable profile"}, not ${input.pack.id}.`,
    );
  }
  const template = materializeExecutionTemplate(input.template, input.executionStrategy);
  const validation =
    template === input.template
      ? sourceValidation
      : validateFactoryTemplate(template, {
          availableProviders: availableBindings,
          executionStrategy: input.executionStrategy,
        });
  if (!validation.runnable) {
    const first = validation.issues.find((issue) => issue.severity === "error");
    throw new FactoryTemplateCompileError(
      first?.code ?? "template_not_runnable",
      first?.message ?? "This Factory template cannot run with the reviewed execution strategy.",
      validation.issues,
    );
  }

  const baseline = formTeam({
    pack: input.pack,
    assembly: input.assembly,
    bindings: input.bindings,
    executionStrategy: input.executionStrategy,
    preferredCheckerProvider: input.preferredCheckerProvider,
  });
  const assignmentBaseline =
    baseline.plan.resolvedAssurance === "waiting_for_provider"
      ? formTeam({
          pack: input.pack,
          assembly: input.assembly,
          bindings: [fallbackBinding(input.assembly, input.bindings)],
          executionStrategy: input.executionStrategy,
          preferredCheckerProvider: input.preferredCheckerProvider,
        })
      : baseline;
  const baselineByRole = new Map(
    assignmentBaseline.plan.stations.map((station) => [station.role, station]),
  );
  const roleCounts = new Map<string, number>();
  const runtimeRoleByTemplateId = new Map<string, string>();
  for (const station of template.stations) {
    if (station.binding.kind !== "pack_role") continue;
    const count = roleCounts.get(station.binding.role) ?? 0;
    runtimeRoleByTemplateId.set(
      station.id,
      count === 0 ? station.binding.role : `${station.binding.role}__${station.id}`,
    );
    roleCounts.set(station.binding.role, count + 1);
  }
  const terminalMakerId = terminalSimpleAppMakerId(template);
  const terminalMakerRole = terminalMakerId
    ? requireRuntimeRole(runtimeRoleByTemplateId, terminalMakerId)
    : null;
  const runtimeIdByTemplateId = new Map(
    template.stations.map((station) => [station.id, stationIdForTemplateStation(station.id)]),
  );
  const dependenciesByStation = new Map<string, string[]>();
  for (const station of template.stations) dependenciesByStation.set(station.id, []);
  for (const dependency of template.dependencies) {
    dependenciesByStation.get(dependency.to)?.push(dependency.from);
  }

  // Each station is a person on the Floor and in its tab ("Kent · Maker"). A name the team or the
  // user gave is kept; the rest come from the role's "Inspired by" people, the same way every
  // time this plan compiles.
  const roleProfiles = (template.rolePromptSnapshot ?? defaultRolePromptConfiguration()).profiles;
  const personNames = stationPersonNames(
    template.stations.map((station) => {
      const role = station.binding.kind === "pack_role" ? station.binding.role : "";
      return {
        role,
        inspiration: roleProfiles.find((profile) => profile.role === role)?.inspiration ?? null,
        givenName:
          station.identity?.name && station.identity.name !== station.name
            ? station.identity.name
            : null,
      };
    }),
  );
  const stations: StationAssignment[] = template.stations.map((station, stationIndex) => {
    if (station.binding.kind !== "pack_role") {
      throw new FactoryTemplateCompileError(
        "general_station_in_software_profile",
        `${station.name} does not have a software-delivery binding.`,
      );
    }
    const base = baselineByRole.get(station.binding.role);
    const packRole = input.pack.roles[station.binding.role];
    if (!base || !packRole) {
      throw new FactoryTemplateCompileError(
        "unknown_pack_role",
        `${station.name} uses unsupported role ${station.binding.role}.`,
      );
    }
    const modelChoice = station.modelChoice ?? template.defaultModelChoice;
    const resolved = resolveModelChoice(modelChoice, base, input.bindings);
    const checks = station.checks[0];
    const reviewedRole = checks ? runtimeRoleByTemplateId.get(checks) : undefined;
    const dependencies = dependenciesByStation.get(station.id) ?? [];
    const instructions = template.rolePromptSnapshot
      ? withConfiguredRoleGuidance(
          station.instructions,
          station.binding.role,
          template.rolePromptSnapshot,
        )
      : station.instructions;
    return {
      stationId: requireRuntimeId(runtimeIdByTemplateId, station.id),
      role: requireRuntimeRole(runtimeRoleByTemplateId, station.id),
      sourceRole: station.binding.role,
      name: station.name,
      instructions,
      identity: {
        ...(station.identity ??
          stationIdentityWithLayers({
            layers: [{ origin: "pack_lens", text: instructions }],
          })),
        name: personNames[stationIndex]!,
      },
      skillId: packRole.skill,
      authority: packRole.authority,
      provider: resolved.provider,
      independenceClass: resolved.independenceClass,
      providerPin: resolved.pin,
      parallelizable: packRole.parallelizable === true,
      reviewsOutput:
        template.executionProfile === "app-maker-checker.v1" && station.binding.role === "checking"
          ? terminalMakerRole
          : station.role === "checker"
            ? (reviewedRole ?? null)
            : null,
      dependsOn: dependencies.map((id) => requireRuntimeId(runtimeIdByTemplateId, id)),
    };
  });
  if (baseline.plan.resolvedAssurance === "independent") {
    keepPreferredReviewsIndependent(stations, baselineByRole, input.bindings);
  }
  const pinned = pinTemplate(input.template);
  const resolvedAssurance =
    baseline.plan.resolvedAssurance === "independent" && hasSinglePathReview(stations)
      ? "single_path"
      : baseline.plan.resolvedAssurance;
  return {
    plan: {
      revision: 1,
      ...(input.template.rolePromptSnapshot
        ? { rolePromptSnapshot: input.template.rolePromptSnapshot }
        : {}),
      stations,
      resolvedAssurance,
      ...(input.executionStrategy ? { executionStrategy: input.executionStrategy } : {}),
      templateOrigin: {
        templateId: input.template.id,
        revision: input.template.revision,
        digest: pinned.digest,
      },
    },
    warnings: validation.issues.filter((issue) => issue.severity === "warning"),
  };
}

function materializeExecutionTemplate(
  template: FactoryTemplateV1,
  strategy: FactoryExecutionStrategy | undefined,
): FactoryTemplateV1 {
  if (strategy?.kind !== "parallel_modules") {
    return template;
  }
  if (template.executionProfile !== "app-maker-checker.v1") {
    throw new FactoryTemplateCompileError(
      "parallel_template_ineligible",
      "Parallel module execution requires the Simple app execution profile.",
    );
  }
  const makers = template.stations.filter((station) => station.role === "maker");
  const checkers = template.stations.filter((station) => station.role === "checker");
  const terminalMakerId = terminalSimpleAppMakerId(template);
  const terminalMaker = terminalMakerId
    ? template.stations.find((station) => station.id === terminalMakerId)
    : undefined;
  if (!terminalMaker || checkers.length === 0) {
    throw new FactoryTemplateCompileError(
      "parallel_template_ineligible",
      "Parallel Simple app execution needs the reviewed Maker and Checker team.",
    );
  }
  const responsibility = makers
    .map((station) => `${station.name}: ${station.instructions}`)
    .join("\n\n");
  const architecture = {
    ...terminalMaker,
    id: "architecture",
    name: "Architecture",
    authority: "read" as const,
    binding: { kind: "pack_role" as const, role: "architecture" },
    checks: [],
    instructions:
      "Write architecture notes and the existing contract file: disjoint modules for the reviewed app intent. Do not rewrite UI or invent a new product.",
  };
  const architectureReview = {
    ...checkers[0]!,
    id: "architecture_check",
    name: "Architecture check",
    binding: { kind: "pack_role" as const, role: "architectureReview" },
    checks: [architecture.id],
    instructions:
      "Verdict only. Independently verify the architecture intent digest, module ownership, interfaces, and integration plan. Do not author product files.",
  };
  const implementation = {
    ...terminalMaker,
    id: "maker",
    name: "Module Makers",
    binding: { kind: "pack_role" as const, role: "implementation" },
    checks: [],
    instructions: `${terminalMaker.instructions}\n\nReviewed Maker responsibilities:\n${responsibility}`,
  };
  const integration = {
    ...terminalMaker,
    id: "integration",
    name: "Integration",
    binding: { kind: "pack_role" as const, role: "integration" },
    checks: [],
    instructions:
      "Wire a runnable app with a start command from every reviewed module capture. Do not add new features.",
  };
  const finalCheckers = checkers.map((checker, index) => ({
    ...checker,
    id: index === 0 ? "checker" : checker.id,
    binding: { kind: "pack_role" as const, role: "checking" },
    checks: [integration.id],
  }));
  const stations = [
    architecture,
    architectureReview,
    implementation,
    integration,
    ...finalCheckers,
  ];
  const ids = stations.map((station) => station.id);
  return {
    ...template,
    stations,
    dependencies: ids.slice(1).map((to, index) => ({
      from: ids[index]!,
      to,
      condition: "success" as const,
    })),
    layout: Object.fromEntries(ids.map((id, column) => [id, { column, order: 0 }])),
    limits: {
      ...template.limits,
      maxConcurrentStations: Math.max(
        template.limits.maxConcurrentStations,
        strategy.requestedWriterConcurrency,
      ),
    },
  };
}

function terminalSimpleAppMakerId(template: FactoryTemplateV1): string | null {
  if (template.executionProfile !== "app-maker-checker.v1") {
    return null;
  }
  const makers = template.stations.filter((station) => station.role === "maker");
  const outgoing = new Map(template.stations.map((station) => [station.id, [] as string[]]));
  for (const dependency of template.dependencies) {
    outgoing.get(dependency.from)?.push(dependency.to);
  }
  const terminal = makers.filter((candidate) =>
    makers.every(
      (maker) =>
        maker.id === candidate.id || dependencyPathExists(outgoing, maker.id, candidate.id),
    ),
  );
  if (terminal.length !== 1) {
    throw new FactoryTemplateCompileError(
      "simple_app_terminal_maker_missing",
      "Simple app needs one terminal Maker after every other Maker.",
    );
  }
  return terminal[0]!.id;
}

function dependencyPathExists(
  outgoing: ReadonlyMap<string, readonly string[]>,
  start: string,
  target: string,
): boolean {
  const pending = [start];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const current = pending.shift();
    if (!current || visited.has(current)) continue;
    if (current === target) return true;
    visited.add(current);
    pending.push(...(outgoing.get(current) ?? []));
  }
  return false;
}

function fallbackBinding(
  assembly: FactoryAssemblyV1,
  bindings: readonly HealthyBinding[],
): HealthyBinding {
  const provider = assembly.defaultMakerProvider;
  const configured = bindings.find((binding) => binding.provider === provider);
  return {
    provider,
    independenceClass:
      configured?.independenceClass ??
      bindingIndependenceClass(provider, assembly.resolvedProviderClasses) ??
      "unknown",
    healthy: true,
  };
}

function hasSinglePathReview(stations: readonly StationAssignment[]): boolean {
  return stations.some((checker) => {
    if (!checker.reviewsOutput) return false;
    const author = stations.find((station) => station.role === checker.reviewsOutput);
    return Boolean(author && author.independenceClass === checker.independenceClass);
  });
}

/**
 * A Checker's preferred model yields to independent review. When the team prefers (does not
 * require) a model in the same family as the station it checks, and another family is healthy,
 * the Checker takes the formation's independent choice, or else the first healthy model of
 * another family. A required model stays as chosen, and the run is single path.
 */
function keepPreferredReviewsIndependent(
  stations: StationAssignment[],
  baselineByRole: ReadonlyMap<string, StationAssignment>,
  bindings: readonly HealthyBinding[],
): void {
  for (const checker of stations) {
    if (!checker.reviewsOutput || checker.providerPin === "required") continue;
    const author = stations.find((station) => station.role === checker.reviewsOutput);
    if (!author || author.independenceClass !== checker.independenceClass) continue;
    const formed = baselineByRole.get(checker.sourceRole ?? checker.role);
    const independent =
      formed && formed.independenceClass !== author.independenceClass
        ? { provider: formed.provider, independenceClass: formed.independenceClass }
        : bindings.find(
            (binding) => binding.healthy && binding.independenceClass !== author.independenceClass,
          );
    if (!independent) continue;
    checker.provider = independent.provider;
    checker.independenceClass = independent.independenceClass;
  }
}

function resolveModelChoice(
  choice: FactoryTemplateV1["defaultModelChoice"],
  baseline: StationAssignment,
  bindings: HealthyBinding[],
): { provider: ProviderModelRef; independenceClass: string; pin: "preferred" | "required" } {
  if (choice.mode === "auto") {
    return {
      provider: baseline.provider,
      independenceClass: baseline.independenceClass,
      pin: "preferred",
    };
  }
  const selected = bindings.find(
    (binding) => binding.healthy && binding.provider === choice.binding,
  );
  if (!selected) {
    if (choice.mode === "require") {
      throw new FactoryTemplateCompileError(
        "required_binding_unavailable",
        `${choice.binding} is required but is not available on this host.`,
      );
    }
    return {
      provider: baseline.provider,
      independenceClass: baseline.independenceClass,
      pin: "preferred",
    };
  }
  return {
    provider: selected.provider,
    independenceClass: selected.independenceClass,
    pin: choice.mode === "require" ? "required" : "preferred",
  };
}

function stationIdForTemplateStation(stationId: string): `station_${string}` {
  return `station_${stationId.replace(/[^a-z0-9_]/g, "_")}`;
}

function requireRuntimeId(
  ids: ReadonlyMap<string, `station_${string}`>,
  templateStationId: string,
): `station_${string}` {
  const id = ids.get(templateStationId);
  if (!id) {
    throw new FactoryTemplateCompileError(
      "unknown_dependency_endpoint",
      `Template station ${templateStationId} was not found.`,
    );
  }
  return id;
}

function requireRuntimeRole(roles: ReadonlyMap<string, string>, templateStationId: string): string {
  const role = roles.get(templateStationId);
  if (!role) {
    throw new FactoryTemplateCompileError(
      "unknown_pack_role",
      `Template station ${templateStationId} has no software-delivery role.`,
    );
  }
  return role;
}
