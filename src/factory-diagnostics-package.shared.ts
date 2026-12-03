export const FACTORY_DIAGNOSTICS_OVERLAY_NAME = "floor-overlay.json";
export const FACTORY_DIAGNOSTICS_SNAPSHOT_NAME = "snapshot.json";
export const FACTORY_DIAGNOSTICS_LOG_NAME = "factory-log.txt";
export const FACTORY_DIAGNOSTICS_FAILURE_SUMMARY_NAME = "failure-summary.json";
export const FACTORY_DIAGNOSTICS_HOST_RECEIPTS_DIR = "host-browser-receipts";
export const FACTORY_DIAGNOSTICS_SCHEMA_VERSION = 3;

const FACTORY_STATUSES = new Set([
  "forming",
  "waiting_for_provider",
  "running",
  "needs_attention",
  "completed",
  "verified",
  "verified_with_gaps",
  "stopped",
  "archived",
  "failed",
]);
const TASK_STATUSES = new Set([
  "accepted",
  "queued",
  "started",
  "waiting",
  "completed",
  "failed",
  "canceled",
  "checkpointed",
  "needs_attention",
]);
// A shaped team names its own stations, so the id shape is the guard, not a
// frozen roster.
const STATION_ID_PATTERN = /^station_[a-z0-9_]+$/;
const PROVIDER_IDS = new Set([
  "pi",
  "claude",
  "codex",
  "cursor",
  "opencode",
  "factory-goose",
  "agy",
]);
const ISSUE_CODES = new Set([
  "loading",
  "timeout",
  "catalog_unavailable",
  "model_unavailable",
  "refresh_unacknowledged",
  "authentication",
  "unknown",
]);
const ISSUE_PHASES = new Set(["catalog", "refresh", "verify", "station"]);
const STATUS_TRANSITION_KINDS = new Set([
  "managed_pi_checkpoint_uncertain",
  "dispatch_failed",
  "station_failed",
  "checkpoint_unreadable",
  "execution_workspace_missing",
  "host_verification_required",
]);
const FACTORY_LOG_MARKERS = ["factory.bind", "factory.diag"] as const;

export interface FactoryDiagnosticsEntry {
  name: string;
  body: string;
}

export interface FactoryDiagnosticsHostReceiptSummary {
  storeKey: string;
  stationId: string;
  status: string;
  findings: string[];
  scenarioStatuses: Array<{ id: string; status: string }>;
  artifactUnchanged: boolean | null;
  startHttpStatus: number | null;
  mtimeMs: number;
}

export interface FactoryDiagnosticsFailureSummary {
  diagnosticSchemaVersion?: number;
  collectedAt: string;
  factoryId: string;
  cwdName: string;
  chromeBinary: string | null;
  overlayError: string | null;
  snapshotStatus: string | null;
  latestStatusTransitionKind?: string | null;
  routingWhy: string | null;
  pendingDecisionId: string | null;
  providerRetryIssue?: {
    code: string;
    phase: string;
    providerId?: string;
  } | null;
  lastStationProviderIssue?: {
    code: string;
    phase: string;
    providerId?: string;
  } | null;
  failedStations: Array<{
    id: string;
    role?: string;
    status?: string;
  }>;
  attentionTasks: Array<{
    id: string;
    role?: string;
    status?: string;
    attentionReason?: string | null;
  }>;
  loops: {
    catchCount: number;
    catches: Array<{
      gate: string;
      outcome: string;
      summary: string;
      makerProvider?: string;
      checkerProvider?: string;
    }>;
    bouncedGates: Array<{
      id: string;
      label: string;
      bounceCount: number;
      verdict: string;
      excerpt: string;
    }>;
  };
  hostBrowser: {
    receiptCount: number;
    latestStatus: string | null;
    latestFindings: string[];
    receipts: FactoryDiagnosticsHostReceiptSummary[];
  };
  improvementHints: string[];
}

export function factoryDiagnosticsZipFileName(input: {
  cwd: string;
  factoryId: string;
  collectedAt: string;
}): string {
  const stamp = safeTimestamp(input.collectedAt).replace(/[:.]/g, "-");
  const factory =
    input.factoryId === "planning"
      ? "planning"
      : (safeFactoryId(input.factoryId) ?? "unknown").slice(0, 16);
  return `open-Factory-diagnostics-${factory}-${stamp}.zip`;
}

