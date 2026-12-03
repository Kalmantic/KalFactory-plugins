#!/usr/bin/env -S npx tsx
/**
 * Real-provider end-to-end coverage through the public plugin boundary. Unlike
 * the lower-level provider harness, this installs the real directory plugin and
 * drives intake, review, approval, and execution only through public RPCs.
 *
 * This standalone proof keeps one daemon, client, permission monitor, and
 * Factory owner alive until durable workflow and actor settlement are observed.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type {
  openKalsAgent,
  openKalsProviderSnapshotResult,
} from "../../Software-Factory-Core/packages/client/src/index";
import type {
  FetchAgentResult,
  FetchAgentsEntry,
} from "../../Software-Factory-Core/packages/client/src/daemon-client";
import { resolveOpenkalsHostCheckout } from "../src/openkals-checkout-path";
import { applyRolePromptsToTemplate } from "../src/templates/role-prompts.shared";
import { templateDigest } from "../src/templates/store.server";
import { NativeCheckpointSchema } from "../src/engine/native-checkpoint.shared";
import { requireNoDisposableRootProcesses } from "../src/execution/public-plugin-process-inventory.fixture";
import {
  HostBrowserReceiptSchema,
  HostBrowserRequestSchema,
  hostBrowserRequestDigest,
  type HostBrowserReceiptV1,
} from "../src/execution/host-browser-verification.shared";
import {
  admissionFailureDisposition,
  canonicalPathsOverlap,
  decideOwnership,
  handleLiveObservationWindow,
  isExactOwnerStopCommand,
  onceAsync,
  OWNER_STOP_EXIT_CODE,
  permissionAdmissionOpen,
  reconcileManagedAttempts,
  shouldSubmitAcceptPlan,
  strictPermissionShellCommand,
} from "../src/harness/pi-goose-public-proof-lifecycle.shared";

const PI_BINDING = process.env.OPENKALS_LIVE_PI_BINDING ?? "pi/minimax/MiniMax-M3";
const GOOSE_BINDING =
  process.env.OPENKALS_LIVE_GOOSE_BINDING ?? "factory-goose/zai_coding_plan/glm-5.3";
const ALLOWED_PROVIDER_FAMILIES = new Set(["pi", "factory-goose"]);
const DISABLED_PROVIDER_FAMILIES = ["claude", "codex", "copilot", "opencode", "omp", "agy"];
const FACTORY_ID_LABEL = "openkals.factory.id";
const FACTORY_STATION_LABEL = "openkals.factory.station";
const FACTORY_GENERATION_LABEL = "openkals.factory.generation";
const TOKEN = "FACTORY_PUBLIC_RPC_PI_GOOSE_7B91";
const CONFIRMED_TOKEN = `${TOKEN}_CONFIRMED`;
const CHECKER_COMMAND = "cat package.json server.mjs index.html test.mjs";
const DOCUMENTATION_PATHS = [
  "README.md",
  "docs/design.md",
  "docs/test-cases.md",
  "docs/overview.md",
  "docs/tech.md",
  "docs/plan.md",
  "docs/verification.md",
  "docs/handoff.md",
] as const;
const MAKER_VERIFICATION_BOUNDARY = `Write substantive documentation at these exact paths: ${DOCUMENTATION_PATHS.join(", ")}. The design must explain the audience, primary journey, states, and chosen visual direction; preserve the normal rationale and citation requirements. Source-contract tests must read these exact paths relative to the project root. Run deterministic source checks and the single loopback package test. Every test-owned server must be terminated and awaited in try/finally on success or failure. Do not independently launch Chrome, CDP, Playwright, screenshots, a persistent preview, or ad-hoc background shell servers. The later Host and independent Goose phases own the required wide/compact browser, primary-interaction, and empty/error-state evidence. Complete implementation, passing tests, and documentation before returning the existing Factory Writer receipt required by the station prompt; do not invent another receipt or continue exploration after that final receipt.`;
const execFileAsync = promisify(execFile);

type RpcRecord = Record<string, any>;
type HostPermission = openKalsAgent["pendingPermissions"][number];

function bindingParts(binding: string): { provider: string; model: string } {
  const separator = binding.indexOf("/");
  if (separator < 1 || separator === binding.length - 1) {
    throw new Error(`invalid provider binding ${binding}`);
  }
  return { provider: binding.slice(0, separator), model: binding.slice(separator + 1) };
}

function agentMatchesBinding(agent: openKalsAgent, binding: string): boolean {
  const expected = bindingParts(binding);
  return (
    agent.provider === expected.provider &&
    agent.model === expected.model &&
    agent.runtimeInfo?.provider === expected.provider &&
    agent.runtimeInfo.model === expected.model
  );
}

async function fingerprint(file: string): Promise<string | null> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    return createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
  } catch {
    return null;
  }
}

function permissionCommand(request: HostPermission, canonicalCwd: string): string | null {
  return strictPermissionShellCommand(request, canonicalCwd);
}

function factoryGeneration(agent: openKalsAgent): number {
  const raw = agent.labels?.[FACTORY_GENERATION_LABEL];
  if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) {
    throw new Error("Goose Checker did not expose a valid Factory generation.");
  }
  return Number(raw);
}

function safeFailureIdentity(error: unknown): { name: string; code?: string } {
  const name = error instanceof Error ? error.name : "UnknownError";
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[a-zA-Z0-9_.-]{1,80}$/.test(error.code)
  ) {
    return { name, code: error.code };
  }
  return { name };
}

function allowOnceAction(request: HostPermission): string | null {
  if (!Array.isArray(request.metadata?.options)) return null;
  const options = request.metadata.options.filter(
    (option) =>
      option?.kind === "allow_once" &&
      typeof option.optionId === "string" &&
      request.actions?.some(
        (action) => action?.id === option.optionId && action?.behavior === "allow",
      ),
  );
  return options.length === 1 ? options[0].optionId : null;
}

async function validateReceiptRead(input: {
  command: string;
  providerState: string;
  factoryId: string;
  stationId: string;
  captureDigest: string;
}): Promise<{ receiptPath: string; receipt: HostBrowserReceiptV1; screenshots: Set<string> }> {
  if (!input.command.startsWith("cat /") || input.command.includes("\n")) {
    throw new Error("Host receipt read was not one exact absolute cat command.");
  }
  const requested = input.command.slice(4);
  if (`cat ${requested}` !== input.command)
    throw new Error("Host receipt command was not literal.");
  const evidenceRoot = await realpath(
    path.join(input.providerState, "factory-host-evidence", "v1"),
  );
  const receiptPath = await realpath(requested);
  if (requested !== receiptPath) {
    throw new Error("Host receipt command did not name the canonical evidence file directly.");
  }
  const relative = path.relative(evidenceRoot, receiptPath);
  const parts = relative.split(path.sep);
  if (
    path.isAbsolute(relative) ||
    parts.length !== 2 ||
    !/^[a-f0-9]{64}$/.test(parts[0] ?? "") ||
    parts[1] !== "receipt.v1.json"
  ) {
    throw new Error("Host receipt path escaped the exact evidence store shape.");
  }
  if (!(await stat(receiptPath)).isFile()) throw new Error("Host receipt was not a regular file.");
  const requestExpected = path.join(path.dirname(receiptPath), "request.v1.json");
  const requestPath = await realpath(requestExpected);
  if (requestPath !== requestExpected || !(await stat(requestPath)).isFile()) {
    throw new Error("Host browser request was not the direct regular evidence sibling.");
  }
  const receipt = HostBrowserReceiptSchema.parse(JSON.parse(await readFile(receiptPath, "utf8")));
  const request = HostBrowserRequestSchema.parse(JSON.parse(await readFile(requestPath, "utf8")));
  if (
    receipt.factoryId !== input.factoryId ||
    receipt.stationId !== input.stationId ||
    receipt.captureDigest !== input.captureDigest ||
    hostBrowserRequestDigest(request) !== receipt.requestDigest
  ) {
    throw new Error("Host receipt did not match the Checker evidence identity.");
  }
  const directory = path.dirname(receiptPath);
  const screenshots = new Set<string>();
  for (const scenario of receipt.scenarios) {
    const screenshot = scenario.screenshot;
    if (!screenshot) continue;
    const screenshotPath = await realpath(screenshot.path);
    if (
      screenshot.path !== screenshotPath ||
      path.dirname(screenshotPath) !== directory ||
      path.extname(screenshotPath) !== ".png"
    ) {
      throw new Error("Host screenshot escaped its immutable evidence directory.");
    }
    if (!(await stat(screenshotPath)).isFile()) {
      throw new Error("Host screenshot was not a regular file.");
    }
    const bytes = await readFile(screenshotPath);
    if (
      bytes.length !== screenshot.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== screenshot.sha256
    ) {
      throw new Error("Host screenshot bytes did not match the receipt.");
    }
    screenshots.add(screenshotPath);
  }
  return { receiptPath, receipt, screenshots };
}

async function validateCheckerWorktree(input: {
  repoRoot: string;
  checkerCwd: string;
  expectedCwd: string | null;
}): Promise<{ cwd: string; tree: string }> {
  const repoRoot = await realpath(input.repoRoot);
  const checkerCwd = await realpath(input.checkerCwd);
  if (checkerCwd !== input.checkerCwd || (input.expectedCwd && checkerCwd !== input.expectedCwd)) {
    throw new Error("Checker cwd was not the canonical phase-owned worktree.");
  }
  const commonGit = await realpath(path.join(repoRoot, ".git"));
  const expectedParent = await realpath(path.join(commonGit, "openkals-worktrees"));
  if (
    path.dirname(checkerCwd) !== expectedParent ||
    !/^factory-check-[a-f0-9]{8}$/.test(path.basename(checkerCwd))
  ) {
    throw new Error("Checker cwd escaped the exact Factory checker-worktree root.");
  }
  const [topLevelResult, commonResult, treeResult] = await Promise.all([
    execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd: checkerCwd }),
    execFileAsync("git", ["rev-parse", "--git-common-dir"], { cwd: checkerCwd }),
    execFileAsync("git", ["rev-parse", "HEAD^{tree}"], { cwd: checkerCwd }),
  ]);
  if (
    (await realpath(topLevelResult.stdout.trim())) !== checkerCwd ||
    (await realpath(path.resolve(checkerCwd, commonResult.stdout.trim()))) !== commonGit
  ) {
    throw new Error("Checker cwd did not belong to the reviewed repository.");
  }
  const tree = treeResult.stdout.trim();
  if (!/^[a-f0-9]{40,64}$/.test(tree)) throw new Error("Checker HEAD tree was not canonical.");
  return { cwd: checkerCwd, tree };
}

function customWorkflow(builtin: RpcRecord) {
  if (
    builtin.executionProfile !== "app-maker-checker.v1" ||
    builtin.target !== "new_workspace" ||
    builtin.stations?.length !== 2 ||
    builtin.dependencies?.length !== 1
  ) {
    throw new Error("builtin Simple app workflow no longer matches the reviewed two-station shape");
  }
  const stations = builtin.stations.map((station: RpcRecord) => {
    if (station.id === "maker") {
      return {
        ...station,
        instructions: `Build a dependency-free, deliberately designed Probe app in this new workspace. It must run with node server.mjs, honor the PORT environment variable, return a successful JSON response from /health, and serve index.html at /. GET / must have semantic header and main regions, intentional responsive CSS for wide and compact layouts, and a large original inline SVG graphic that supports the Probe theme. The page must visibly show ${TOKEN}, include a primary button with id confirm-action and data-factory-primary, change an element with id status to exactly ${CONFIRMED_TOKEN} when clicked, and expose a semantic empty or error state for compact verification. Add package.json with start and test scripts plus test.mjs that starts the app on loopback and proves the real /health contract plus required source contracts. ${MAKER_VERIFICATION_BOUNDARY} Do not publish, deploy, push, use external dependencies, or make remote network calls; loopback app and health checks are required.`,
        modelChoice: { mode: "require", binding: PI_BINDING },
      };
    }
    if (station.id === "checker") {
      return {
        ...station,
        instructions: `Verdict only. In the first Checker phase, run exactly this one source-read command: ${CHECKER_COMMAND}. Request host-owned wide and compact browser scenarios that exercise the primary button and semantic empty/error state. In the fresh final Checker phase, inspect the immutable Receipt path from the host note with exactly one command of the form cat <absolute Receipt path>; you may repeat ${CHECKER_COMMAND} once in that fresh phase and use an image-specific read tool only for the supplied screenshot paths. Never combine commands. Do not execute maker-generated code, run the server, use any other tool, modify files, publish, deploy, push, or access the network. Accept only if host-owned tests, runtime, baseline, and browser receipts pass and the reviewed sources provide node server.mjs, PORT handling, /health, a semantic header/main product look with responsive CSS and an original graphic, visible ${TOKEN}, button #confirm-action, and the exact click outcome ${CONFIRMED_TOKEN}. Do not substitute source inspection for host receipts.`,
        modelChoice: { mode: "require", binding: GOOSE_BINDING },
      };
    }
    throw new Error(`unexpected Simple app station ${String(station.id)}`);
  });
  return {
    ...builtin,
    id: "live-pi-goose-public.v1",
    revision: 0,
    name: "Live Pi maker and Goose checker",
    description: "Disposable public-plugin smoke workflow.",
    origin: { kind: "user", basedOn: builtin.id },
    defaultModelChoice: { mode: "require", binding: PI_BINDING },
    stations,
    limits: { ...builtin.limits, maxConcurrentStations: 1, stationTimeoutMinutes: 8 },
  };
}

async function invoke(client: any, method: string, input: unknown): Promise<RpcRecord> {
  const result = await client.invokePluginRpc("software-factory", method, input);
  if (!result || typeof result !== "object") throw new Error(`${method} returned no object`);
  return result as RpcRecord;
}

function requireLiveBinding(snapshot: openKalsProviderSnapshotResult, binding: string): void {
  const { provider, model } = bindingParts(binding);
  const entry = snapshot.entries.find((candidate) => candidate.provider === provider);
  if (entry?.status !== "ready" || entry.enabled === false) {
    throw new Error(`provider ${provider} is not ready`);
  }
  if (!entry.models?.some((candidate) => candidate.id === model)) {
    throw new Error(`model ${binding} is not present in the ready provider catalog`);
  }
}

function requireLiveLowEffort(snapshot: openKalsProviderSnapshotResult, binding: string): void {
  const { provider, model } = bindingParts(binding);
  const configuredModel = snapshot.entries
    .find((candidate) => candidate.provider === provider)
    ?.models?.find((candidate) => candidate.id === model);
  if (!configuredModel?.thinkingOptions?.some((option) => option.id === "low")) {
    throw new Error(`model ${binding} does not advertise the required low effort option`);
  }
}

async function waitForPlannerTurn(
  client: any,
  plannerAgentId: string,
  recordObservationWindow: () => Promise<void>,
): Promise<void> {
  while (true) {
    const result = await client.waitForFinish(plannerAgentId, 120_000);
    if (result.status === "timeout") {
      await recordObservationWindow();
      continue;
    }
    if (result.status === "idle" && result.final) return;
    const final = result.final
      ? {
          id: result.final.id,
          provider: result.final.provider,
          status: result.final.status,
        }
      : null;
    throw new Error(
      `planner wait failed: ${JSON.stringify({
        status: result.status,
        finalPresent: Boolean(result.final),
        final,
      })}`,
    );
  }
}

async function waitForPlannerReview(
  client: any,
  prepared: RpcRecord,
  recordObservationWindow: () => Promise<void>,
): Promise<RpcRecord> {
  let current = prepared;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const intake = current.intake;
    if (!intake?.plannerAgentId) throw new Error("intake did not expose a planner agent");
    await waitForPlannerTurn(client, intake.plannerAgentId, recordObservationWindow);
    const reviewed = await invoke(client, "factory.intake.review", {
      cwd: intake.cwd,
      intakeId: intake.id,
    });
    if (reviewed.ok && reviewed.intake?.review) return reviewed;
    if (reviewed.readiness?.phase !== "needs_input") {
      throw new Error(`intake review failed: ${reviewed.code ?? reviewed.message ?? "unknown"}`);
    }
    if (attempt === 2) {
      throw new Error("planner remained blocked after the final observed bounded turn");
    }
    await client.sendAgentMessage(
      intake.plannerAgentId,
      "Use best judgment for every remaining product detail. Preserve the exact requested token and mark the brief ready for review.",
      { messageId: `public-plugin-intake-answer-${attempt}-${randomUUID()}` },
    );
    current = await invoke(client, "factory.intake.get", { cwd: intake.cwd });
  }
  throw new Error("planner did not produce a reviewable intake within the bounded turns");
}

type CliOptions = {
  pluginRoot: string;
  hostRoot: string;
  evidenceParent: string;
  runNonce: string;
};

function parseCli(argv: string[]): CliOptions {
  if (!argv.includes("--start")) throw new Error("refusing to run without explicit --start");
  const value = (name: string) => {
    const index = argv.indexOf(name);
    if (index < 0 || index + 1 >= argv.length) throw new Error(`missing required ${name}`);
    return argv[index + 1];
  };
  const runNonce = value("--run-nonce");
  if (!/^[a-f0-9]{32,128}$/.test(runNonce)) throw new Error("run nonce must be 32-128 hex chars");
  return {
    pluginRoot: value("--plugin-root"),
    hostRoot: value("--host-root"),
    evidenceParent: value("--evidence-parent"),
    runNonce,
  };
}

async function writeExclusiveJson(file: string, value: unknown): Promise<void> {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function main(options: CliOptions): Promise<number> {
  const pluginRoot = await realpath(options.pluginRoot);
  const hostRoot = await realpath(options.hostRoot);
  if (resolveOpenkalsHostCheckout(pluginRoot) !== hostRoot) {
    throw new Error("plugin and host roots are not the paired reviewed checkouts");
  }
  const hostPackage = JSON.parse(await readFile(path.join(hostRoot, "package.json"), "utf8"));
  if (typeof hostPackage.version !== "string") throw new Error("host version is unavailable");

  const evidenceDirectory = await realpath(options.evidenceParent);
  const productionHome = await realpath(path.join(homedir(), ".openkals")).catch(() =>
    path.resolve(homedir(), ".openkals"),
  );
  const forbiddenEvidenceOwners = [
    productionHome,
    pluginRoot,
    hostRoot,
    await realpath(process.cwd()),
  ];
  if (forbiddenEvidenceOwners.some((owner) => canonicalPathsOverlap(evidenceDirectory, owner))) {
    throw new Error("evidence parent must be outside production and reviewed source roots");
  }
  await mkdir(evidenceDirectory, { recursive: true });
  await writeExclusiveJson(path.join(evidenceDirectory, `.pi-goose-${options.runNonce}.claimed`), {
    schemaVersion: 1,
    runNonce: options.runNonce,
    claimedAt: new Date().toISOString(),
  });
  const root = await realpath(
    await mkdtemp(path.join(evidenceDirectory, "public-plugin-pi-goose-")),
  );
  const daemonHome = path.join(root, "daemon-home");
  const providerState = path.join(root, "provider-state");
  const staticDir = path.join(root, "static");
  const projects = path.join(root, "projects");
  await Promise.all([mkdir(daemonHome), mkdir(providerState), mkdir(staticDir), mkdir(projects)]);

  const protectedFiles = [
    path.join(homedir(), ".pi", "agent", "auth.json"),
    path.join(homedir(), ".pi", "agent", "models.json"),
    path.join(homedir(), ".config", "goose", "config.yaml"),
  ];
  const before = await Promise.all(protectedFiles.map(fingerprint));
  const previousOpenkalsHome = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = providerState;

  const [
    { createopenKalsApi },
    { DaemonClient },
    { createTestopenKalsDaemon },
    { PiRpcAgentClient },
    { GooseAgentClient },
    { default: pino },
  ] = await Promise.all([
    import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/index.ts")),
    import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/daemon-client.ts")),
    import(
      /* @vite-ignore */ path.join(
        hostRoot,
        "packages/server/src/server/test-utils/openkals-daemon.ts",
      )
    ),
    import(
      /* @vite-ignore */ path.join(
        hostRoot,
        "packages/server/src/server/agent/providers/pi/agent.ts",
      )
    ),
    import(
      /* @vite-ignore */ path.join(
        hostRoot,
        "packages/server/src/server/agent/providers/goose-agent.ts",
      )
    ),
    import(/* @vite-ignore */ path.join(hostRoot, "node_modules/pino/pino.js")),
  ]);

  const logger = pino({ level: "silent" });
  let daemon: Awaited<ReturnType<typeof createTestopenKalsDaemon>> | undefined;
  let client: InstanceType<typeof DaemonClient> | undefined;
  let permissionMonitor: Promise<void> | undefined;
  let stopPermissions = false;
  let permissionAdmissionClosedForStop = false;
  let phase = "daemon_start";
  let primaryError: unknown;
  let intendedExitCode = 22;
  let normalFlowVerified = false;
  let genuineProductFailure = false;
  let harnessSecurityFailure = false;
  let leftoversDetected = false;
  let terminalSummary: { status: string; factoryId: string; revision: number | null } | null = null;
  let admissionStarted = false;
  let admissionCwd = path.join(projects, "public-plugin-static-app");
  let ownedFactoryId: string | null = null;
  let requestedFactoryStop = false;
  let factoryStopSubmitted = false;
  let ownerStopRequested = false;
  let ownerStopReceipt: Promise<void> | null = null;
  const refuseSignal = (signal: string) => {
    console.warn(
      `${signal} refused while ${ownedFactoryId ? `Factory ${ownedFactoryId}` : "an admission outcome"} remains owned and live.`,
    );
  };
  const secondaryErrors: unknown[] = [];
  let markHandlesReady!: () => void;
  const handlesReady = new Promise<void>((resolve) => {
    markHandlesReady = resolve;
  });
  const cleanupOwnedHandles = onceAsync(async () => {
    await handlesReady;
    stopPermissions = true;
    try {
      await client?.close();
    } catch (error) {
      secondaryErrors.push(error);
    }
    try {
      await permissionMonitor;
    } catch (error) {
      if (!primaryError) secondaryErrors.push(error);
    }
    try {
      await daemon?.close();
    } catch (error) {
      secondaryErrors.push(error);
    }
  });
  const operatorInput = createInterface({ input: process.stdin });
  operatorInput.on("line", (line) => {
    if (isExactOwnerStopCommand(line, options.runNonce)) {
      if (ownerStopRequested) return;
      permissionAdmissionClosedForStop = true;
      ownerStopRequested = true;
      normalFlowVerified = false;
      intendedExitCode = OWNER_STOP_EXIT_CODE;
      ownerStopReceipt = writeExclusiveJson(path.join(root, "operator-owner-stop.private.json"), {
        schemaVersion: 1,
        runNonce: options.runNonce,
        disposition: "explicit_test_owner_teardown_requested",
        admissionOutcome: "unconfirmed",
        recordedAt: new Date().toISOString(),
      }).catch((error) => {
        secondaryErrors.push(error);
      });
      void ownerStopReceipt.then(cleanupOwnedHandles);
      return;
    }
    if (ownedFactoryId && line.trim() === `stop ${ownedFactoryId} ${options.runNonce}`) {
      permissionAdmissionClosedForStop = true;
      requestedFactoryStop = true;
      return;
    }
    console.warn("Ignored operator input; exact owner-stop or Factory stop did not match.");
  });
  try {
    daemon = await createTestopenKalsDaemon({
      cleanup: false,
      mcpEnabled: true,
      openkalsHomeRoot: daemonHome,
      staticDir,
      agentClients: {
        pi: new PiRpcAgentClient({ logger }),
        "factory-goose": new GooseAgentClient(logger),
      },
    });
    assert.notEqual(daemon.port, 6767, "isolated proof must not use the production daemon port");
    client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: hostPackage.version,
      clientId: `factory-public-plugin-${randomUUID()}`,
    });
    markHandlesReady();
    if (ownerStopRequested) throw new Error("explicit test-owner teardown requested");
    await client.connect();
    await client.fetchAgents({
      subscribe: { subscriptionId: `factory-public-plugin-${randomUUID()}` },
    });
    await client.patchDaemonConfig({
      providers: Object.fromEntries(
        DISABLED_PROVIDER_FAMILIES.map((provider) => [provider, { enabled: false }]),
      ),
    });
    phase = "provider_readiness";
    const providerSnapshot = await createopenKalsApi(client).providers.waitForReady({
      timeoutMs: 90_000,
    });
    requireLiveBinding(providerSnapshot, PI_BINDING);
    requireLiveBinding(providerSnapshot, GOOSE_BINDING);
    requireLiveLowEffort(providerSnapshot, PI_BINDING);
    const frozenReadyProviders = providerSnapshot.entries.filter(
      (entry: openKalsProviderSnapshotResult["entries"][number]) =>
        entry.status === "ready" && entry.enabled !== false && (entry.models?.length ?? 0) > 0,
    );
    assert(
      frozenReadyProviders.every((entry: openKalsProviderSnapshotResult["entries"][number]) =>
        ALLOWED_PROVIDER_FAMILIES.has(entry.provider),
      ),
      `isolated provider pool included an unexpected family: ${frozenReadyProviders
        .map((entry: openKalsProviderSnapshotResult["entries"][number]) => entry.provider)
        .join(",")}`,
    );
    await client.patchDaemonConfig({ pluginsEnabled: true });
    const installed = await client.installDirectoryPlugin(pluginRoot);
    assert.equal(installed.id, "software-factory");
    assert.equal(installed.status, "running");
    phase = "template_setup";

    const listed = await invoke(client, "factory.template.list", {});
    const builtinEntries = (listed.templates ?? []).filter(
      (entry: RpcRecord) =>
        entry.readonly === true &&
        entry.runnable === true &&
        entry.template?.executionProfile === "app-maker-checker.v1" &&
        entry.template?.target === "new_workspace",
    );
    assert.equal(builtinEntries.length, 1);
    const template = customWorkflow(builtinEntries[0].template);
    const saved = await invoke(client, "factory.template.save", { template });
    assert.equal(saved.ok, true);
    assert.equal(saved.template?.id, template.id);
    assert(saved.template.revision >= 1);

    phase = "intake_prepare";
    admissionStarted = true;
    process.on("SIGINT", refuseSignal);
    process.on("SIGTERM", refuseSignal);
    const prepared = await invoke(client, "factory.intake.prepare", {
      requestId: `public-plugin-${randomUUID()}`,
      shortGoal: `Create a small, deliberately designed dependency-free Probe app. It must run with node server.mjs using the PORT environment variable, answer /health successfully, and render semantic header/main regions, intentional responsive wide/compact CSS, and a large original inline SVG graphic. It must visibly show ${TOKEN}, have a primary #confirm-action button that changes #status to exactly ${CONFIRMED_TOKEN}, and expose a semantic empty or error state. Add deterministic package tests that start the real app on loopback and prove /health. ${MAKER_VERIFICATION_BOUNDARY} Host verification must exercise the wide and compact UI, primary interaction, and empty/error state. Use best judgment for remaining product details and prepare the complete brief for review without asking preference questions. Do not publish, deploy, push, make remote network calls, or add dependencies; loopback app and health checks are required.`,
      workflow: {
        kind: "catalog",
        templateId: saved.template.id,
        revision: saved.template.revision,
      },
      project: { kind: "new", name: "public-plugin-static-app", parentDirectory: projects },
      preferredPlannerProvider: PI_BINDING,
      hostBrowserEvidence: "required",
    });
    if (!prepared.ok) {
      throw new Error(
        `factory.intake.prepare failed: ${String(prepared.code ?? "unknown")} — ${String(prepared.message ?? "No safe diagnostic message")}`,
      );
    }
    assert.equal(prepared.ok, true);
    assert.equal(prepared.intake?.schemaVersion, 2);
    admissionCwd = prepared.intake.cwd;
    const projectsRoot = await realpath(projects);
    const intakeRoot = await realpath(prepared.intake.cwd);
    const intakeRelative = path.relative(projectsRoot, intakeRoot);
    if (!intakeRelative || intakeRelative.startsWith("..") || path.isAbsolute(intakeRelative)) {
      throw new Error(`intake cwd escaped the disposable projects root: ${intakeRoot}`);
    }
    const planner: FetchAgentResult | null = await client.fetchAgent(
      prepared.intake.plannerAgentId,
    );
    if (!planner?.agent) throw new Error("planner agent snapshot is unavailable");
    assert.equal(planner.agent.cwd, prepared.intake.cwd);
    assert.equal(agentMatchesBinding(planner.agent, PI_BINDING), true);
    phase = "planner_review";
    let plannerObservationSequence = 0;
    const reviewed = await waitForPlannerReview(client, prepared, async () => {
      plannerObservationSequence += 1;
      await handleLiveObservationWindow({
        record: () =>
          writeExclusiveJson(
            path.join(
              root,
              `planner-observation-incomplete-live-${plannerObservationSequence}.private.json`,
            ),
            {
              schemaVersion: 1,
              plannerAgentId: prepared.intake.plannerAgentId,
              disposition: "same_turn_owner_retained",
              recordedAt: new Date().toISOString(),
            },
          ),
        closeOwner: async () => undefined,
        submitAcceptOrStart: async () => undefined,
      });
    });
    const review = reviewed.intake.review;
    const preparedSelection = prepared.intake.templateSelection;
    if (
      preparedSelection?.kind !== "catalog" ||
      !prepared.intake.rolePromptSnapshot ||
      reviewed.intake.templateSelection?.kind !== "catalog"
    ) {
      throw new Error("catalog intake did not retain its captured role-prompt selection");
    }
    const expectedTemplate = applyRolePromptsToTemplate(
      saved.template,
      prepared.intake.rolePromptSnapshot,
      { newIntake: true },
    );
    assert.deepEqual(preparedSelection.template, expectedTemplate);
    assert.deepEqual(reviewed.intake.templateSelection.template, expectedTemplate);
    assert.deepEqual(review.template, expectedTemplate);
    assert.equal(review.template.id, saved.template.id);
    assert.equal(review.template.revision, saved.template.revision);
    assert.deepEqual(review.template.dependencies, saved.template.dependencies);
    assert.deepEqual(review.template.rolePromptSnapshot, prepared.intake.rolePromptSnapshot);
    assert.deepEqual(
      review.template.stations.map((station: RpcRecord) => ({
        id: station.id,
        modelChoice: station.modelChoice,
        instructions: station.instructions,
      })),
      expectedTemplate.stations.map((station) => ({
        id: station.id,
        modelChoice: station.modelChoice,
        instructions: station.instructions,
      })),
    );
    const expectedTemplateDigest = `sha256:${templateDigest(expectedTemplate)}`;
    assert.equal(preparedSelection.templateDigest, expectedTemplateDigest);
    assert.equal(reviewed.intake.templateSelection.templateDigest, expectedTemplateDigest);
    assert.equal(review.templateDigest, expectedTemplateDigest);
    assert.equal(review.hostBrowserEvidence, "required");
    const remotes = (
      await execFileAsync("git", ["remote", "-v"], { cwd: reviewed.intake.cwd })
    ).stdout.trim();
    assert.equal(remotes, "", "disposable proof workspace must not have git remotes");
    phase = "intake_approve";
    const approved = await invoke(client, "factory.intake.approve", {
      schemaVersion: 2,
      cwd: reviewed.intake.cwd,
      intakeId: reviewed.intake.id,
      expectedRevision: reviewed.intake.revision,
      briefDigest: review.briefDigest,
      recommendationDigest: review.recommendationDigest,
      templateDigest: review.templateDigest,
      modelEffort: "low",
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.cwd, reviewed.intake.cwd);
    assert.equal(typeof approved.workspaceId, "string");
    assert.equal(typeof approved.snapshot?.factoryId, "string");
    if (!approved.snapshot || typeof approved.workspaceId !== "string") {
      throw new Error("approval did not return a launchable workspace snapshot");
    }
    const factoryId = approved.snapshot.factoryId as string;
    ownedFactoryId = factoryId;
    const workspaceId = approved.workspaceId as string;
    const checkerTasks = (approved.snapshot.watch?.tasks ?? []).filter(
      (task: RpcRecord) => task.provider === GOOSE_BINDING,
    );
    if (checkerTasks.length !== 1 || typeof checkerTasks[0]?.id !== "string") {
      throw new Error("approval did not expose exactly one bound Goose Checker station");
    }
    const checkerStationId = checkerTasks[0].id as string;

    const approvedPermissions = new Set<string>();
    const sourceGrants = new Set<string>();
    const receiptGrants = new Set<string>();
    const imageGrants = new Map<string, Set<string>>();
    let phase1AgentId: string | null = null;
    let phase1Generation: number | null = null;
    let phase2AgentId: string | null = null;
    let phase2Generation: number | null = null;
    let checkerCwd: string | null = null;
    let checkerTree: string | null = null;
    const expectedPiRuntimes = new Set<string>();
    const observedLowPiRuntimes = new Set<string>();
    let validatedEvidence: {
      receiptPath: string;
      receipt: HostBrowserReceiptV1;
      screenshots: Set<string>;
    } | null = null;
    let permissionSecurityFailure: unknown;
    let permissionFailureRecorded = false;
    permissionMonitor = (async () => {
      while (!stopPermissions) {
        if (!permissionAdmissionOpen(permissionAdmissionClosedForStop, stopPermissions)) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        const page = await client!.fetchAgents({
          filter: { includeArchived: true, labels: { [FACTORY_ID_LABEL]: factoryId } },
        });
        const observedCheckerIds = new Set<string>();
        for (const entry of page.entries as FetchAgentsEntry[]) {
          const agent = entry.agent;
          if (!ALLOWED_PROVIDER_FAMILIES.has(agent.provider)) {
            throw new Error(`Factory actor escaped the frozen Pi/Goose pool: ${agent.provider}`);
          }
          const expectedPi = bindingParts(PI_BINDING);
          if (agent.provider === expectedPi.provider) {
            const piRuntimeKey = `${agent.id}:${factoryGeneration(agent)}`;
            expectedPiRuntimes.add(piRuntimeKey);
            const observedModel = agent.runtimeInfo?.model ?? agent.model;
            if (
              observedModel !== null &&
              observedModel !== undefined &&
              observedModel !== expectedPi.model
            ) {
              throw new Error("Factory Pi runtime identity did not match its exact binding.");
            }
            if (agent.runtimeInfo) {
              if (!agentMatchesBinding(agent, PI_BINDING)) {
                throw new Error("Factory Pi runtime identity did not match its exact binding.");
              }
              if (agent.runtimeInfo.thinkingOptionId !== "low") {
                throw new Error("Factory Pi runtime did not use the selected low effort.");
              }
              observedLowPiRuntimes.add(piRuntimeKey);
            }
            continue;
          }
          const expectedGoose = bindingParts(GOOSE_BINDING);
          if (agent.provider !== expectedGoose.provider) continue;
          const observedModel = agent.runtimeInfo?.model ?? agent.model;
          if (
            observedModel !== null &&
            observedModel !== undefined &&
            observedModel !== expectedGoose.model
          ) {
            throw new Error(`Goose checker used an unexpected model: ${String(observedModel)}`);
          }
          if (agent.runtimeInfo?.model && !agentMatchesBinding(agent, GOOSE_BINDING)) {
            throw new Error("Goose Checker runtime identity did not match its exact binding.");
          }
          if (agent.labels?.[FACTORY_STATION_LABEL] !== checkerStationId) {
            throw new Error("Goose permission came from a different Factory station.");
          }
          const generation = factoryGeneration(agent);
          const worktree = await validateCheckerWorktree({
            repoRoot: reviewed.intake.cwd,
            checkerCwd: agent.cwd,
            expectedCwd: checkerCwd,
          });
          checkerCwd ??= worktree.cwd;
          checkerTree ??= worktree.tree;
          if (worktree.tree !== checkerTree) {
            throw new Error("Checker phases did not inspect the same captured tree.");
          }
          observedCheckerIds.add(agent.id);
          if (phase1AgentId && agent.id !== phase1AgentId && phase2AgentId) {
            if (agent.id !== phase2AgentId) {
              throw new Error("An unexpected third Goose Checker appeared.");
            }
          }
          if (observedCheckerIds.size > 2) {
            throw new Error("An unexpected third Goose Checker requested permission.");
          }
          if (agent.pendingPermissions.length === 0) continue;
          if (!agentMatchesBinding(agent, GOOSE_BINDING)) {
            throw new Error(
              "Goose requested permission before its exact runtime binding was known.",
            );
          }
          for (const permission of agent.pendingPermissions ?? []) {
            const permissionKey = `${agent.id}:${permission.id}`;
            if (approvedPermissions.has(permissionKey)) continue;
            const selectedActionId = allowOnceAction(permission);
            if (!selectedActionId) {
              await client!.respondToPermissionAndWait(agent.id, permission.id, {
                behavior: "deny",
                message: "This disposable smoke did not review that exact request.",
                interrupt: true,
              });
              throw new Error(`unreviewed Goose permission ${permission.id}`);
            }
            const command = permissionCommand(permission, checkerCwd);
            let approvedKind: "source" | "receipt" | "image" | null = null;
            let approvedImage: string | null = null;
            if (phase1AgentId === null) {
              if (command === CHECKER_COMMAND) {
                phase1AgentId = agent.id;
                phase1Generation = generation;
                approvedKind = "source";
              }
            } else if (agent.id === phase1AgentId) {
              if (command === CHECKER_COMMAND && !sourceGrants.has(agent.id)) {
                approvedKind = "source";
              }
            } else if (phase2AgentId === null) {
              if (
                command?.startsWith("cat /") &&
                sourceGrants.has(phase1AgentId) &&
                phase1Generation !== null &&
                generation > phase1Generation
              ) {
                validatedEvidence = await validateReceiptRead({
                  command,
                  providerState,
                  factoryId,
                  stationId: checkerStationId,
                  captureDigest: checkerTree,
                });
                phase2AgentId = agent.id;
                phase2Generation = generation;
                approvedKind = "receipt";
              }
            } else if (agent.id === phase2AgentId) {
              if (phase2Generation !== generation) {
                throw new Error("The final Goose Checker generation changed unexpectedly.");
              }
              if (
                command === CHECKER_COMMAND &&
                receiptGrants.has(agent.id) &&
                !sourceGrants.has(agent.id)
              ) {
                approvedKind = "source";
              } else if (command?.startsWith("cat /") && !receiptGrants.has(agent.id)) {
                validatedEvidence = await validateReceiptRead({
                  command,
                  providerState,
                  factoryId,
                  stationId: checkerStationId,
                  captureDigest: checkerTree,
                });
                approvedKind = "receipt";
              } else if (
                permission.name === "read" &&
                permission.detail?.type === "read" &&
                path.extname(permission.detail.filePath).toLowerCase() === ".png" &&
                validatedEvidence
              ) {
                const imagePath = await realpath(permission.detail.filePath);
                const granted = imageGrants.get(agent.id) ?? new Set<string>();
                if (
                  permission.detail.filePath === imagePath &&
                  validatedEvidence.screenshots.has(imagePath) &&
                  !granted.has(imagePath) &&
                  (await stat(imagePath)).isFile()
                ) {
                  const bytes = await readFile(imagePath);
                  const recorded = validatedEvidence.receipt.scenarios
                    .map((scenario) => scenario.screenshot)
                    .find((screenshot) => screenshot && screenshot.path === imagePath);
                  if (
                    recorded &&
                    bytes.length === recorded.bytes &&
                    createHash("sha256").update(bytes).digest("hex") === recorded.sha256
                  ) {
                    approvedKind = "image";
                    approvedImage = imagePath;
                  }
                }
              }
            }
            if (!approvedKind) {
              await client!.respondToPermissionAndWait(agent.id, permission.id, {
                behavior: "deny",
                message: "This exact phase-specific Factory read was not reviewed.",
                interrupt: true,
              });
              throw new Error(`unreviewed phase-specific Goose permission ${permission.id}`);
            }
            if (!permissionAdmissionOpen(permissionAdmissionClosedForStop, stopPermissions)) return;
            if (approvedKind === "source") sourceGrants.add(agent.id);
            if (approvedKind === "receipt") receiptGrants.add(agent.id);
            if (approvedKind === "image" && approvedImage) {
              const granted = imageGrants.get(agent.id) ?? new Set<string>();
              granted.add(approvedImage);
              imageGrants.set(agent.id, granted);
            }
            approvedPermissions.add(permissionKey);
            const receipt = await client!.respondToPermissionAndWait(agent.id, permission.id, {
              behavior: "allow",
              selectedActionId,
            });
            assert.equal(receipt.agentId, agent.id);
            assert.equal(receipt.requestId, permission.id);
            assert.equal(receipt.resolution?.behavior, "allow");
            assert.equal(receipt.resolution?.selectedActionId, selectedActionId);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    })().catch((error) => {
      if (stopPermissions) return;
      permissionSecurityFailure = error;
      harnessSecurityFailure = true;
    });

    const gitCommonDir = await realpath(
      path.resolve(
        reviewed.intake.cwd,
        (
          await execFileAsync("git", ["rev-parse", "--git-common-dir"], {
            cwd: reviewed.intake.cwd,
          })
        ).stdout.trim(),
      ),
    );
    const checkpointPath = path.join(
      gitCommonDir,
      "openkals",
      "factories",
      factoryId,
      "engine-checkpoint.json",
    );
    const runToTerminal = async () => {
      phase = "factory_execution";
      let snapshot = approved.snapshot;
      let nextObservation = Date.now() + 300_000;
      let observationSequence = 0;
      let acceptSubmitted = false;
      while (true) {
        if (ownerStopRequested) throw new Error("explicit test-owner teardown requested");
        try {
          if (permissionSecurityFailure && !permissionFailureRecorded) {
            permissionFailureRecorded = true;
            await writeExclusiveJson(path.join(root, "permission-monitor-failure.private.json"), {
              schemaVersion: 1,
              factoryId,
              failure: safeFailureIdentity(permissionSecurityFailure),
              disposition: "owner_retained",
            });
          }
          if (
            shouldSubmitAcceptPlan({
              pendingDecisionId: snapshot.pendingDecision?.id,
              submitted: acceptSubmitted,
              securityFailure: Boolean(permissionSecurityFailure),
              ownerStopping: ownerStopRequested,
            })
          ) {
            acceptSubmitted = true;
            const started = await invoke(client, "factory.command", {
              cwd: reviewed.intake.cwd,
              workspaceId,
              factoryId,
              command: {
                id: `accept-${options.runNonce}`,
                expectedRevision: snapshot.revision,
                kind: "accept_plan",
              },
            });
            if (!started.ok) throw new Error(started.message ?? started.code ?? "start failed");
            snapshot = started.snapshot;
          }
          if (requestedFactoryStop && !factoryStopSubmitted) {
            factoryStopSubmitted = true;
            const fresh = await invoke(client, "factory.snapshot", {
              cwd: reviewed.intake.cwd,
              workspaceId,
              factoryId,
            });
            if (!fresh.ok || !fresh.snapshot) {
              await writeExclusiveJson(path.join(root, "operator-stop-unknown.private.json"), {
                schemaVersion: 1,
                factoryId,
                state: "snapshot_unavailable",
              });
            } else {
              snapshot = fresh.snapshot;
              const stopped = await invoke(client, "factory.command", {
                cwd: reviewed.intake.cwd,
                workspaceId,
                factoryId,
                command: {
                  id: `operator-stop-${options.runNonce}`,
                  expectedRevision: snapshot.revision,
                  kind: "archive",
                },
              });
              if (stopped.ok && stopped.snapshot) snapshot = stopped.snapshot;
              else {
                await writeExclusiveJson(path.join(root, "operator-stop-unknown.private.json"), {
                  schemaVersion: 1,
                  factoryId,
                  state: "outcome_unknown",
                  code: stopped.code ?? null,
                });
              }
            }
          }
          const checkpoint = NativeCheckpointSchema.parse(
            JSON.parse(await readFile(checkpointPath, "utf8")),
          );
          const actorPage = await client.fetchAgents({
            filter: { includeArchived: true, labels: { [FACTORY_ID_LABEL]: factoryId } },
          });
          const actors = (actorPage.entries as FetchAgentsEntry[]).map(({ agent }) => ({
            id: agent.id,
            provider: agent.provider,
            generation: agent.labels?.[FACTORY_GENERATION_LABEL],
            status: agent.status,
            activeTurn: agent.activeTurn,
            pendingPermissions: agent.pendingPermissions,
          }));
          const attempts = reconcileManagedAttempts(
            checkpoint.managedPiAttempts ?? [],
            actors
              .filter((actor) => actor.provider === "pi")
              .map((actor) => ({ id: actor.id, generation: actor.generation })),
          );
          const ownership = decideOwnership({
            workflowStatus: snapshot.status,
            actors,
            attempts,
          });
          if (ownership.kind === "settled_terminal") {
            const terminalPath = path.join(root, "factory-terminal-snapshot.private.json");
            await writeExclusiveJson(terminalPath, snapshot);
            operatorInput.close();
            process.off("SIGINT", refuseSignal);
            process.off("SIGTERM", refuseSignal);
            return { snapshot, checkpoint, productSucceeded: ownership.productSucceeded };
          }
          if (Date.now() >= nextObservation) {
            observationSequence += 1;
            await handleLiveObservationWindow({
              record: () =>
                writeExclusiveJson(
                  path.join(
                    root,
                    `observation-incomplete-live-${observationSequence}.private.json`,
                  ),
                  {
                    schemaVersion: 1,
                    factoryId,
                    snapshotStatus: snapshot.status,
                    reason: ownership.reason,
                    recordedAt: new Date().toISOString(),
                  },
                ),
              closeOwner: async () => undefined,
              submitAcceptOrStart: async () => undefined,
            });
            nextObservation += 300_000;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
          const polled = await invoke(client, "factory.snapshot", {
            cwd: reviewed.intake.cwd,
            workspaceId,
            factoryId,
          });
          if (!polled.ok || !polled.snapshot) throw new Error(polled.message ?? "snapshot failed");
          snapshot = polled.snapshot;
        } catch (error) {
          observationSequence += 1;
          await writeExclusiveJson(
            path.join(root, `observation-error-owner-retained-${observationSequence}.private.json`),
            {
              schemaVersion: 1,
              factoryId,
              failure: safeFailureIdentity(error),
              disposition: "owner_retained",
              recordedAt: new Date().toISOString(),
            },
          ).catch((writeError) => {
            console.error("Observation and evidence write failed; owner remains live.", {
              observation: safeFailureIdentity(error),
              evidence: safeFailureIdentity(writeError),
            });
          });
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
      }
    };
    const terminal = await runToTerminal();
    admissionStarted = false;
    const snapshot = terminal.snapshot;
    const terminalStatus = typeof snapshot.status === "string" ? snapshot.status : "unknown";
    phase = `factory_terminal_${terminalStatus.replace(/[^a-z0-9_-]/gi, "_")}`;
    terminalSummary = {
      status: terminalStatus,
      factoryId,
      revision: typeof snapshot.revision === "number" ? snapshot.revision : null,
    };
    const terminalFailure = terminal.productSucceeded
      ? null
      : new Error(
          `Factory reached settled product status ${terminalStatus}; private snapshot preserved.`,
        );
    const checkpoint = terminal.checkpoint;
    assert.equal(checkpoint.assembly?.modelEffort, "low");
    assert(expectedPiRuntimes.size > 0);
    assert.deepEqual(observedLowPiRuntimes, expectedPiRuntimes);
    if (terminalFailure) {
      genuineProductFailure = !harnessSecurityFailure;
      intendedExitCode = harnessSecurityFailure ? 22 : 21;
      throw terminalFailure;
    }
    stopPermissions = true;
    await permissionMonitor;
    assert.equal(snapshot.status, "verified");
    assert(
      snapshot.watch.tasks.some(
        (task: RpcRecord) => task.provider === PI_BINDING && task.status === "completed",
      ),
    );
    assert(
      snapshot.watch.tasks.some(
        (task: RpcRecord) => task.provider === GOOSE_BINDING && task.status === "completed",
      ),
    );
    assert.equal(snapshot.runReport.chains.length, 1);
    assert.deepEqual(
      {
        makerProvider: snapshot.runReport.chains[0].makerProvider,
        checkerProvider: snapshot.runReport.chains[0].checkerProvider,
        independence: snapshot.runReport.chains[0].independence,
        verdict: snapshot.runReport.chains[0].verdict,
      },
      {
        makerProvider: PI_BINDING,
        checkerProvider: GOOSE_BINDING,
        independence: "independent",
        verdict: "accept",
      },
    );
    const look = snapshot.runReport.visual.find((item: RpcRecord) => item.id === "look");
    assert.equal(look?.status, "verified");
    assert.match(look?.path ?? "", /receipt\.v1\.json$/);
    const receipt = JSON.parse(await readFile(look.path, "utf8"));
    const request = JSON.parse(
      await readFile(path.join(path.dirname(look.path), "request.v1.json"), "utf8"),
    );
    assert.equal(receipt.status, "passed");
    assert.equal(receipt.artifactUnchanged, true);
    assert.equal(receipt.appBaseline?.status, "passed");
    assert.equal(receipt.appBaseline?.tests?.status, "passed");
    assert.equal(receipt.appBaseline?.docs?.status, "passed");
    assert.equal(receipt.appBaseline?.productLook?.status, "passed");
    assert.equal(
      receipt.scenarios.some(
        (scenario: RpcRecord) =>
          scenario.status === "passed" &&
          scenario.viewport?.width >= 800 &&
          scenario.screenshot?.path,
      ),
      true,
    );
    assert.equal(
      receipt.scenarios.every(
        (scenario: RpcRecord) => scenario.status === "passed" && Boolean(scenario.screenshot?.path),
      ),
      true,
    );
    assert.equal(
      receipt.scenarios.some(
        (scenario: RpcRecord) =>
          scenario.status === "passed" &&
          scenario.viewport?.width <= 500 &&
          scenario.screenshot?.path,
      ),
      true,
    );
    assert.equal(
      request.scenarios.some(
        (scenario: RpcRecord) =>
          scenario.steps?.some((step: RpcRecord) => step.action === "click") &&
          scenario.steps?.some(
            (step: RpcRecord) => step.action === "expect_text" && step.contains === CONFIRMED_TOKEN,
          ),
      ),
      true,
    );
    assert((await readFile(path.join(reviewed.intake.cwd, "index.html"), "utf8")).includes(TOKEN));
    assert.equal(typeof phase1AgentId, "string");
    assert.equal(typeof phase2AgentId, "string");
    assert.notEqual(phase2AgentId, phase1AgentId);
    assert.equal(sourceGrants.has(phase1AgentId!), true);
    assert.equal(receiptGrants.has(phase2AgentId!), true);
    const finalEvidence = validatedEvidence as {
      receiptPath: string;
      receipt: HostBrowserReceiptV1;
      screenshots: Set<string>;
    } | null;
    assert(finalEvidence !== null);
    assert(approvedPermissions.size <= 3 + finalEvidence.screenshots.size);
    phase = "verified";
    normalFlowVerified = true;
    intendedExitCode = harnessSecurityFailure ? 22 : 20;
    console.info(`Public-plugin Pi/Goose evidence preserved at ${root}`);
  } catch (error) {
    markHandlesReady();
    primaryError = error;
    if (ownerStopRequested) intendedExitCode = OWNER_STOP_EXIT_CODE;
    else if (!genuineProductFailure) intendedExitCode = 22;
    const admissionDisposition = admissionFailureDisposition(admissionStarted);
    if (!ownerStopRequested && !admissionDisposition.closeOwner) {
      phase = "admission_outcome_unknown_owner_retained";
      let sequence = 0;
      let nextRecord = 0;
      while (true) {
        if (ownerStopRequested) {
          intendedExitCode = OWNER_STOP_EXIT_CODE;
          break;
        }
        if (Date.now() >= nextRecord) {
          sequence += 1;
          let intake: RpcRecord | null = null;
          let actors: FetchAgentsEntry[] = [];
          try {
            intake = await invoke(client, "factory.intake.get", { cwd: admissionCwd });
          } catch {
            intake = null;
          }
          try {
            const page = await client?.fetchAgents({ filter: { includeArchived: true } });
            actors = (page?.entries as FetchAgentsEntry[] | undefined) ?? [];
          } catch {
            actors = [];
          }
          await writeExclusiveJson(
            path.join(root, `admission-unknown-owner-retained-${sequence}.private.json`),
            {
              schemaVersion: 1,
              phase,
              failure: safeFailureIdentity(error),
              intake: intake
                ? {
                    ok: intake.ok === true,
                    code: typeof intake.code === "string" ? intake.code : null,
                    intakeId: typeof intake.intake?.id === "string" ? intake.intake.id : null,
                    factoryId:
                      typeof intake.intake?.factoryId === "string" ? intake.intake.factoryId : null,
                  }
                : null,
              actors: actors.map(({ agent }) => ({
                id: agent.id,
                provider: agent.provider,
                status: agent.status,
                factoryId: agent.labels?.[FACTORY_ID_LABEL] ?? null,
              })),
              disposition: "owner_retained_no_retry",
              recordedAt: new Date().toISOString(),
            },
          ).catch((writeError) => {
            console.error("Admission observation evidence failed; owner remains live.", {
              failure: safeFailureIdentity(writeError),
            });
          });
          nextRecord = Date.now() + 300_000;
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  } finally {
    stopPermissions = true;
    process.off("SIGINT", refuseSignal);
    process.off("SIGTERM", refuseSignal);
    operatorInput.close();
    if (ownerStopReceipt) await ownerStopReceipt;
    await cleanupOwnedHandles();
    try {
      await requireNoDisposableRootProcesses(root);
    } catch (error) {
      leftoversDetected = true;
      secondaryErrors.push(error);
    }
    if (previousOpenkalsHome === undefined) delete process.env.OPENKALS_HOME;
    else process.env.OPENKALS_HOME = previousOpenkalsHome;
    try {
      const after = await Promise.all(protectedFiles.map(fingerprint));
      if (after.some((value, index) => value !== before[index])) {
        harnessSecurityFailure = true;
        intendedExitCode = 22;
        secondaryErrors.push(new Error("live-provider config fingerprints changed"));
      }
    } catch (error) {
      secondaryErrors.push(error);
    }
    console.info(`Public-plugin Pi/Goose scratch root: ${root}`);
    try {
      await writeExclusiveJson(path.join(root, "harness-result.safe.json"), {
        schemaVersion: 1,
        status: primaryError || secondaryErrors.length > 0 ? "failed" : "passed",
        normalFlowVerified: normalFlowVerified && !harnessSecurityFailure && !primaryError,
        cleanupAssurance: "unconfirmed",
        releaseEligible: false,
        phase,
        operatorOwnerStop: ownerStopRequested,
        ...(terminalSummary ? { terminal: terminalSummary } : {}),
        ...(primaryError ? { primary: safeFailureIdentity(primaryError) } : {}),
        secondary: secondaryErrors.map(safeFailureIdentity),
      });
    } catch (error) {
      secondaryErrors.push(error);
      if (!ownerStopRequested) intendedExitCode = 22;
    }
  }
  if (primaryError) console.error("Primary proof failure:", safeFailureIdentity(primaryError));
  for (const error of secondaryErrors) {
    console.error("Secondary proof failure:", safeFailureIdentity(error));
  }
  if (ownerStopRequested) return OWNER_STOP_EXIT_CODE;
  return leftoversDetected ? 23 : intendedExitCode;
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.info(
    "Usage: npm run proof:pi-goose-public -- --start --plugin-root <path> --host-root <path> --evidence-parent <path> --run-nonce <32-128 lowercase hex>",
  );
} else {
  const cli = parseCli(argv);
  main(cli)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(safeFailureIdentity(error));
      process.exitCode = 22;
    });
}
