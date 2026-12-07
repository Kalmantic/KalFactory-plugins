import { executionLimits, limitReached } from "../execution-limits.shared";
import type {
  ArchitectureContractV1,
  FactoryAssemblyV1,
  FactoryClaimV1,
  FactoryCommand,
  FactoryPlan,
  FactoryStatus,
  ReceiptPresence,
  RequiredReceiptKind,
  RunnableHandoffReceipt,
  StationAssignment,
} from "../contracts.shared";
import {
  EngineFactSchema,
  FactoryDeliveryLabelSchema,
  stationSourceRole,
} from "../contracts.shared";
import { compileStationGraph } from "../engine/compile-graph.shared";
import { NativeEngineError } from "../engine/errors.shared";
import { bindingIndependenceClass } from "../harness/provider-binding-identity.shared";
import type { FactoryPack } from "../packs/pack.shared";
import { packEntryAppliesToExecutionStrategy } from "../packs/pack.shared";
import {
  architectureNeedsHttpProcess,
  architectureNeedsTestsDir,
  moduleOwnsStartable,
  moduleOwnsTests,
  packageJsonOffHttpModule,
} from "../packs/module-write-scopes.shared";

export class FactoryPolicyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FactoryPolicyError";
    this.code = code;
  }
}

export interface PolicyOk {
  ok: true;
}

export interface PolicyDenied {
  ok: false;
  code: string;
  message: string;
}

export type PolicyResult = PolicyOk | PolicyDenied;

export function deny(code: string, message: string): PolicyDenied {
  return { ok: false, code, message };
}

export function allow(): PolicyOk {
  return { ok: true };
}

export function assertPolicy(result: PolicyResult): void {
  if (!result.ok) {
    throw new FactoryPolicyError(result.code, result.message);
  }
}

export function parseEngineFact(value: string): PolicyResult {
  const parsed = EngineFactSchema.safeParse(value);
  if (!parsed.success) {
    return deny("illegal_engine_fact", `Workflow engines cannot assert "${value}"`);
  }
  return allow();
}

export function parseDeliveryLabel(value: string): PolicyResult {
  const parsed = FactoryDeliveryLabelSchema.safeParse(value);
  if (!parsed.success) {
    return deny("illegal_success_label", `Illegal Factory success label "${value}"`);
  }
  return allow();
}

export function assertCommandRevision(
  snapshotRevision: number,
  command: FactoryCommand,
): PolicyResult {
  if (command.expectedRevision !== snapshotRevision) {
    return deny(
      "stale_revision",
      `Command ${command.id} expected revision ${command.expectedRevision}, snapshot is ${snapshotRevision}`,
    );
  }
  return allow();
}

function stationForRole(plan: FactoryPlan, role: string): StationAssignment | undefined {
  return plan.stations.find((station) => stationSourceRole(station) === role);
}

interface ReviewPair {
  author: StationAssignment;
  reviewer: StationAssignment;
}

function reviewPairsForOutput(pack: FactoryPack, plan: FactoryPlan, output: string): ReviewPair[] {
  const authors = new Map(
    plan.stations
      .filter((station) => stationSourceRole(station) === output && station.reviewsOutput === null)
      .map((station) => [station.role, station]),
  );
  return plan.stations.flatMap((reviewer) => {
    const reviewedRole = reviewer.reviewsOutput;
    if (!reviewedRole) return [];
    const author = authors.get(reviewedRole);
    return pack.roles[stationSourceRole(reviewer)] && author ? [{ author, reviewer }] : [];
  });
}

function planExecutionStrategy(plan: FactoryPlan): "serial" | "parallel_modules" {
  return plan.executionStrategy?.kind ?? "serial";
}