export function buildFactoryDiagnosticsEntries(input: {
  overlayJson: string | null;
  snapshotJson: string | null;
  factoryLogText: string;
  failureSummaryJson: string;
  hostReceiptEntries?: readonly FactoryDiagnosticsEntry[];
  missingOverlayReason?: string;
  missingSnapshotReason?: string;
}): FactoryDiagnosticsEntry[] {
  return [
    {
      name: FACTORY_DIAGNOSTICS_FAILURE_SUMMARY_NAME,
      body:
        input.failureSummaryJson.trim().length > 0
          ? `${JSON.stringify(projectFailureSummaryJson(input.failureSummaryJson), null, 2)}\n`
          : `${JSON.stringify({ error: "failure_summary_unavailable" }, null, 2)}\n`,
    },
    {
      name: FACTORY_DIAGNOSTICS_OVERLAY_NAME,
      body:
        input.overlayJson === null
          ? `${JSON.stringify({ error: safeMissingReason(input.missingOverlayReason, "overlay_unavailable") }, null, 2)}\n`
          : `${JSON.stringify(projectOverlayJson(input.overlayJson), null, 2)}\n`,
    },
    {
      name: FACTORY_DIAGNOSTICS_SNAPSHOT_NAME,
      body:
        input.snapshotJson === null
          ? `${JSON.stringify({ error: safeMissingReason(input.missingSnapshotReason, "snapshot_unavailable") }, null, 2)}\n`
          : `${JSON.stringify(projectSnapshotJson(input.snapshotJson), null, 2)}\n`,
    },
    {
      name: FACTORY_DIAGNOSTICS_LOG_NAME,
      body:
        input.factoryLogText.trim().length > 0
          ? `${sanitizeFactoryLogText(input.factoryLogText)}\n`
          : "none in this tail\n",
    },
    ...(input.hostReceiptEntries ?? []).flatMap(projectHostReceiptEntry),
  ];
}

export function buildFactoryDiagnosticsFailureSummary(input: {
  collectedAt: string;
  factoryId: string;
  cwdName: string;
  chromeBinary: string | null;
  overlay: unknown;
  snapshot: unknown;
  latestStatusTransitionKind?: unknown;
  hostReceipts: readonly FactoryDiagnosticsHostReceiptSummary[];
}): FactoryDiagnosticsFailureSummary {
  const overlay = asRecord(input.overlay);
  const snapshot = asRecord(input.snapshot);
  const watch = asRecord(snapshot?.watch);
  const runReport = asRecord(overlay?.runReport) ?? asRecord(snapshot?.runReport);
  const catches = Array.isArray(runReport?.catches) ? runReport.catches : [];
  const chains = Array.isArray(runReport?.chains) ? runReport.chains : [];
  const tasks = Array.isArray(watch?.tasks) ? watch.tasks : [];
  const attentionTasks = tasks
    .map((task) => asRecord(task))
    .filter((task): task is Record<string, unknown> => Boolean(task))
    .filter((task) => {
      const status = typeof task.status === "string" ? task.status : "";
      const attention = typeof task.attentionReason === "string" ? task.attentionReason.trim() : "";
      return (
        status === "needs_attention" ||
        status === "failed" ||
        status === "waiting" ||
        attention.length > 0
      );
    })
    .map((task) => ({
      id: safeStationId(task.id),
      ...(safeRole(task.role) ? { role: safeRole(task.role)! } : {}),
      ...(safeTaskStatus(task.status) ? { status: safeTaskStatus(task.status)! } : {}),
      ...(task.attentionReason === null ? { attentionReason: null } : {}),
      ...(task.attentionReason === "permission" ? { attentionReason: "permission" } : {}),
    }))
    .filter((task) => task.id !== "unknown_station");

  const catchRows = catches
    .map((row) => asRecord(row))
    .filter((row): row is Record<string, unknown> => Boolean(row))
    .map((row) => ({
      gate: "gate",
      outcome: safeOutcome(row.outcome) ?? "unknown",
      summary: "Details redacted",
      ...(safeProviderId(row.makerProvider)
        ? { makerProvider: safeProviderId(row.makerProvider)! }
        : {}),
      ...(safeProviderId(row.checkerProvider)
        ? { checkerProvider: safeProviderId(row.checkerProvider)! }
        : {}),
    }))
    .filter((row) => row.gate.length > 0 || row.summary.length > 0);

  const bouncedGates = chains
    .map((row) => asRecord(row))
    .filter((row): row is Record<string, unknown> => Boolean(row))
    .filter((row) => typeof row.bounceCount === "number" && row.bounceCount > 0)
    .map((row) => ({
      id: "gate",
      label: "Gate",
      bounceCount: Number(row.bounceCount),
      verdict: safeVerdict(row.verdict) ?? "unknown",
      excerpt: "Details redacted",
    }));

  const latest = input.hostReceipts[0] ?? null;
  const overlayError = safeOverlayError(overlay?.error);
  const routingWhy = null;
  const snapshotStatus = safeFactoryStatus(snapshot?.status);
  const latestStatusTransitionKind = safeStatusTransitionKind(input.latestStatusTransitionKind);
  const pendingDecision = asRecord(overlay?.pendingDecision);
  const pendingDecisionId = safeDecisionId(pendingDecision?.id);
  const providerRetryIssue = sanitizeProviderRetryIssue(overlay?.providerRetryIssue);
  const lastStationProviderIssue = sanitizeProviderRetryIssue(
    overlay?.lastStationProviderIssue ?? snapshot?.lastStationProviderIssue,
  );
  const overlayTasks = Array.isArray(overlay?.tasks) ? overlay.tasks : [];
  const failedStations = collectFailedStations({
    overlayTasks,
    watchTasks: tasks,
  });

  const improvementHints = buildImprovementHints({
    chromeBinary: input.chromeBinary,
    overlayError,
    routingWhy,
    pendingDecisionId,
    providerRetryIssue,
    lastStationProviderIssue,
    failedStations,
    attentionTasks,
    catchRows,
    bouncedGates,
    hostReceipts: input.hostReceipts.map(sanitizeHostReceiptSummary),
    latestStatusTransitionKind,
  });

  return {
    diagnosticSchemaVersion: FACTORY_DIAGNOSTICS_SCHEMA_VERSION,
    collectedAt: safeTimestamp(input.collectedAt),
    factoryId: safeFactoryId(input.factoryId) ?? "unknown",
    cwdName: "redacted",
    chromeBinary: input.chromeBinary ? "available" : null,
    overlayError,
    snapshotStatus,
    latestStatusTransitionKind,
    routingWhy,
    pendingDecisionId,
    providerRetryIssue,
    lastStationProviderIssue,
    failedStations,
    attentionTasks,
    loops: {
      catchCount:
        typeof runReport?.catchCount === "number" ? runReport.catchCount : catchRows.length,
      catches: catchRows,
      bouncedGates,
    },
    hostBrowser: {
      receiptCount: Math.min(input.hostReceipts.length, 6),
      latestStatus: latest ? safeReceiptStatus(latest.status) : null,
      latestFindings: [],
      receipts: input.hostReceipts.slice(0, 6).map(sanitizeHostReceiptSummary),
    },
    improvementHints,
  };
}

