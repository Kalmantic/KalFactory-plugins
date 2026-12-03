import { existsSync, readFileSync } from "node:fs";
import { readMedicRecordText } from "./medic/record.server";
import { readdir, readFile, stat, mkdir, open, writeFile } from "node:fs/promises";
import { arch, homedir, platform } from "node:os";
import path from "node:path";
import { factoryCwdName } from "./factory-diag.shared";
import {
  buildFactoryDiagnosticsEntries,
  buildFactoryDiagnosticsFailureSummary,
  FACTORY_DIAGNOSTICS_HOST_RECEIPTS_DIR,
  factoryDiagnosticsZipFileName,
  sanitizeFactoryLogText,
  zipStoreEntries,
  type FactoryDiagnosticsEntry,
  type FactoryDiagnosticsHostReceiptSummary,
} from "./factory-diagnostics-package.shared";
import { chromeBinary } from "./execution/capture-page-screenshot.server";
import { loadFloorOverlay } from "./projections/floor-overlay-io.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import {
  buildDiagnosticsReport,
  daemonVersionFromLog,
  FACTORY_DIAGNOSTICS_ENVIRONMENT_NAME,
  FACTORY_DIAGNOSTICS_PLANNING_NAME,
  FACTORY_DIAGNOSTICS_PROVIDERS_NAME,
  FACTORY_DIAGNOSTICS_REPORT_NAME,
  projectPlanningDiagnostics,
  summarizeProviderFailures,
  type DiagnosticsEnvironment,
} from "./factory-diagnostics-report.shared";
import { fileFactoryIntakePersistence } from "./intake/persistence.server";
import { pluginSrcRoot } from "./plugin-root.server";

const FACTORY_LOG_MARKERS = ["factory.bind", "factory.diag"] as const;
const DAEMON_LOG_TAIL_BYTES = 512_000;
const MAX_HOST_RECEIPTS = 6;
const MAX_RECEIPT_BYTES = 512 * 1024;
const EVENTS_TAIL_BYTES = 256 * 1024;