export function authorizePlan(
  pack: FactoryPack,
  assembly: FactoryAssemblyV1,
  plan: FactoryPlan,
): PolicyResult {
  if (plan.stations.length === 0) {
    return deny("empty_plan", "A Factory plan needs at least one station");
  }
  for (const station of plan.stations) {
    if (
      (station.provider.startsWith("pi/") || station.provider.startsWith("factory-goose/")) &&
      bindingIndependenceClass(station.provider, assembly.resolvedProviderClasses) !==
        station.independenceClass
    ) {
      return deny(
        "invalid_independence",
        "This provider requires an exact host-qualified model vendor before Factory execution.",
      );
    }
  }

  const executionStrategy = planExecutionStrategy(plan);
  for (const [roleName, role] of Object.entries(pack.roles)) {
    if (!packEntryAppliesToExecutionStrategy(role, executionStrategy)) continue;
    if (!stationForRole(plan, roleName)) {
      return deny("skipped_pack_role", `Plan is missing pack role ${roleName}`);
    }
  }

  const roleNames = plan.stations.map((station) => station.role);
  if (new Set(roleNames).size !== roleNames.length) {
    return deny("duplicate_role", "Plan includes duplicate pack roles");
  }

  for (const gate of pack.gates) {
    if (!packEntryAppliesToExecutionStrategy(gate, executionStrategy)) continue;
    if (!gate.independentReview) {
      continue;
    }
    const pairs = reviewPairsForOutput(pack, plan, gate.output);
    if (pairs.length === 0) {
      return deny("skipped_pack_gate", `Missing independent review for ${gate.output}`);
    }
    if (pairs.some(({ author, reviewer }) => author.stationId === reviewer.stationId)) {
      return deny("self_check", "A product-writing generation cannot check its own work");
    }
    if (plan.resolvedAssurance === "independent") {
      if (
        !pairs.some(
          ({ author, reviewer }) => author.independenceClass !== reviewer.independenceClass,
        )
      ) {
        return deny(
          "invalid_independence",
          `Independent review of ${gate.output} requires different provider classes`,
        );
      }
    }
  }

  const writeStations = plan.stations.filter((station) => station.authority === "write");
  if (writeStations.length > assembly.limits.maxConcurrentWriters * 4) {
    return deny("limit_breach", "Plan exceeds bounded writer capacity");
  }

  return allow();
}

export function authorizeDelivery(input: {
  pack: FactoryPack;
  receipts: ReceiptPresence;
  runnable: RunnableHandoffReceipt | null;
  proposedLabel: string;
  productLook?: "verified" | "pending" | "failed" | "skipped" | null;
}): PolicyResult {
  const label = parseDeliveryLabel(input.proposedLabel);
  if (!label.ok) {
    return label;
  }

  for (const kind of input.pack.completion.requiredReceipts) {
    if (!receiptPresent(input.receipts, kind)) {
      return deny("missing_receipt", `Delivery requires the ${kind} receipt`);
    }
  }

  if (input.pack.completion.primaryOutcome === "working_application") {
    if (!input.runnable) {
      return deny("missing_runnable_proof", "Greenfield delivery requires a crash-free app start");
    }
    if (input.runnable.crashed || !input.runnable.ready) {
      return deny(
        "app_crashed",
        "Greenfield delivery requires the delivered app to start without crashing",
      );
    }
    if (input.productLook !== "verified") {
      return deny(
        "product_look_failed",
        "Greenfield delivery requires a usable, styled primary page and independent browser review against the user's intent.",
      );
    }
  }

  if (input.pack.completion.primaryOutcome === "review_ready_change") {
    if (!input.runnable || input.runnable.crashed) {
      return deny(
        "change_unrunnable",
        "Brownfield delivery requires the change to run without crashing",
      );
    }
  }

  return allow();
}

export function authorizeStationAuthority(pack: FactoryPack, plan: FactoryPlan): PolicyResult {
  for (const station of plan.stations) {
    const sourceRole = stationSourceRole(station);
    const role = pack.roles[sourceRole];
    if (!role) {
      return deny("unknown_role", `Plan includes unknown role ${sourceRole}`);
    }
    if (role.authority !== station.authority) {
      return deny(
        "authority_mismatch",
        `Role ${sourceRole} has ${station.authority} authority but the pack requires ${role.authority}`,
      );
    }
    if (station.reviewsOutput && station.authority !== "verify") {
      return deny(
        "authority_mismatch",
        `Review station ${station.role} must have verify authority`,
      );
    }
    if (station.authority === "write" && station.reviewsOutput) {
      return deny("self_check", "A product-writing generation cannot check its own work");
    }
  }
  return allow();
}

export function authorizeLimits(assembly: FactoryAssemblyV1, plan: FactoryPlan): PolicyResult {
  if (limitReached(plan.revision - 1, executionLimits(assembly).maxPlanRevisions)) {
    return deny("limit_breach", "Plan revision exceeds maxPlanRevisions");
  }
  const parallelWriters = plan.stations.filter(
    (station) => station.authority === "write" && station.parallelizable,
  );
  if (
    executionLimits(assembly).maxGenerationsPerRole !== null &&
    parallelWriters.length >
      assembly.limits.maxConcurrentWriters * executionLimits(assembly).maxGenerationsPerRole!
  ) {
    return deny("limit_breach", "Plan exceeds bounded writer generations");
  }
  return allow();
}

