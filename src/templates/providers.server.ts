import { hasRecoveryModelAccess } from "@openkals/plugin/server";
import {
  ProviderRetryIssueSchema,
  providerRetryMessage,
  type ProviderRetryIssue,
} from "../provider-retry.shared";
import type { ProviderModelRef } from "../ids.shared";
import {
  gooseCatalogIndependenceClass,
  piCatalogIndependenceClass,
} from "../harness/provider-binding-identity.shared";
import { applyHostModelOrder } from "../harness/provider-model-order.shared";
import { recordHostModelPrice } from "../harness/model-cost.shared";

// COMPAT(factoryRecoveryAccess): added in v2.6.26, remove after 2027-05-18.
// Older hosts can load Factory; automatic recovery requires the shared access capability.
const recoveryModelAccess =
  typeof hasRecoveryModelAccess === "function" ? hasRecoveryModelAccess : null;

export class RecoveryAccessUnsupportedError extends Error {
  constructor() {
    super("Update the host to check signed-in replacement models for automatic recovery.");
    this.name = "RecoveryAccessUnsupportedError";
  }
}

export type ProviderAuthStatus = "authenticated" | "unauthenticated" | "unknown";

export interface HostProviderHint {
  id: string;
  ready: boolean;
  enabled: boolean;
  loading?: boolean;
  error?: string | null;
  /** The host reports whether this provider is signed in. Absent means unknown. */
  authStatus?: ProviderAuthStatus;
}

export interface HostProviderCatalog {
  bindings: ProviderModelRef[];
  /** Exact model access observed in this catalog scope, never inferred from configuration. */
  authenticatedBindings?: ProviderModelRef[];
  defaultBindings: ProviderModelRef[];
  providers: HostProviderHint[];
  complete: boolean;
  message: string | null;
  bindingClasses?: Record<string, string>;
  excludedBindings?: string[];
  /**
   * The host's own preference order for the models it offers. The host already
   * knows which model it prefers and in what order; the plugin re-deriving that
   * from a string table is how the plugin and the host drift apart.
   */
  modelOrder?: ProviderModelRef[];
}

interface NormalizedProviderEntry extends HostProviderHint {
  loading: boolean;
  models: unknown[] | null;
  credentialedModelIds?: string[];
}

/**
 * Providers the host reports as signed out. A run that needs one of these
 * fails on its first turn, so the caller has to name it before the run starts.
 */
export function signedOutProviders(catalog: HostProviderCatalog): string[] {
  return catalog.providers
    .filter((provider) => provider.authStatus === "unauthenticated")
    .map((provider) => provider.id)
    .sort();
}

export interface HostProviderCatalogClock {
  now(): number;
  schedule(delayMs: number, callback: () => void): () => void;
}

interface CatalogBudget {
  clock: HostProviderCatalogClock;
  deadline: number;
}

const realCatalogClock: HostProviderCatalogClock = {
  now: () => performance.now(),
  schedule(delayMs, callback) {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};

class CatalogBudgetExpired extends Error {}

export class ProviderRetryError extends Error {
  constructor(readonly issue: ProviderRetryIssue) {
    super(providerRetryMessage(issue));
  }
}

function retryError(
  code: ProviderRetryIssue["code"],
  phase: ProviderRetryIssue["phase"],
  providerId?: string,
): ProviderRetryError {
  const safe = ProviderRetryIssueSchema.safeParse({
    code,
    phase,
    ...(providerId ? { providerId } : {}),
  });
  return new ProviderRetryError(safe.success ? safe.data : { code, phase });
}

function authProvider(
  catalog: HostProviderCatalog,
  targets: readonly string[],
): string | undefined {
  return catalog.providers.find(
    (provider) =>
      targets.includes(provider.id) &&
      !provider.ready &&
      !provider.loading &&
      /\b(?:unauthorized|unauthenticated|not authenticated|login required|log in|sign in|authentication required)\b/i.test(
        provider.error ?? "",
      ),
  )?.id;
}

// Leave room for planning/persistence inside the enclosing 30-second plugin RPC.
export const INTERACTIVE_PROVIDER_PREFLIGHT_TIMEOUT_MS = 5000;

interface InteractiveProviderOptions {
  cwd?: string;
  supportedProviderIds?: readonly string[];
  clock?: HostProviderCatalogClock;
}

export interface HostProviderPreflight {
  catalog: HostProviderCatalog;
  usage: HostProviderUsage[] | null;
}

/** Read-only interactive observation; expiration never cancels or starts a worker. */
export async function loadInteractiveHostProviderPreflight(
  api: unknown,
  options: InteractiveProviderOptions = {},
): Promise<HostProviderPreflight> {
  const clock = options.clock ?? realCatalogClock;
  const budget = { clock, deadline: clock.now() + INTERACTIVE_PROVIDER_PREFLIGHT_TIMEOUT_MS };
  const catalog = await loadHostProviderCatalogWithinBudget(api, options, budget);
  const usage = await loadHostProviderUsageWithinBudget(api, budget);
  return { catalog, usage };
}

export async function loadInteractiveHostProviderCatalog(
  api: unknown,
  options: InteractiveProviderOptions = {},
): Promise<HostProviderCatalog> {
  return await loadHostProviderCatalog(api, {
    ...options,
    timeoutMs: INTERACTIVE_PROVIDER_PREFLIGHT_TIMEOUT_MS,
  });
}

export async function loadHostProviderCatalog(
  api: unknown,
  options: {
    cwd?: string;
    supportedProviderIds?: readonly string[];
    timeoutMs?: number;
    clock?: HostProviderCatalogClock;
  } = {},
): Promise<HostProviderCatalog> {
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0)
  ) {
    throw new RangeError("Provider catalog timeout must be finite and nonnegative");
  }
  // Interactive callers share one deadline across every scope and provider call.
  // No option preserves the intake/runtime's existing discovery behavior.
  const clock = options.clock ?? realCatalogClock;
  const budget =
    options.timeoutMs === undefined
      ? undefined
      : { clock, deadline: clock.now() + options.timeoutMs };
  return await loadHostProviderCatalogWithinBudget(api, options, budget);
}