function collectFailedStations(input: {
  overlayTasks: unknown[];
  watchTasks: unknown[];
}): FactoryDiagnosticsFailureSummary["failedStations"] {
  const byId = new Map<string, { id: string; role?: string; status?: string }>();
  for (const raw of [...input.overlayTasks, ...input.watchTasks]) {
    const task = asRecord(raw);
    if (!task) continue;
    const id = safeStationId(task.id);
    const status = typeof task.status === "string" ? task.status : "";
    if (
      id === "unknown_station" ||
      (status !== "failed" && status !== "needs_attention" && status !== "waiting")
    ) {
      continue;
    }
    const existing = byId.get(id) ?? { id, status };
    const role = safeRole(task.role);
    if (role) {
      existing.role = role;
    }
    if (status) {
      existing.status = status;
    }
    byId.set(id, existing);
  }
  return [...byId.values()];
}

function buildImprovementHints(input: {
  chromeBinary: string | null;
  overlayError: string | null;
  routingWhy: string | null;
  pendingDecisionId: string | null;
  providerRetryIssue: FactoryDiagnosticsFailureSummary["providerRetryIssue"];
  lastStationProviderIssue: FactoryDiagnosticsFailureSummary["lastStationProviderIssue"];
  failedStations: FactoryDiagnosticsFailureSummary["failedStations"];
  attentionTasks: FactoryDiagnosticsFailureSummary["attentionTasks"];
  catchRows: FactoryDiagnosticsFailureSummary["loops"]["catches"];
  bouncedGates: FactoryDiagnosticsFailureSummary["loops"]["bouncedGates"];
  hostReceipts: readonly FactoryDiagnosticsHostReceiptSummary[];
  latestStatusTransitionKind: string | null;
}): string[] {
  const hints: string[] = [];
  if (input.latestStatusTransitionKind) {
    hints.push(`Latest Factory status transition: ${input.latestStatusTransitionKind}.`);
  }
  if (!input.chromeBinary) {
    hints.push(
      "Host Chrome/Chromium binary was not found. Install Google Chrome on the Factory host Mac or set CHROME_PATH, then Retry Checker.",
    );
  }
  if (input.pendingDecisionId) {
    hints.push(`Pending decision id=${input.pendingDecisionId}.`);
  }
  for (const station of input.failedStations.slice(0, 8)) {
    hints.push(
      `Failed station ${station.id}${station.role ? ` (${station.role})` : ""} status=${station.status ?? "unknown"}.`,
    );
  }
  const unavailable = input.hostReceipts.find((receipt) => receipt.status === "unavailable");
  if (unavailable) {
    hints.push(
      `Host browser receipt status=unavailable: ${unavailable.findings.join("; ") || "no findings on receipt"}.`,
    );
  }
  const failed = input.hostReceipts.find((receipt) => receipt.status === "failed");
  if (failed) {
    const scenarioFails = failed.scenarioStatuses
      .filter((scenario) => scenario.status === "failed")
      .map((scenario) => scenario.id);
    hints.push(
      [
        "Host browser receipt status=failed.",
        failed.findings.length > 0 ? `Findings: ${failed.findings.join("; ")}.` : null,
        scenarioFails.length > 0 ? `Failed scenarios: ${scenarioFails.join(", ")}.` : null,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  for (const row of input.catchRows.slice(0, 8)) {
    hints.push(
      `Review loop ${row.outcome} on ${row.gate || "gate"}: ${row.summary || "no summary"}`,
    );
  }
  for (const gate of input.bouncedGates.slice(0, 8)) {
    hints.push(
      `Gate ${gate.label || gate.id} bounced ${gate.bounceCount} time(s) (verdict=${gate.verdict}). ${gate.excerpt}`.trim(),
    );
  }
  for (const task of input.attentionTasks.slice(0, 8)) {
    hints.push(
      `Station ${task.id}${task.role ? ` (${task.role})` : ""} status=${task.status ?? "unknown"}${
        task.attentionReason ? `; attention=${task.attentionReason}` : ""
      }.`,
    );
  }
  if (input.overlayError) hints.push(`Overlay error: ${input.overlayError}`);
  if (input.providerRetryIssue) {
    hints.push(
      `Provider retry ${input.providerRetryIssue.phase} issue: ${input.providerRetryIssue.code}.`,
    );
  }
  if (input.lastStationProviderIssue) {
    hints.push(`Last station provider issue: ${input.lastStationProviderIssue.code}.`);
  }
  return uniqueStrings(hints).slice(0, 24);
}

/** A deliberate projection: diagnostics never serialize raw brief, prompts, paths, or error text. */
function projectSnapshotJson(json: string): Record<string, unknown> {
  const snapshot = parseJsonRecord(json);
  if (!snapshot) return { error: "snapshot_unavailable" };
  const assembly = asRecord(snapshot.assembly);
  const plan = asRecord(snapshot.plan);
  const stations = Array.isArray(plan?.stations) ? plan.stations : [];
  const providerIds = (values: unknown): string[] =>
    Array.isArray(values)
      ? [...new Set(values.map(safeBindingProvider).filter((value) => value !== "unknown"))].slice(
          0,
          12,
        )
      : [];
  return {
    diagnosticSchemaVersion: FACTORY_DIAGNOSTICS_SCHEMA_VERSION,
    factoryId: safeFactoryId(snapshot.factoryId) ?? "unknown",
    status: safeFactoryStatus(snapshot.status) ?? "unknown",
    sequence: safeInteger(snapshot.sequence),
    revision: safeInteger(snapshot.revision),
    ...(typeof snapshot.recoveryTier === "string" &&
    ["local_only", "shared", "remote"].includes(snapshot.recoveryTier)
      ? { recoveryTier: snapshot.recoveryTier }
      : {}),
    ...(sanitizeProviderRetryIssue(snapshot.lastStationProviderIssue)
      ? { lastStationProviderIssue: sanitizeProviderRetryIssue(snapshot.lastStationProviderIssue) }
      : {}),
    assembly: {
      governorProvider: safeBindingProvider(assembly?.governorProvider),
      defaultMakerProvider: safeBindingProvider(assembly?.defaultMakerProvider),
      documentationProvider: safeBindingProvider(assembly?.documentationProvider),
      providerPool: providerIds(assembly?.providerPool),
    },
    plan: {
      stations: stations.slice(0, 64).flatMap((raw) => {
        const station = asRecord(raw);
        const stationId = safeStationId(station?.stationId);
        if (stationId === "unknown_station") return [];
        return [
          {
            stationId,
            provider: safeBindingProvider(station?.provider),
            ...(station?.providerPin === "required" || station?.providerPin === "preferred"
              ? { providerPin: station.providerPin }
              : {}),
          },
        ];
      }),
    },
  };
}

function projectOverlayJson(json: string): Record<string, unknown> {
  const overlay = parseJsonRecord(json);
  if (!overlay) return { error: "overlay_unavailable" };
  const tasks = Array.isArray(overlay.tasks) ? overlay.tasks : [];
  const receipts = asRecord(overlay.receipts);
  const receiptKeys = [
    "approach",
    "intent",
    "experience",
    "technical",
    "runnable",
    "dependency",
    "knowledge",
    "integrity",
  ] as const;
  const pending = asRecord(overlay.pendingDecision);
  const runnable = asRecord(overlay.runnable);
  const providerRetryIssue = sanitizeProviderRetryIssue(overlay.providerRetryIssue);
  const lastStationProviderIssue = sanitizeProviderRetryIssue(overlay.lastStationProviderIssue);
  return {
    diagnosticSchemaVersion: FACTORY_DIAGNOSTICS_SCHEMA_VERSION,
    factoryId: safeFactoryId(overlay.factoryId) ?? "unknown",
    ...(safeInteger(overlay.activityRevision) !== null
      ? { activityRevision: safeInteger(overlay.activityRevision) }
      : {}),
    recordedBindings: projectBindings(overlay.recordedBindings),
    tasks: tasks.slice(0, 64).flatMap((raw) => {
      const task = asRecord(raw);
      const id = safeStationId(task?.id);
      const status = safeTaskStatus(task?.status);
      if (id === "unknown_station" || !status) return [];
      const timing = asRecord(task?.timing);
      const safeTiming = timing
        ? {
            ...(safeInteger(timing.activeMs) !== null
              ? { activeMs: safeInteger(timing.activeMs) }
              : {}),
            ...(safeInteger(timing.completedAt) !== null
              ? { completedAt: safeInteger(timing.completedAt) }
              : {}),
          }
        : {};
      return [
        {
          id,
          status,
          dependsOn: safeStationList(task?.dependsOn),
          ...(Object.keys(safeTiming).length ? { timing: safeTiming } : {}),
        },
      ];
    }),
    ran: safeStationList(overlay.ran),
    pendingDecision: safeDecisionId(pending?.id) ? { id: safeDecisionId(pending?.id) } : null,
    receipts: Object.fromEntries(receiptKeys.map((key) => [key, receipts?.[key] === true])),
    runnable: runnable
      ? safeInteger(runnable.httpStatus) !== null
        ? { httpStatus: safeInteger(runnable.httpStatus) }
        : {}
      : null,
    providerRetryIssue,
    ...(lastStationProviderIssue ? { lastStationProviderIssue } : {}),
  };
}

function projectBindings(value: unknown): Record<string, { provider: string }> {
  const record = asRecord(value);
  const result: Record<string, { provider: string }> = {};
  if (!record) return result;
  for (const [rawId, rawBinding] of Object.entries(record).slice(0, 64)) {
    const stationId = safeStationId(rawId);
    const provider = safeBindingProvider(asRecord(rawBinding)?.provider);
    if (stationId !== "unknown_station" && provider !== "unknown") result[stationId] = { provider };
  }
  return result;
}

export function sanitizeFactoryLogText(input: string): string {
  const lines = input.split(/\r?\n/).slice(0, 200);
  const records: string[] = [];
  for (const line of lines) {
    let payload: unknown = null;
    let marker: "factory.bind" | "factory.diag" | null = null;
    try {
      const outer = JSON.parse(line) as Record<string, unknown>;
      const message =
        typeof outer.message === "string"
          ? outer.message
          : typeof outer.msg === "string"
            ? outer.msg
            : "";
      marker = FACTORY_LOG_MARKERS.find((candidate) => message.includes(candidate)) ?? null;
      if (marker) payload = parseMarkerPayload(message, marker);
    } catch {
      marker = FACTORY_LOG_MARKERS.find((candidate) => line.includes(candidate)) ?? null;
      if (marker) payload = parseMarkerPayload(line, marker);
    }
    if (!marker) continue;
    const row = asRecord(payload);
    if (!row) continue;
    if (marker === "factory.bind") {
      const kind = safeEnum(
        row.kind,
        new Set(["lookup_skipped", "lookup_failed", "directory_gone", "mismatch", "missing_host"]),
      );
      const cause = safeEnum(
        row.cause,
        new Set([
          "refresh_miss",
          "listed_path_gone",
          "cwd_gone",
          "directory_mismatch",
          "missing_openkals",
          "missing_workspace_ref",
        ]),
      );
      const op = safeEnum(
        row.op,
        new Set([
          "snapshot",
          "stationControls",
          "command",
          "stationControl",
          "run",
          "builder",
          "preflight",
          "adopt",
          "start_new_run",
          "saveBuilder",
          "host_reproof",
          "validate",
        ]),
      );
      records.push(
        `factory.bind ${JSON.stringify({ kind: kind ?? "unknown", cause: cause ?? "unknown", op: op ?? "unknown", requireListedHost: row.requireListedHost === true, listed: row.listed === true })}`,
      );
    } else {
      const event = safeEnum(
        row.event,
        new Set([
          "occupancy_denied",
          "archive",
          "archive_failed",
          "build_now",
          "start_new_run",
          "status_ignored",
          "planner_switched",
          "planner_stuck",
          "station_provider_switched",
          "station_held_for_cost",
          "station_waiting_for_provider",
          "station_stalled",
          "automatic_retry",
        ]),
      );
      const op = safeEnum(
        row.op,
        new Set([
          "snapshot",
          "stationControls",
          "command",
          "stationControl",
          "run",
          "builder",
          "preflight",
          "adopt",
          "start_new_run",
          "saveBuilder",
          "host_reproof",
          "validate",
          "archive",
          "build_now",
          "intake_get",
          "automatic_provider_recovery",
          "start_pinned_fallback",
          "stall_watch",
        ]),
      );
      if (event) {
        // Only names, codes and counts leave the machine: each field must match a safe shape.
        const extra: Record<string, string | number> = {};
        for (const key of ["provider", "fromProvider", "toProvider"] as const) {
          const binding = safeBinding(row[key]);
          if (binding) extra[key] = binding;
        }
        const stationId =
          typeof row.stationId === "string" && STATION_ID_PATTERN.test(row.stationId)
            ? row.stationId
            : null;
        if (stationId) extra.stationId = stationId;
        for (const key of ["reason", "code", "status"] as const) {
          const value =
            typeof row[key] === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(row[key] as string)
              ? (row[key] as string)
              : null;
          if (value) extra[key] = value;
        }
        if (typeof row.count === "number" && Number.isSafeInteger(row.count))
          extra.count = row.count;
        records.push(`factory.diag ${JSON.stringify({ event, ...(op ? { op } : {}), ...extra })}`);
      }
    }
  }
  return [`diagnosticSchemaVersion=${FACTORY_DIAGNOSTICS_SCHEMA_VERSION}`, ...records].join("\n");
}

/** `provider/model` with no spaces, paths or query strings; at most 96 characters. */
export function safeBinding(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 96) return null;
  return /^[a-z][a-z0-9-]*(\/[A-Za-z0-9._:-]+){1,3}$/.test(value) ? value : null;
}

function parseMarkerPayload(line: string, marker: string): unknown {
  const index = line.indexOf(marker);
  if (index < 0) return null;
  const suffix = line.slice(index + marker.length).trim();
  if (!suffix.startsWith("{")) return null;
  try {
    return JSON.parse(suffix);
  } catch {
    return null;
  }
}

function projectHostReceiptEntry(entry: FactoryDiagnosticsEntry): FactoryDiagnosticsEntry[] {
  const match =
    /^host-browser-receipts\/(\d{2})-(passed|failed|unavailable|unknown)-([a-f0-9]{12})-(receipt|request)\.v1\.json$/.exec(
      entry.name,
    );
  if (!match) return [];
  const [, index, status, storeKey, kind] = match;
  const name = `host-browser-receipts/${index}-${status}-${storeKey}-${kind}.v1.json`;
  if (kind === "request") {
    return [
      {
        name,
        body: '{"diagnosticSchemaVersion":2,"redacted":true,"reason":"request_payload_omitted"}\n',
      },
    ];
  }
  const raw = parseJsonRecord(entry.body);
  if (!raw)
    return [
      {
        name,
        body: '{"diagnosticSchemaVersion":2,"status":"unknown","stationId":"unknown_station"}\n',
      },
    ];
  const scenarios = Array.isArray(raw.scenarios)
    ? raw.scenarios.slice(0, 32).flatMap((value, itemIndex) => {
        const row = asRecord(value);
        const taskStatus = safeScenarioStatus(row?.status);
        return taskStatus ? [{ id: `scenario_${itemIndex + 1}`, status: taskStatus }] : [];
      })
    : [];
  const start = asRecord(raw.start);
  return [
    {
      name,
      body: `${JSON.stringify(
        {
          diagnosticSchemaVersion: FACTORY_DIAGNOSTICS_SCHEMA_VERSION,
          status: safeReceiptStatus(raw.status) ?? "unknown",
          stationId: safeStationId(raw.stationId),
          scenarios,
          artifactUnchanged:
            typeof raw.artifactUnchanged === "boolean" ? raw.artifactUnchanged : null,
          start: { httpStatus: safeInteger(start?.httpStatus) },
        },
        null,
        2,
      )}\n`,
    },
  ];
}

function parseJsonRecord(json: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(json));
  } catch {
    return null;
  }
}