export async function collectFactoryDiagnosticsPackage(input: {
  cwd: string;
  /** Without one, the package describes planning: the brief before any Factory exists. */
  factoryId?: string | null;
  openkalsHome?: string;
}): Promise<{
  ok: true;
  zipPath: string;
  downloadPath: string | null;
  fileName: string;
  zipBase64: string;
  entries: string[];
  cwdName: string;
}> {
  const collectedAt = new Date().toISOString();
  const cwdName = factoryCwdName(input.cwd);
  const home =
    input.openkalsHome?.trim() ||
    process.env.OPENKALS_HOME?.trim() ||
    path.join(homedir(), ".openkals");
  const daemonLines = await readDaemonLogTailLines(path.join(home, "daemon.log"));
  const providers = summarizeProviderFailures(daemonLines, existsSync);
  const environment = diagnosticsEnvironment(daemonLines);
  if (!input.factoryId) {
    return await writePackage({
      cwd: input.cwd,
      cwdName,
      collectedAt,
      zipLabel: "planning",
      entries: await planningEntries({
        cwd: input.cwd,
        cwdName,
        collectedAt,
        daemonLines,
        providers,
        environment,
      }),
    });
  }
  const factoryId = input.factoryId;
  let overlayJson: string | null = null;
  let overlayValue: unknown = null;
  let missingOverlayReason: string | undefined;
  try {
    const overlay = await loadFloorOverlay(input.cwd, factoryId);
    overlayValue = overlay;
    overlayJson = overlay ? `${JSON.stringify(overlay, null, 2)}\n` : null;
    if (!overlayJson) {
      missingOverlayReason = "overlay_not_found";
    }
  } catch {
    missingOverlayReason = "overlay_read_failed";
  }

  let snapshotJson: string | null = null;
  let snapshotValue: unknown = null;
  let latestStatusTransitionKind: string | null = null;
  let missingSnapshotReason: string | undefined;
  try {
    const gitCommonDir = await resolveGitCommonDir(input.cwd);
    const root = factoryRoot(gitCommonDir, factoryId);
    snapshotJson = await readFile(path.join(root, "snapshot.json"), "utf8");
    snapshotValue = JSON.parse(snapshotJson) as unknown;
    latestStatusTransitionKind = await readLatestStatusTransitionKind(
      path.join(root, "events.ndjson"),
      snapshotValue,
    );
  } catch {
    missingSnapshotReason = "snapshot_read_failed";
  }

  const factoryLogText = await readFactoryLogTail({
    daemonLogPath: path.join(home, "daemon.log"),
    cwdName,
    factoryId,
  });
  const host = await collectHostBrowserDiagnostics({
    openkalsHome: home,
    factoryId,
  });
  const failureSummary = buildFactoryDiagnosticsFailureSummary({
    collectedAt,
    factoryId,
    cwdName,
    chromeBinary: chromeBinary(),
    overlay: overlayValue,
    snapshot: snapshotValue,
    latestStatusTransitionKind,
    hostReceipts: host.summaries,
  });

  const factoryEntries = buildFactoryDiagnosticsEntries({
    overlayJson,
    snapshotJson,
    factoryLogText,
    failureSummaryJson: `${JSON.stringify(failureSummary, null, 2)}\n`,
    hostReceiptEntries: host.entries,
    missingOverlayReason,
    missingSnapshotReason,
  });
  const report = buildDiagnosticsReport({
    kind: "factory",
    collectedAt,
    cwdName,
    environment,
    status: failureSummary.snapshotStatus,
    failedStations: failureSummary.failedStations,
    attention: [
      ...(failureSummary.pendingDecisionId
        ? [`Waiting on a decision: \`${failureSummary.pendingDecisionId}\`.`]
        : []),
      ...(failureSummary.providerRetryIssue
        ? [
            `Provider issue \`${failureSummary.providerRetryIssue.code}\` while ${failureSummary.providerRetryIssue.phase}${failureSummary.providerRetryIssue.providerId ? ` on ${failureSummary.providerRetryIssue.providerId}` : ""}.`,
          ]
        : []),
    ],
    providers,
    events: logEvents(factoryLogText),
    hints: failureSummary.improvementHints,
  });
  const medicRecord = await readMedicRecordText(input.cwd, factoryId);
  return await writePackage({
    cwd: input.cwd,
    cwdName,
    collectedAt,
    zipLabel: factoryId,
    entries: [
      { name: FACTORY_DIAGNOSTICS_REPORT_NAME, body: report },
      ...factoryEntries,
      // How Factory Medic healed this run: what broke, what it tried, how long recovery took.
      ...(medicRecord ? [{ name: "medic.json", body: medicRecord }] : []),
      {
        name: FACTORY_DIAGNOSTICS_PROVIDERS_NAME,
        body: `${JSON.stringify({ recentFailures: providers }, null, 2)}\n`,
      },
      {
        name: FACTORY_DIAGNOSTICS_ENVIRONMENT_NAME,
        body: `${JSON.stringify(environment, null, 2)}\n`,
      },
    ],
  });
}

async function writePackage(input: {
  cwd: string;
  cwdName: string;
  collectedAt: string;
  zipLabel: string;
  entries: FactoryDiagnosticsEntry[];
}) {
  const { entries, collectedAt, cwdName } = input;
  const zipName = factoryDiagnosticsZipFileName({
    cwd: input.cwd,
    factoryId: input.zipLabel,
    collectedAt,
  });
  const outDir = path.join(input.cwd, ".openfactory", "diagnostics");
  await mkdir(outDir, { recursive: true });
  const zipBytes = zipStoreEntries(entries);
  const zipPath = path.join(outDir, zipName);
  await writeFile(zipPath, zipBytes);
  const downloadsDir = path.join(homedir(), "Downloads");
  let downloadPath: string | null = null;
  try {
    await mkdir(downloadsDir, { recursive: true });
    downloadPath = path.join(downloadsDir, zipName);
    await writeFile(downloadPath, zipBytes);
  } catch {
    downloadPath = null;
  }
  return {
    ok: true as const,
    zipPath,
    downloadPath,
    fileName: zipName,
    zipBase64: zipBytes.toString("base64"),
    entries: entries.map((entry) => entry.name),
    cwdName,
  };
}