export function authorizeAssurance(assembly: FactoryAssemblyV1, plan: FactoryPlan): PolicyResult {
  if (
    assembly.assurance.mode === "independent_required" &&
    plan.resolvedAssurance !== "independent"
  ) {
    return deny("invalid_independence", "Independent assurance is required");
  }
  if (
    plan.resolvedAssurance === "single_path" &&
    !assembly.assurance.allowSinglePathFallback &&
    assembly.assurance.mode !== "single_path"
  ) {
    return deny("single_path_not_allowed", "Single-path delivery is not allowed by this Assembly");
  }
  return allow();
}

export function authorizeParallelWriteScope(input: {
  plan: FactoryPlan;
  architecture: ArchitectureContractV1 | null;
}): PolicyResult {
  const writers = input.plan.stations.filter(
    (station) => station.authority === "write" && station.parallelizable,
  );
  if (writers.length < 2) {
    return allow();
  }
  if (!input.plan.stations.some((station) => stationSourceRole(station) === "integration")) {
    return deny("parallel_without_integration", "Parallel writers require an Integration station");
  }
  if (!input.architecture) {
    return deny(
      "missing_architecture_contract",
      "Parallel writers require a reviewed architecture contract",
    );
  }
  const architecture = input.architecture;
  if (architecture.modules.length < 2) {
    return deny(
      "missing_architecture_contract",
      "Parallel writers require at least two owned modules",
    );
  }
  const moduleIds = architecture.modules.map((module) => module.id);
  if (new Set(moduleIds).size !== moduleIds.length) {
    return deny("overlapping_write_scope", "Architecture modules must have unique ids");
  }
  for (const moduleId of moduleIds) {
    if (!architecture.integrationOrder.includes(moduleId)) {
      return deny(
        "missing_integration_order",
        `Module ${moduleId} is missing from integrationOrder`,
      );
    }
  }
  for (let i = 0; i < architecture.modules.length; i += 1) {
    for (let j = i + 1; j < architecture.modules.length; j += 1) {
      if (scopesOverlap(architecture.modules[i].writeScopes, architecture.modules[j].writeScopes)) {
        return deny(
          "overlapping_write_scope",
          `Modules ${architecture.modules[i].id} and ${architecture.modules[j].id} have overlapping write scopes`,
        );
      }
    }
  }
  for (const shared of architecture.sharedContracts) {
    if (typeof shared === "string") {
      continue;
    }
    if (shared.contractTests.length === 0) {
      return deny(
        "missing_interface_tests",
        `Shared contract ${shared.id} is missing contract tests`,
      );
    }
    for (const module of architecture.modules) {
      if (pathInScopes(shared.schemaOrPath, module.writeScopes)) {
        return deny(
          "shared_owned_by_module",
          `Shared contract ${shared.id} sits inside module ${module.id} write scope`,
        );
      }
    }
  }
  if (
    architectureNeedsHttpProcess(architecture) &&
    !architecture.modules.some((module) => moduleOwnsStartable(module.writeScopes))
  ) {
    return deny(
      "missing_startable_owner",
      "Parallel writers need one module that owns package.json or server.mjs",
    );
  }
  if (architectureNeedsHttpProcess(architecture) && packageJsonOffHttpModule(architecture)) {
    return deny(
      "package_json_off_http_module",
      "package.json must stay with the HTTP process module",
    );
  }
  if (
    architectureNeedsTestsDir(architecture) &&
    !architecture.modules.some((module) => moduleOwnsTests(module.writeScopes))
  ) {
    return deny("missing_tests_owner", "Parallel writers need one module that owns tests/");
  }
  return allow();
}

export function authorizeIntent(pack: FactoryPack, receipts: ReceiptPresence): PolicyResult {
  if (pack.completion.requiredReceipts.includes("intent") && !receipts.intent) {
    return deny("missing_receipt", "Delivery requires the intent receipt");
  }
  return allow();
}

export function authorizeClaimProvenance(claim: FactoryClaimV1): PolicyResult {
  const fromEngine = claim.sourceId.startsWith("engine:") || claim.sourceId.startsWith("native.v1");
  if (!fromEngine) {
    return allow();
  }
  if (claim.kind !== "observed_fact") {
    return deny("illegal_claim_kind", "Engine sources may only record mechanical observed facts");
  }
  if (FactoryDeliveryLabelSchema.safeParse(claim.statement).success) {
    return deny("illegal_success_label", "Engine claims cannot assert a Factory delivery label");
  }
  return allow();
}