/** Refresh only a settled missing catalog for providers in the approved plan. */
export async function refreshWaitingProviderCatalog(
  api: unknown,
  options: {
    cwd: string;
    supportedProviderIds: readonly string[];
    approvedProviderIds: readonly string[];
    requiredProviderIds?: readonly string[];
    acceptCatalog?: (
      catalog: HostProviderCatalog,
      usage: readonly HostProviderUsage[] | null,
    ) => boolean;
    loadUsageForAcceptance?: boolean;
    clock?: HostProviderCatalogClock;
    assertActive?: () => void;
  },
): Promise<void> {
  const clock = options.clock ?? realCatalogClock;
  const budget = { clock, deadline: clock.now() + INTERACTIVE_PROVIDER_PREFLIGHT_TIMEOUT_MS };
  const supported = new Set(options.supportedProviderIds);
  const approved = [
    ...new Set(options.approvedProviderIds.filter((id) => supported.has(id))),
  ].sort();
  const required = [
    ...new Set((options.requiredProviderIds ?? []).filter((id) => supported.has(id))),
  ];
  if (approved.length === 0) throw retryError("catalog_unavailable", "catalog");
  const providerApi = providerApiFrom(api);
  if (!providerApi) throw retryError("catalog_unavailable", "catalog");
  const usage = options.loadUsageForAcceptance
    ? await loadHostProviderUsageWithinBudget(api, budget)
    : null;
  if (budget.clock.now() >= budget.deadline) throw retryError("timeout", "catalog");

  const read = async (
    providerIds: readonly string[] = options.supportedProviderIds,
  ): Promise<HostProviderCatalog> => {
    options.assertActive?.();
    const hostWide = await loadScopedHostProviderCatalog(api, {
      supportedProviderIds: providerIds,
      waitForReadyTimeoutMs: 0,
      budget,
    });
    options.assertActive?.();
    const scoped = await loadScopedHostProviderCatalog(api, {
      cwd: options.cwd,
      supportedProviderIds: providerIds,
      waitForReadyTimeoutMs: 0,
      budget,
    });
    options.assertActive?.();
    return mergeHostProviderCatalogs(scoped, hostWide);
  };
  const before = await read();
  if (budget.clock.now() >= budget.deadline) {
    throw retryError("timeout", "catalog");
  }
  const hasRequired = (catalog: HostProviderCatalog): boolean =>
    required.every((id) =>
      catalog.bindings.some((binding) => binding.slice(0, binding.indexOf("/")) === id),
    );
  const acceptsCatalog =
    options.acceptCatalog ??
    ((catalog: HostProviderCatalog) => catalog.bindings.length > 0 && hasRequired(catalog));
  if (acceptsCatalog(before, usage)) return;
  const missingRequired = required.filter(
    (id) => !before.bindings.some((binding) => binding.slice(0, binding.indexOf("/")) === id),
  );
  const targets = missingRequired.length > 0 ? missingRequired : approved;
  const relevant = before.providers.filter((provider) => targets.includes(provider.id));
  // Settled auth errors are cached by the host. An explicit Retry must refresh
  // them after external sign-in before deciding whether authentication still fails.
  if (relevant.some((provider) => provider.loading)) {
    throw retryError("loading", "catalog");
  }
  if (!before.complete && relevant.length === 0) {
    throw retryError("catalog_unavailable", "catalog");
  }
  if (!before.complete && relevant.some((provider) => provider.ready)) {
    const selected = await read(targets);
    if (budget.clock.now() >= budget.deadline) throw retryError("timeout", "catalog");
    if (acceptsCatalog(selected, usage) && budget.clock.now() < budget.deadline) return;
    if (!selected.complete) {
      throw retryError("catalog_unavailable", "catalog");
    }
  }
  options.assertActive?.();
  let refreshed: Record<string, unknown> | null;
  try {
    refreshed = asRecord(
      await callCatalogMethod(providerApi, "refresh", budget, { providers: targets }),
    );
  } catch (error) {
    throw retryError(error instanceof CatalogBudgetExpired ? "timeout" : "unknown", "refresh");
  }
  options.assertActive?.();
  if (refreshed?.acknowledged !== true) {
    throw retryError("refresh_unacknowledged", "refresh");
  }
  const after = await read();
  if (budget.clock.now() >= budget.deadline) throw retryError("timeout", "verify");
  if (acceptsCatalog(after, usage)) return;
  const afterAuth = authProvider(after, targets);
  if (afterAuth) throw retryError("authentication", "verify", afterAuth);
  if (after.providers.some((provider) => targets.includes(provider.id) && provider.loading))
    throw retryError("loading", "verify");
  if (!after.complete) throw retryError("catalog_unavailable", "verify");
  throw retryError("model_unavailable", "verify");
}