/** The sanitized `factory.diag` lines, without the schema header. */
function logEvents(sanitized: string): string[] {
  return sanitized
    .split("\n")
    .filter((line) => line.startsWith("factory.diag ") || line.startsWith("factory.bind "));
}

async function readDaemonLogTailLines(daemonLogPath: string): Promise<string[]> {
  try {
    const bytes = await readFile(daemonLogPath);
    const tail =
      bytes.length > DAEMON_LOG_TAIL_BYTES
        ? bytes.subarray(bytes.length - DAEMON_LOG_TAIL_BYTES)
        : bytes;
    return tail.toString("utf8").split("\n");
  } catch {
    return [];
  }
}

function diagnosticsEnvironment(daemonLines: readonly string[]): DiagnosticsEnvironment {
  let pluginVersion: string | null = null;
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(pluginSrcRoot(), "..", "package.json"), "utf8"),
    ) as {
      version?: unknown;
    };
    pluginVersion = typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    pluginVersion = null;
  }
  return {
    pluginVersion,
    daemonVersion: daemonVersionFromLog(daemonLines),
    platform: platform(),
    arch: arch(),
    node: process.versions.node,
  };
}

async function planningEntries(input: {
  cwd: string;
  cwdName: string;
  collectedAt: string;
  daemonLines: readonly string[];
  providers: ReturnType<typeof summarizeProviderFailures>;
  environment: DiagnosticsEnvironment;
}): Promise<FactoryDiagnosticsEntry[]> {
  let state: unknown = null;
  try {
    state = await fileFactoryIntakePersistence.loadCurrent(input.cwd);
  } catch {
    state = null;
  }
  const planning = projectPlanningDiagnostics(state);
  const lines = input.daemonLines.filter(
    (line) => line.includes("factory.diag") && line.includes(input.cwdName),
  );
  const events = lines.length ? logEvents(sanitizeFactoryLogText(lines.join("\n"))) : [];
  const report = buildDiagnosticsReport({
    kind: "planning",
    collectedAt: input.collectedAt,
    cwdName: input.cwdName,
    environment: input.environment,
    status: planning.status ?? (state ? null : "no_brief"),
    failedStations: [],
    attention: planning.buildNow?.code
      ? [`Build now stopped with \`${planning.buildNow.code}\`.`]
      : [],
    planning,
    providers: input.providers,
    events,
    hints: [],
  });
  return [
    { name: FACTORY_DIAGNOSTICS_REPORT_NAME, body: report },
    { name: FACTORY_DIAGNOSTICS_PLANNING_NAME, body: `${JSON.stringify(planning, null, 2)}\n` },
    {
      name: FACTORY_DIAGNOSTICS_PROVIDERS_NAME,
      body: `${JSON.stringify({ recentFailures: input.providers }, null, 2)}\n`,
    },
    {
      name: FACTORY_DIAGNOSTICS_ENVIRONMENT_NAME,
      body: `${JSON.stringify(input.environment, null, 2)}\n`,
    },
    {
      name: "factory-log.txt",
      body: events.length ? `${events.join("\n")}\n` : "none in this tail\n",
    },
  ];
}