function projectFailureSummaryJson(json: string): FactoryDiagnosticsFailureSummary {
  const raw = parseJsonRecord(json);
  if (!raw) {
    return {
      diagnosticSchemaVersion: FACTORY_DIAGNOSTICS_SCHEMA_VERSION,
      collectedAt: "unknown",
      factoryId: "unknown",
      cwdName: "redacted",
      chromeBinary: null,
      overlayError: null,
      snapshotStatus: null,
      routingWhy: null,
      pendingDecisionId: null,
      providerRetryIssue: null,
      lastStationProviderIssue: null,
      failedStations: [],
      attentionTasks: [],
      loops: { catchCount: 0, catches: [], bouncedGates: [] },
      hostBrowser: { receiptCount: 0, latestStatus: null, latestFindings: [], receipts: [] },
      improvementHints: [],
    };
  }
  const issue = sanitizeProviderRetryIssue(raw.providerRetryIssue);
  const lastIssue = sanitizeProviderRetryIssue(raw.lastStationProviderIssue);
  const loops = asRecord(raw.loops);
  const overlay = {
    error: raw.overlayError,
    pendingDecision: { id: raw.pendingDecisionId },
    providerRetryIssue: issue,
    lastStationProviderIssue: lastIssue,
    tasks: Array.isArray(raw.failedStations) ? raw.failedStations : [],
    runReport: {
      catchCount: loops?.catchCount,
      catches: Array.isArray(loops?.catches) ? loops.catches : [],
      chains: Array.isArray(loops?.bouncedGates) ? loops.bouncedGates : [],
    },
  };
  const receipts = asRecord(raw.hostBrowser);
  const hostReceipts = Array.isArray(receipts?.receipts)
    ? receipts.receipts.slice(0, 6).flatMap((value) => {
        const receipt = asRecord(value);
        if (!receipt) return [];
        return [
          {
            storeKey: typeof receipt.storeKey === "string" ? receipt.storeKey : "redacted",
            stationId:
              typeof receipt.stationId === "string" ? receipt.stationId : "unknown_station",
            status: typeof receipt.status === "string" ? receipt.status : "unknown",
            findings: [],
            scenarioStatuses: Array.isArray(receipt.scenarioStatuses)
              ? receipt.scenarioStatuses.slice(0, 32).flatMap((scenario) => {
                  const row = asRecord(scenario);
                  const status = safeScenarioStatus(row?.status);
                  return status ? [{ id: "scenario", status }] : [];
                })
              : [],
            artifactUnchanged:
              typeof receipt.artifactUnchanged === "boolean" ? receipt.artifactUnchanged : null,
            startHttpStatus: safeInteger(receipt.startHttpStatus),
            mtimeMs: safeInteger(receipt.mtimeMs) ?? 0,
          },
        ];
      })
    : [];
  return buildFactoryDiagnosticsFailureSummary({
    collectedAt: safeTimestamp(raw.collectedAt),
    factoryId: safeFactoryId(raw.factoryId) ?? "unknown",
    cwdName: "redacted",
    chromeBinary: raw.chromeBinary === "available" ? "available" : null,
    overlay,
    snapshot: {
      status: raw.snapshotStatus,
      watch: { tasks: Array.isArray(raw.attentionTasks) ? raw.attentionTasks : [] },
    },
    latestStatusTransitionKind: raw.latestStatusTransitionKind,
    hostReceipts,
  });
}