async function loadHostProviderCatalogWithinBudget(
  api: unknown,
  options: { cwd?: string; supportedProviderIds?: readonly string[] },
  budget?: CatalogBudget,
): Promise<HostProviderCatalog> {
  const hostWide = await loadScopedHostProviderCatalog(api, {
    supportedProviderIds: options.supportedProviderIds,
    budget,
  });
  if (!options.cwd) {
    return hostWide;
  }
  const scoped = await loadScopedHostProviderCatalog(api, {
    ...options,
    budget,
    waitForAllSupportedLoading: true,
  });
  return mergeHostProviderCatalogs(scoped, hostWide);
}

export function mergeHostProviderCatalogs(
  scoped: HostProviderCatalog,
  hostWide: HostProviderCatalog,
): HostProviderCatalog {
  const providersById = new Map<string, HostProviderHint>();
  for (const provider of [...hostWide.providers, ...scoped.providers]) {
    const existing = providersById.get(provider.id);
    const ready = Boolean(existing?.ready || provider.ready);
    const authStatus = provider.authStatus ?? existing?.authStatus;
    providersById.set(provider.id, {
      id: provider.id,
      ready,
      enabled: Boolean(existing?.enabled || provider.enabled),
      ...(!ready && (existing?.loading || provider.loading) ? { loading: true } : {}),
      ...(!ready && (provider.error || existing?.error)
        ? { error: provider.error ?? existing?.error ?? null }
        : {}),
      ...(authStatus ? { authStatus } : {}),
    });
  }
  const complete = scoped.complete && hostWide.complete;
  const excludedBindings = [
    ...new Set([...(hostWide.excludedBindings ?? []), ...(scoped.excludedBindings ?? [])]),
  ];
  const excluded = new Set(excludedBindings);
  const bindingClasses = Object.fromEntries(
    Object.entries({ ...hostWide.bindingClasses, ...scoped.bindingClasses }).filter(
      ([binding]) => !excluded.has(binding),
    ),
  );
  const defaultByProvider = new Map<string, ProviderModelRef>();
  for (const binding of hostWide.defaultBindings ?? []) {
    defaultByProvider.set(binding.split("/")[0]!, binding);
  }
  for (const provider of scoped.providers) defaultByProvider.delete(provider.id);
  for (const binding of scoped.defaultBindings ?? []) {
    defaultByProvider.set(binding.split("/")[0]!, binding);
  }
  const bindings = [...new Set([...hostWide.bindings, ...scoped.bindings])]
    .filter((binding) => !excluded.has(binding))
    .sort();
  const modelOrder = [
    ...new Set([...(hostWide.modelOrder ?? []), ...(scoped.modelOrder ?? [])]),
  ].filter((binding) => bindings.includes(binding));
  const available = new Set(bindings);
  const defaultBindings = [...defaultByProvider.values()]
    .filter((binding) => available.has(binding))
    .sort();
  applyHostModelOrder(modelOrder);
  return {
    bindings,
    // The workdir observation owns access. Host-wide evidence cannot fill a failed,
    // missing or signed-out workdir observation.
    ...((scoped.authenticatedBindings?.length ?? 0) > 0
      ? {
          authenticatedBindings: scoped.authenticatedBindings!.filter((binding) =>
            available.has(binding),
          ),
        }
      : {}),
    defaultBindings,
    ...(Object.keys(bindingClasses).length ? { bindingClasses } : {}),
    ...(excludedBindings.length ? { excludedBindings } : {}),
    ...(modelOrder.length ? { modelOrder } : {}),
    providers: [...providersById.values()],
    complete,
    message: complete ? null : (hostWide.message ?? scoped.message),
  };
}