export async function readLatestStatusTransitionKind(
  eventsPath: string,
  snapshotValue: unknown,
): Promise<string | null> {
  const snapshot =
    snapshotValue && typeof snapshotValue === "object" && !Array.isArray(snapshotValue)
      ? (snapshotValue as Record<string, unknown>)
      : null;
  if (!snapshot || typeof snapshot.status !== "string") return null;
  const snapshotSequence =
    typeof snapshot.sequence === "number" && Number.isSafeInteger(snapshot.sequence)
      ? snapshot.sequence
      : null;
  try {
    const info = await stat(eventsPath);
    const length = Math.min(info.size, EVENTS_TAIL_BYTES);
    const bytes = Buffer.alloc(length);
    const file = await open(eventsPath, "r");
    try {
      await file.read(bytes, 0, length, info.size - length);
    } finally {
      await file.close();
    }
    const lines = bytes.toString("utf8").trim().split("\n").slice(-256).reverse();
    for (const line of lines) {
      let event: unknown;
      try {
        event = JSON.parse(line) as unknown;
      } catch {
        // A bounded tail may begin in the middle of a journal row. Skip only
        // that row so a later complete status event can still be recovered.
        continue;
      }
      if (!event || typeof event !== "object" || Array.isArray(event)) continue;
      const row = event as Record<string, unknown>;
      const payload =
        row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : null;
      if (typeof row.kind !== "string" || typeof payload?.status !== "string") continue;
      if (payload.status !== snapshot.status) return null;
      if (snapshotSequence !== null) {
        if (
          typeof row.sequence !== "number" ||
          !Number.isSafeInteger(row.sequence) ||
          row.sequence !== snapshotSequence
        ) {
          return null;
        }
      }
      return row.kind;
    }
  } catch {
    // Diagnostics are best effort; malformed journals never expose raw bytes.
  }
  return null;
}

export async function readFactoryLogTail(input: {
  daemonLogPath: string;
  cwdName: string;
  factoryId: string;
}): Promise<string> {
  let raw = "";
  try {
    const handle = await readFile(input.daemonLogPath);
    raw =
      handle.length > DAEMON_LOG_TAIL_BYTES
        ? handle.subarray(handle.length - DAEMON_LOG_TAIL_BYTES).toString("utf8")
        : handle.toString("utf8");
  } catch {
    return "daemon.log unavailable\n";
  }
  const lines = raw.split("\n").filter((line) => {
    if (!FACTORY_LOG_MARKERS.some((marker) => line.includes(marker))) {
      return false;
    }
    return line.includes(input.cwdName) || line.includes(input.factoryId);
  });
  if (lines.length === 0) return "none in this tail\n";
  return `${sanitizeFactoryLogText(lines.join("\n"))}\n`;
}