function safeMissingReason(value: string | undefined, fallback: string): string {
  return (
    safeEnum(
      value,
      new Set([
        "overlay_not_found",
        "overlay_read_failed",
        "snapshot_read_failed",
        "snapshot_unavailable",
      ]),
    ) ?? fallback
  );
}

function sanitizeProviderRetryIssue(
  value: unknown,
): FactoryDiagnosticsFailureSummary["providerRetryIssue"] {
  const issue = asRecord(value);
  const code = safeEnum(issue?.code, ISSUE_CODES);
  const phase = safeEnum(issue?.phase, ISSUE_PHASES);
  if (!code || !phase) return null;
  const providerId = safeProviderId(issue?.providerId);
  return { code, phase, ...(providerId ? { providerId } : {}) };
}

function safeStationId(value: unknown): string {
  return typeof value === "string" && STATION_ID_PATTERN.test(value) ? value : "unknown_station";
}
function safeStationList(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.map(safeStationId).filter((item) => item !== "unknown_station"))].slice(
        0,
        64,
      )
    : [];
}
function safeRole(value: unknown): string | null {
  return typeof value === "string" &&
    [
      "discovery",
      "research",
      "design",
      "approach",
      "approach_review",
      "architecture",
      "architecture_review",
      "implementation",
      "integration",
      "checking",
      "documentation",
      "handoff",
    ].includes(value)
    ? value
    : null;
}
function safeTaskStatus(value: unknown): string | null {
  return safeEnum(value, TASK_STATUSES);
}
function safeFactoryStatus(value: unknown): string | null {
  return safeEnum(value, FACTORY_STATUSES);
}