async function loadScopedHostProviderCatalog(
  api: unknown,
  options: {
    cwd?: string;
    supportedProviderIds?: readonly string[];
    waitForReadyTimeoutMs?: number;
    waitForAllSupportedLoading?: boolean;
    budget?: CatalogBudget;
  } = {},
): Promise<HostProviderCatalog> {
  const providerApi = providerApiFrom(api);
  if (!providerApi) return incomplete("The host provider catalog is unavailable.");
  let snapshot: unknown;
  try {
    snapshot = await callCatalogMethod(
      providerApi,
      "snapshot",
      options.budget,
      cwdOptions(options.cwd),
    );
  } catch {
    return incomplete("The host provider catalog could not be loaded.");
  }
  const waitMs = options.waitForReadyTimeoutMs;
  let discoveryExpired = false;
  const shouldWaitForDiscovery = options.waitForAllSupportedLoading
    ? hasLoadingSupportedEntries(snapshot, options.supportedProviderIds)
    : !snapshotHasReadySupportedModels(snapshot, options.supportedProviderIds) &&
      hasLoadingEntries(snapshot);
  if (waitMs !== 0 && shouldWaitForDiscovery && typeof providerApi.waitForReady === "function") {
    try {
      snapshot = await callCatalogMethod(providerApi, "waitForReady", options.budget, {
        ...cwdOptions(options.cwd),
        timeoutMs: Math.min(
          waitMs ?? 30_000,
          options.budget
            ? Math.max(0, options.budget.deadline - options.budget.clock.now())
            : 30_000,
        ),
      });
    } catch (error) {
      // Keep the snapshot already loaded; harvest any providers that are ready.
      discoveryExpired = error instanceof CatalogBudgetExpired;
    }
  }

  const normalized = normalizeSnapshot(snapshot);
  if (!normalized) {
    return incomplete("The host returned an unsupported provider catalog.");
  }
  const supported = options.supportedProviderIds ? new Set(options.supportedProviderIds) : null;
  const entries = normalized.filter((entry) => !supported || supported.has(entry.id));
  const providers = entries.map(({ id, ready, enabled, loading, error, authStatus }) => ({
    id,
    ready,
    enabled,
    ...(loading ? { loading: true } : {}),
    ...(error ? { error } : {}),
    ...(authStatus ? { authStatus } : {}),
  }));
  const stillLoading = entries.some((entry) => entry.enabled && entry.loading);
  const bindings: ProviderModelRef[] = [];
  const authenticatedBindings: ProviderModelRef[] = [];
  const defaultBindings: ProviderModelRef[] = [];
  const modelOrder: ProviderModelRef[] = [];
  const bindingClasses: Record<string, string> = {};
  const excludedBindings: string[] = [];
  let completeCatalog = !stillLoading && !discoveryExpired;
  for (const entry of entries) {
    if (!entry.enabled || !entry.ready) continue;
    let models = entry.models;
    if (models === null) {
      if (typeof providerApi.listModels !== "function") {
        completeCatalog = false;
        continue;
      }
      try {
        const result = await callCatalogMethod(
          providerApi,
          "listModels",
          options.budget,
          entry.id,
          cwdOptions(options.cwd),
        );
        const payload = asRecord(result);
        if (!payload || payload.error || !Array.isArray(payload.models)) {
          completeCatalog = false;
          continue;
        }
        models = payload.models;
      } catch {
        completeCatalog = false;
        continue;
      }
    }
    const preferredModel = models.find((model) => asRecord(model)?.isDefault === true) ?? models[0];
    for (const model of models) {
      const record = asRecord(model);
      if (!record || typeof record.id !== "string" || record.id.length === 0) {
        completeCatalog = false;
        continue;
      }
      if (record.isSelectable === false) continue;
      const binding = `${entry.id}/${record.id}` as ProviderModelRef;
      if (entry.id === "pi" || entry.id === "factory-goose") {
        const independenceClass =
          entry.id === "pi"
            ? piCatalogIndependenceClass(record)
            : gooseCatalogIndependenceClass(record);
        if (!independenceClass) {
          excludedBindings.push(binding);
          continue;
        }
        bindingClasses[binding] = independenceClass;
      }
      bindings.push(binding);
      if (
        recoveryModelAccess?.(entry, {
          id: record.id,
          aliases: Array.isArray(record.aliases)
            ? record.aliases.filter((alias): alias is string => typeof alias === "string")
            : undefined,
        })
      )
        authenticatedBindings.push(binding);
      modelOrder.push(binding);
      recordHostModelPrice(binding, entry.id, record);
      if (model === preferredModel) defaultBindings.push(binding);
    }
  }
  applyHostModelOrder(modelOrder);
  return {
    bindings: [...new Set(bindings)].sort(),
    ...(authenticatedBindings.length
      ? { authenticatedBindings: [...new Set(authenticatedBindings)].sort() }
      : {}),
    defaultBindings: [...new Set(defaultBindings)].sort(),
    ...(Object.keys(bindingClasses).length ? { bindingClasses } : {}),
    ...(excludedBindings.length ? { excludedBindings } : {}),
    ...(modelOrder.length ? { modelOrder: [...new Set(modelOrder)] } : {}),
    providers,
    complete: completeCatalog,
    message: completeCatalog
      ? null
      : stillLoading
        ? "Provider discovery is still in progress."
        : "Some provider model catalogs could not be loaded.",
  };
}