export function authorizeAcceptedPlan(input: {
  pack: FactoryPack;
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
  architecture: ArchitectureContractV1 | null;
  customDependenciesByStation?: Readonly<Record<string, readonly string[]>>;
}): PolicyResult {
  const checks = [
    authorizePlan(input.pack, input.assembly, input.plan),
    authorizeStationAuthority(input.pack, input.plan),
    authorizeLimits(input.assembly, input.plan),
    authorizeAssurance(input.assembly, input.plan),
    authorizePackGateReachability(input.pack, input.plan),
    authorizeParallelWriteScope({ plan: input.plan, architecture: input.architecture }),
    authorizeStationGraph(input.plan, input.customDependenciesByStation),
  ];
  for (const check of checks) {
    if (!check.ok) {
      return check;
    }
  }
  return allow();
}

export function authorizePackGateReachability(pack: FactoryPack, plan: FactoryPlan): PolicyResult {
  let compiled;
  try {
    compiled = compileStationGraph(plan.stations);
  } catch (error) {
    if (error instanceof NativeEngineError) {
      return deny(error.code, error.message);
    }
    throw error;
  }
  const byId = new Map(compiled.map((station) => [station.id, station]));
  const executionStrategy = planExecutionStrategy(plan);
  for (const gate of pack.gates) {
    if (!packEntryAppliesToExecutionStrategy(gate, executionStrategy)) continue;
    const pairs = reviewPairsForOutput(pack, plan, gate.output);
    if (pairs.length === 0) continue;
    for (const { author, reviewer } of pairs) {
      if (!dependsTransitivelyOn(byId, reviewer.stationId, author.stationId)) {
        return deny(
          "review_before_maker",
          `Review of ${gate.output} can run before its Maker completes`,
        );
      }
    }
    if (gate.beforeParallelWriters) {
      const parallelWriters = plan.stations.filter((station) => station.parallelizable);
      const reviewerBlocksWriters = pairs.some(({ reviewer }) =>
        parallelWriters.every((writer) =>
          dependsTransitivelyOn(byId, writer.stationId, reviewer.stationId),
        ),
      );
      if (!reviewerBlocksWriters) {
        return deny("pack_gate_bypassed", `Parallel work can run before review of ${gate.output}`);
      }
    }
  }
  return allow();
}

export function authorizeStationGraph(
  plan: FactoryPlan,
  customDependenciesByStation?: Readonly<Record<string, readonly string[]>>,
): PolicyResult {
  try {
    compileStationGraph(plan.stations, { customDependenciesByStation });
    return allow();
  } catch (error) {
    if (error instanceof NativeEngineError) {
      return deny(error.code, error.message);
    }
    throw error;
  }
}

function dependsTransitivelyOn(
  byId: ReadonlyMap<string, { dependsOn: readonly string[] }>,
  stationId: string,
  ancestorId: string,
): boolean {
  const queue = [...(byId.get(stationId)?.dependsOn ?? [])];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    if (current === ancestorId) return true;
    seen.add(current);
    queue.push(...(byId.get(current)?.dependsOn ?? []));
  }
  return false;
}

export function statusAfterEngineCompletion(facts: string[]): FactoryStatus {
  for (const fact of facts) {
    const parsed = parseEngineFact(fact);
    if (!parsed.ok) {
      throw new FactoryPolicyError(parsed.code, parsed.message);
    }
  }
  if (facts.includes("failed") || facts.includes("canceled")) {
    return "failed";
  }
  return "running";
}

function normalizeScope(scope: string): string {
  return scope.replace(/\/+$/, "");
}

function pathInScopes(path: string, scopes: string[]): boolean {
  const target = normalizeScope(path);
  return scopes.some((scope) => {
    const prefix = normalizeScope(scope);
    return target === prefix || target.startsWith(`${prefix}/`);
  });
}

function scopesOverlap(left: string[], right: string[]): boolean {
  return left.some((a) =>
    right.some((b) => {
      const first = normalizeScope(a);
      const second = normalizeScope(b);
      return first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`);
    }),
  );
}

function receiptPresent(receipts: ReceiptPresence, kind: RequiredReceiptKind): boolean {
  return receipts[kind];
}