function safeStatusTransitionKind(value: unknown): string | null {
  return typeof value === "string" && STATUS_TRANSITION_KINDS.has(value) ? value : null;
}
function safeOverlayError(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /provider discovery/i.test(value) || /provider_catalog_refresh_failed/i.test(value)
    ? "Provider discovery needs attention."
    : null;
}
function safeProviderId(value: unknown): string | null {
  return typeof value === "string" && PROVIDER_IDS.has(value) ? value : null;
}
function safeBindingProvider(value: unknown): string {
  return safeProviderId(typeof value === "string" ? value.split("/", 1)[0] : null) ?? "unknown";
}
function safeDecisionId(value: unknown): string | null {
  return safeEnum(
    value,
    new Set([
      "waiting_for_provider",
      "station_failed",
      "accept_plan",
      "archived_restart",
      "accept_gap",
      "review_exhausted",
      "confirm_recovery",
      "legacy_intent_review",
      "legacy_intent_damaged",
      "legacy_intent_mismatched",
    ]),
  );
}
function safeOutcome(value: unknown): string | null {
  return safeEnum(value, new Set(["pass", "bounce", "reject", "accepted", "failed", "skipped"]));
}
function safeVerdict(value: unknown): string | null {
  return safeEnum(value, new Set(["pass", "reject", "needs_attention", "unknown"]));
}
function safeFactoryId(value: unknown): string | null {
  return typeof value === "string" && /^factory_[a-f0-9]{12,32}$/.test(value) ? value : null;
}
function safeTimestamp(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)
    ? value
    : "unknown";
}
function safeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function safeEnum(value: unknown, allowed: ReadonlySet<string>): string | null {
  return typeof value === "string" && allowed.has(value) ? value : null;
}
function safeReceiptStatus(value: unknown): string | null {
  return safeEnum(value, new Set(["passed", "failed", "unavailable"]));
}
function safeScenarioStatus(value: unknown): string | null {
  return safeEnum(value, new Set(["passed", "failed"]));
}

function sanitizeHostReceiptSummary(
  receipt: FactoryDiagnosticsHostReceiptSummary,
): FactoryDiagnosticsHostReceiptSummary {
  return {
    storeKey: /^[a-f0-9]{64}$/.test(receipt.storeKey) ? receipt.storeKey : "redacted",
    stationId: safeStationId(receipt.stationId),
    status: safeReceiptStatus(receipt.status) ?? "unknown",
    findings: [],
    scenarioStatuses: receipt.scenarioStatuses.slice(0, 32).flatMap((scenario, index) => {
      const status = safeScenarioStatus(scenario.status);
      return status ? [{ id: `scenario_${index + 1}`, status }] : [];
    }),
    artifactUnchanged:
      typeof receipt.artifactUnchanged === "boolean" ? receipt.artifactUnchanged : null,
    startHttpStatus: safeInteger(receipt.startHttpStatus),
    mtimeMs: safeInteger(receipt.mtimeMs) ?? 0,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Minimal store-only ZIP (no compression) so the plugin needs no zip dependency. */
export function zipStoreEntries(entries: readonly FactoryDiagnosticsEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.body, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, end]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