export interface HostProviderUsage {
  providerId: string;
  displayName: string;
  status: "available" | "unavailable" | "error";
  windows: Array<{ id?: string; remainingPct?: number | null; usedPct?: number | null }>;
  balances?: Array<{ remaining?: number | null }>;
}

export async function loadHostProviderUsage(api: unknown): Promise<HostProviderUsage[] | null> {
  return await loadHostProviderUsageWithinBudget(api);
}

async function loadHostProviderUsageWithinBudget(
  api: unknown,
  budget?: CatalogBudget,
): Promise<HostProviderUsage[] | null> {
  const providerApi = providerApiFrom(api);
  if (!providerApi || typeof providerApi.listUsage !== "function") return null;
  try {
    const result = await callCatalogMethod(providerApi, "listUsage", budget);
    const payload = asRecord(result);
    if (!payload || !Array.isArray(payload.providers)) return null;
    return payload.providers.flatMap((value) => {
      const record = asRecord(value);
      if (!record || typeof record.providerId !== "string") return [];
      const status =
        record.status === "available" ||
        record.status === "unavailable" ||
        record.status === "error"
          ? record.status
          : null;
      if (!status) return [];
      return [
        {
          providerId: record.providerId,
          displayName:
            typeof record.displayName === "string" ? record.displayName : record.providerId,
          status,
          windows: Array.isArray(record.windows)
            ? record.windows.flatMap((window) => {
                const entry = asRecord(window);
                if (!entry) return [];
                return [
                  {
                    ...(typeof entry.id === "string" ? { id: entry.id } : {}),
                    remainingPct:
                      typeof entry.remainingPct === "number" ? entry.remainingPct : null,
                    usedPct: typeof entry.usedPct === "number" ? entry.usedPct : null,
                  },
                ];
              })
            : [],
          balances: Array.isArray(record.balances)
            ? record.balances.flatMap((value) => {
                const entry = asRecord(value);
                if (!entry) return [];
                return [
                  {
                    remaining: typeof entry.remaining === "number" ? entry.remaining : null,
                  },
                ];
              })
            : [],
        },
      ];
    });
  } catch {
    return null;
  }
}

function readAuthStatus(value: unknown): ProviderAuthStatus | undefined {
  if (value === "authenticated" || value === "unauthenticated" || value === "unknown") {
    return value;
  }
  return undefined;
}

function readCredentialedModelIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id.trim())) return [];
  return [...new Set(value)];
}