export async function collectHostBrowserDiagnostics(input: {
  openkalsHome: string;
  factoryId: string;
  limit?: number;
}): Promise<{
  summaries: FactoryDiagnosticsHostReceiptSummary[];
  entries: FactoryDiagnosticsEntry[];
}> {
  const root = path.join(input.openkalsHome, "factory-host-evidence", "v1");
  let storeKeys: string[] = [];
  try {
    storeKeys = (await readdir(root)).filter((name) => /^[a-f0-9]{64}$/.test(name));
  } catch {
    return { summaries: [], entries: [] };
  }

  const matched: Array<{
    summary: FactoryDiagnosticsHostReceiptSummary;
    receiptBody: string;
    requestBody: string | null;
  }> = [];

  for (const storeKey of storeKeys) {
    const receiptPath = path.join(root, storeKey, "receipt.v1.json");
    try {
      const [bytes, fileStat] = await Promise.all([readFile(receiptPath), stat(receiptPath)]);
      if (bytes.length > MAX_RECEIPT_BYTES) continue;
      const receiptBody = bytes.toString("utf8");
      const parsed = JSON.parse(receiptBody) as Record<string, unknown>;
      if (parsed.factoryId !== input.factoryId) continue;
      const findings: string[] = [];
      const scenarios = Array.isArray(parsed.scenarios) ? parsed.scenarios : [];
      const start =
        parsed.start && typeof parsed.start === "object"
          ? (parsed.start as Record<string, unknown>)
          : null;
      // Request bodies can contain the original goal and station prompts. Keep
      // the stable entry for archive compatibility, but export only a redaction stub.
      const requestBody =
        '{"diagnosticSchemaVersion":2,"redacted":true,"reason":"request_payload_omitted"}\n';
      const safeStatus = receiptStatus(parsed.status);
      const safeStation = receiptStation(parsed.stationId);
      const safeScenarios = scenarios
        .slice(0, 32)
        .map((scenario) =>
          scenario && typeof scenario === "object" ? (scenario as Record<string, unknown>) : null,
        )
        .filter((scenario): scenario is Record<string, unknown> => Boolean(scenario))
        .flatMap((scenario, index) => {
          const status = receiptTaskStatus(scenario.status);
          return status ? [{ id: `scenario_${index + 1}`, status }] : [];
        });
      const safeReceiptBody = `${JSON.stringify(
        {
          diagnosticSchemaVersion: 2,
          status: safeStatus,
          stationId: safeStation,
          scenarios: safeScenarios,
          artifactUnchanged:
            typeof parsed.artifactUnchanged === "boolean" ? parsed.artifactUnchanged : null,
          start: {
            httpStatus:
              typeof start?.httpStatus === "number" && Number.isInteger(start.httpStatus)
                ? start.httpStatus
                : null,
          },
        },
        null,
        2,
      )}\n`;
      matched.push({
        receiptBody: safeReceiptBody,
        requestBody,
        summary: {
          storeKey,
          stationId: safeStation,
          status: safeStatus,
          findings,
          scenarioStatuses: scenarios
            .map((scenario) =>
              scenario && typeof scenario === "object"
                ? (scenario as Record<string, unknown>)
                : null,
            )
            .filter((scenario): scenario is Record<string, unknown> => Boolean(scenario))
            .map((scenario, index) => ({
              id: `scenario_${index + 1}`,
              status: receiptTaskStatus(scenario.status) ?? "unknown",
            }))
            .slice(0, 32),
          artifactUnchanged:
            typeof parsed.artifactUnchanged === "boolean" ? parsed.artifactUnchanged : null,
          startHttpStatus: typeof start?.httpStatus === "number" ? start.httpStatus : null,
          mtimeMs: fileStat.mtimeMs,
        },
      });
    } catch {
      // Skip unreadable or unrelated evidence folders.
    }
  }

  matched.sort((left, right) => right.summary.mtimeMs - left.summary.mtimeMs);
  const limited = matched.slice(0, input.limit ?? MAX_HOST_RECEIPTS);
  const entries: FactoryDiagnosticsEntry[] = [];
  for (const [index, item] of limited.entries()) {
    const prefix = `${FACTORY_DIAGNOSTICS_HOST_RECEIPTS_DIR}/${String(index + 1).padStart(2, "0")}-${receiptStatus(item.summary.status)}-${item.summary.storeKey.slice(0, 12)}`;
    entries.push({
      name: `${prefix}-receipt.v1.json`,
      body: item.receiptBody.endsWith("\n") ? item.receiptBody : `${item.receiptBody}\n`,
    });
    if (item.requestBody) {
      entries.push({
        name: `${prefix}-request.v1.json`,
        body: item.requestBody.endsWith("\n") ? item.requestBody : `${item.requestBody}\n`,
      });
    }
  }
  return {
    summaries: limited.map((item) => item.summary),
    entries,
  };
}

function receiptStatus(value: unknown): string {
  return typeof value === "string" &&
    ["passed", "failed", "unavailable", "needs_attention", "complete", "blocked"].includes(value)
    ? value
    : "unknown";
}

function receiptStation(value: unknown): string {
  const known = new Set([
    "station_discovery",
    "station_research",
    "station_design",
    "station_approach",
    "station_approach_review",
    "station_architecture",
    "station_architecture_review",
    "station_implementation",
    "station_integration",
    "station_checking",
    "station_documentation",
    "station_handoff",
  ]);
  return typeof value === "string" && known.has(value) ? value : "unknown_station";
}

function receiptTaskStatus(value: unknown): string | null {
  return value === "passed" || value === "failed" ? value : null;
}