/** Bounded observation for automatic replacement; no model call or worker starts here. */
export async function loadRecoveryBindings(api: unknown, cwd: string): Promise<ProviderModelRef[]> {
  if (!recoveryModelAccess) throw new RecoveryAccessUnsupportedError();
  const catalog = await loadInteractiveHostProviderCatalog(api, { cwd });
  return catalog.authenticatedBindings ?? [];
}

function normalizeSnapshot(snapshot: unknown): NormalizedProviderEntry[] | null {
  const record = asRecord(snapshot);
  if (!record) return null;
  if (Array.isArray(record.entries)) {
    return record.entries.flatMap((value) => {
      const entry = asRecord(value);
      if (!entry || typeof entry.provider !== "string") return [];
      const status = typeof entry.status === "string" ? entry.status : "unavailable";
      return [
        {
          id: entry.provider,
          enabled: entry.enabled !== false,
          ready: status === "ready",
          loading: status === "loading",
          error: typeof entry.error === "string" ? entry.error : null,
          authStatus: readAuthStatus(entry.authStatus),
          credentialedModelIds: readCredentialedModelIds(entry.credentialedModelIds),
          models: Array.isArray(entry.models) ? entry.models : null,
        },
      ];
    });
  }
  if (Array.isArray(record.providers)) {
    return record.providers.flatMap((value) => {
      const entry = asRecord(value);
      if (!entry || typeof entry.id !== "string") return [];
      return [
        {
          id: entry.id,
          enabled: entry.enabled !== false,
          ready: entry.ready !== false,
          loading: false,
          authStatus: readAuthStatus(entry.authStatus),
          credentialedModelIds: readCredentialedModelIds(entry.credentialedModelIds),
          models: Array.isArray(entry.models) ? entry.models : null,
        },
      ];
    });
  }
  return null;
}

function snapshotHasReadySupportedModels(
  snapshot: unknown,
  supportedProviderIds?: readonly string[],
): boolean {
  const normalized = normalizeSnapshot(snapshot);
  if (!normalized) return false;
  const supported = supportedProviderIds ? new Set(supportedProviderIds) : null;
  return normalized.some(
    (entry) =>
      entry.ready &&
      entry.enabled &&
      (!supported || supported.has(entry.id)) &&
      Array.isArray(entry.models) &&
      entry.models.length > 0,
  );
}

function hasLoadingEntries(snapshot: unknown): boolean {
  const record = asRecord(snapshot);
  return Boolean(
    record &&
    Array.isArray(record.entries) &&
    record.entries.some((value) => asRecord(value)?.status === "loading"),
  );
}

function hasLoadingSupportedEntries(
  snapshot: unknown,
  supportedProviderIds?: readonly string[],
): boolean {
  const normalized = normalizeSnapshot(snapshot);
  if (!normalized) return false;
  const supported = supportedProviderIds ? new Set(supportedProviderIds) : null;
  return normalized.some(
    (entry) => entry.enabled && entry.loading && (!supported || supported.has(entry.id)),
  );
}

function providerApiFrom(api: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(api)?.providers);
}

async function callMethod(
  target: Record<string, unknown>,
  method: string,
  ...args: unknown[]
): Promise<unknown> {
  const candidate = target[method];
  if (typeof candidate !== "function") throw new Error(`${method} is unavailable`);
  return await Reflect.apply(candidate, target, args);
}

async function callCatalogMethod(
  target: Record<string, unknown>,
  method: string,
  budget: CatalogBudget | undefined,
  ...args: unknown[]
): Promise<unknown> {
  if (!budget) return callMethod(target, method, ...args);
  const remainingMs = budget.deadline - budget.clock.now();
  if (remainingMs <= 0) throw new CatalogBudgetExpired("Provider discovery deadline reached");
  let cancel = () => {};
  try {
    const expiration = new Promise<never>((_resolve, reject) => {
      cancel = budget.clock.schedule(remainingMs, () =>
        reject(new CatalogBudgetExpired("Provider discovery deadline reached")),
      );
    });
    const value = await Promise.race([expiration, callMethod(target, method, ...args)]);
    if (budget.clock.now() >= budget.deadline) {
      throw new CatalogBudgetExpired("Provider discovery deadline reached");
    }
    return value;
  } finally {
    cancel();
  }
}

function cwdOptions(cwd: string | undefined): { cwd?: string } {
  return cwd ? { cwd } : {};
}

function incomplete(message: string): HostProviderCatalog {
  return { bindings: [], defaultBindings: [], providers: [], complete: false, message };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}
