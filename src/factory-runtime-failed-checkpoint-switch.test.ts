import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { loadNativeCheckpoint } from "./engine/native-checkpoint-io.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { createFixtureHostBrowserVerification } from "./execution/host-browser-verification.fixture";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const OPENCODE_MAKER = "opencode/opencode/big-pickle";
const OPENCODE_ASSIGNED = "opencode/opencode/glm-5";
const OPENCODE_PRIMARY = "opencode/opencode/deepseek-v4-flash";
const OPENCODE_RECOVERY = "opencode/opencode/deepseek-v4-pro";
const CLAUDE_OPUS = "claude/claude-opus-5";
const CLAUDE_SONNET = "claude/claude-sonnet-5";
const CLAUDE_USAGE_CREDITS_LIMIT =
  "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.";
const BINDINGS = [
  { provider: OPENCODE_MAKER, independenceClass: "opencode-agent", healthy: true },
  { provider: CLAUDE_OPUS, independenceClass: "anthropic-claude", healthy: true },
  { provider: CLAUDE_SONNET, independenceClass: "anthropic-claude", healthy: true },
] as const;

const PRODUCT_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Focus list</title>
  <style>
    :root { color-scheme: dark; font-family: Georgia, serif; background: #11130f; color: #f6f1df; }
    body { margin: 0; min-height: 100vh; background: linear-gradient(145deg, #11130f, #24352c); }
    header { padding: 48px 32px 20px; max-width: 760px; margin: auto; }
    main { padding: 24px 32px 64px; max-width: 760px; margin: auto; display: grid; gap: 20px; }
    label, input, button { font: inherit; }
    input { padding: 12px; border-radius: 8px; border: 1px solid #86b89d; background: #f6f1df; color: #11130f; }
    button { padding: 12px 18px; border: 0; border-radius: 8px; background: #8fe3bf; color: #11130f; }
  </style>
</head>
<body>
  <header>
    <svg width="640" height="180" viewBox="0 0 640 180" role="img" aria-label="Layered cards becoming a focused plan">
      <rect width="640" height="180" rx="28" fill="#294b3b"/>
      <circle cx="520" cy="90" r="58" fill="#8fe3bf"/>
    </svg>
    <h1>Focus list</h1>
  </header>
  <main>
    <label for="task">Next task</label>
    <input id="task" placeholder="Write the next concrete step">
    <button id="save" type="button">Add to plan</button>
    <p id="result" data-testid="result" aria-live="polite">No task saved yet.</p>
  </main>
  <script>
    document.querySelector('#save').addEventListener('click', () => {
      const value = document.querySelector('#task').value.trim();
      localStorage.setItem('focus-task', value);
      document.querySelector('#result').textContent = value || 'Add a task first.';
    });
  </script>
</body>
</html>`;

const PRODUCT_SERVER = `import http from "node:http";
import { readFile } from "node:fs/promises";
const page = await readFile(new URL("./public/index.html", import.meta.url), "utf8");
const port = Number(process.env.PORT ?? "0");
const server = http.createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

const HOST_BROWSER_REQUEST = {
  verdict: "needs_host_verification",
  blocking: [
    {
      id: "visual_inspection_unavailable",
      issue: "The Checker environment cannot inspect the browser directly.",
    },
  ],
  findings: [],
  hostVerificationRequest: {
    schemaVersion: 1,
    kind: "host_browser_request",
    scenarios: [
      {
        id: "add_task_wide",
        outcomeId: "working_app",
        title: "Add a task on the primary page",
        viewport: "wide",
        steps: [
          {
            action: "fill",
            target: { by: "role", role: "textbox", name: "Next task" },
            value: "Review the plan",
          },
          { action: "click", target: { by: "role", role: "button", name: "Add to plan" } },
          {
            action: "expect_text",
            target: { by: "test_id", value: "result" },
            contains: "Review the plan",
          },
        ],
      },
      {
        id: "empty_task_compact",
        outcomeId: "working_app",
        title: "Show feedback for an empty task",
        viewport: "compact",
        steps: [
          { action: "click", target: { by: "role", role: "button", name: "Add to plan" } },
          {
            action: "expect_text",
            target: { by: "test_id", value: "result" },
            contains: "Add a task first.",
          },
        ],
      },
    ],
  },
};

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

class ScriptedAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = "{}";
  private quotaError = false;

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly host: ScriptedHost,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(_text: string, options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
    if (options.messageId.endsWith(":goal")) {
      return;
    }
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    if (role === "implementation") {
      await writeMakerArtifact(this.request.cwd);
      this.lastMessage = JSON.stringify({ ok: true });
      return;
    }
    if (role === "checking") {
      if (this.request.provider === CLAUDE_OPUS) {
        this.quotaError = true;
        this.lastMessage = CLAUDE_USAGE_CREDITS_LIMIT;
        return;
      }
      this.host.checkerAttempts += 1;
      this.lastMessage =
        this.host.checkerAttempts === 1
          ? JSON.stringify(HOST_BROWSER_REQUEST)
          : JSON.stringify({
              verdict: "accept",
              blocking: [],
              tests: ["npm test"],
              screenshots: ["test-evidence/wide.png", "test-evidence/compact.png"],
              viewports: ["1280x800", "390x844"],
              documentation: ["README.md", "openwiki/overview.md"],
            });
    }
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    if (this.quotaError) {
      return {
        status: "idle",
        error: null,
        lastMessage: CLAUDE_USAGE_CREDITS_LIMIT,
        usage: null,
      };
    }
    return { status: "idle", error: null, lastMessage: this.lastMessage, usage: null };
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async archive(): Promise<void> {
    await this.cancel();
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class ScriptedHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  checkerAttempts = 0;
  private nextId = 1;
  private readonly agents = new Map<string, ScriptedAgent>();

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new ScriptedAgent(id, request, this);
    this.agents.set(id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }

  roles(): string[] {
    return this.creates.map((request) => request.labels[FACTORY_LABEL_ROLE] ?? "");
  }

  providersFor(role: string): string[] {
    return this.creates
      .filter((request) => request.labels[FACTORY_LABEL_ROLE] === role)
      .map((request) => request.provider);
  }
}

class MakerDriftAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = "{}";
  private providerError: string | null = null;

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly host: MakerDriftHost,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      workspaceId: request.workspaceId,
      attentionReason: null,
    };
  }

  async send(text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    if (role === "implementation") {
      if (this.host.shouldFailMaker(this.request.provider)) {
        await writeFile(
          path.join(this.request.cwd, "partial-sentinel.txt"),
          "preserved from the failed primary Maker\n",
        );
        this.providerError =
          "POST /zen/v1/chat/completions returned 404: unsupported model at provider service";
        this.lastMessage = this.providerError;
        return;
      }
      await writeMakerArtifact(this.request.cwd);
      this.lastMessage = JSON.stringify({ ok: true });
      return;
    }
    if (role === "checking") {
      this.lastMessage = /host browser evidence is available|host verification passed/i.test(text)
        ? JSON.stringify({
            verdict: "accept",
            blocking: [],
            tests: ["npm test"],
            screenshots: ["test-evidence/wide.png", "test-evidence/compact.png"],
            viewports: ["1280x800", "390x844"],
            documentation: ["README.md", "openwiki/overview.md"],
          })
        : JSON.stringify(HOST_BROWSER_REQUEST);
    }
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    if (this.providerError) {
      return {
        status: "error",
        error: this.providerError,
        lastMessage: this.lastMessage,
        usage: null,
      };
    }
    return { status: "idle", error: null, lastMessage: this.lastMessage, usage: null };
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async archive(): Promise<void> {
    await this.cancel();
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class MakerDriftHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  private nextId = 1;
  private failedMaker = false;
  private readonly agents = new Map<string, MakerDriftAgent>();

  shouldFailMaker(provider: string): boolean {
    if (this.failedMaker || provider !== OPENCODE_PRIMARY) {
      return false;
    }
    this.failedMaker = true;
    return true;
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const id = `drift_agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new MakerDriftAgent(id, request, this);
    this.agents.set(id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }

  providersFor(role: string): string[] {
    return this.creates
      .filter((request) => request.labels[FACTORY_LABEL_ROLE] === role)
      .map((request) => request.provider);
  }
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f06-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}

async function writeMakerArtifact(cwd: string): Promise<void> {
  await mkdir(path.join(cwd, "public"), { recursive: true });
  await mkdir(path.join(cwd, "tests"), { recursive: true });
  await mkdir(path.join(cwd, "openwiki"), { recursive: true });
  await mkdir(path.join(cwd, "test-evidence"), { recursive: true });
  await writeFile(path.join(cwd, "public", "index.html"), PRODUCT_PAGE);
  await writeFile(path.join(cwd, "server.mjs"), PRODUCT_SERVER);
  await writeFile(
    path.join(cwd, "package.json"),
    `${JSON.stringify(
      {
        name: "f06-quota-switch",
        private: true,
        scripts: { start: "node server.mjs", test: "node --test" },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(cwd, "tests", "app.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("app contract", () => assert.equal(2 + 2, 4));\n`,
  );
  await writeFile(
    path.join(cwd, "README.md"),
    "# Focus list\n\nRun with `npm start`. Test with `npm test`.\n",
  );
  await writeFile(path.join(cwd, "openwiki", "overview.md"), "# Overview\n\nFocus list.\n");
  await writeFile(path.join(cwd, "openwiki", "design.md"), "# Design\n\nWide and compact.\n");
  await writeFile(path.join(cwd, "openwiki", "test-cases.md"), "# Test cases\n\nAdd a task.\n");
  await writeFile(path.join(cwd, "openwiki", "tech.md"), "# Technical design\n\nNode HTTP.\n");
  await writeFile(path.join(cwd, "test-evidence", "wide.png"), PNG_SIGNATURE);
  await writeFile(path.join(cwd, "test-evidence", "compact.png"), PNG_SIGNATURE);
}

const knowledge = {
  async generate() {
    return { revision: "1" };
  },
  async list() {
    return [];
  },
  async read() {
    return { body: "" };
  },
};

function runtimeOptions(
  host: AgentHost,
  verification = createFixtureHostBrowserVerification({ forceFreshRun: true }),
) {
  return {
    host,
    knowledge,
    skipLiveModes: true,
    stationTimeoutMs: 20_000,
    hostBrowserVerification: verification,
    bindings: [...BINDINGS],
  };
}

async function pinIntent(cwd: string, factoryId: string, goal: string): Promise<void> {
  const intent = {
    revision: 1,
    originalGoal: goal,
    outcomes: [
      {
        id: "working_app",
        statement: "The app starts and serves its primary page.",
        observableEvidence: "A successful local browser check and runnable receipt.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
}

async function waitForSnapshot(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
  predicate: (snapshot: FactorySnapshot) => boolean,
  timeoutMs = 20_000,
  workspaceId?: string,
): Promise<FactorySnapshot> {
  const deadline = Date.now() + timeoutMs;
  let latest: FactorySnapshot | null = null;
  while (Date.now() < deadline) {
    latest = await runtime.snapshot({
      cwd,
      factoryId,
      ...(workspaceId ? { workspaceId } : {}),
    });
    if (predicate(latest)) {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(
    `Factory did not reach the expected station (status=${latest?.status ?? "none"} active=${latest?.activeStationId ?? "none"} error=${latest?.error ?? "none"})`,
  );
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function requiredOpusCheckerTemplate() {
  return {
    ...APP_MAKER_CHECKER_TEMPLATE,
    stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) =>
      station.id === "checker"
        ? { ...station, modelChoice: { mode: "require" as const, binding: CLAUDE_OPUS } }
        : station,
    ),
  };
}

function requiredMakerCheckerTemplate() {
  return {
    ...APP_MAKER_CHECKER_TEMPLATE,
    defaultModelChoice: { mode: "require" as const, binding: OPENCODE_PRIMARY },
    stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) =>
      station.role === "maker"
        ? {
            ...station,
            modelChoice: { mode: "require" as const, binding: OPENCODE_PRIMARY },
          }
        : station.role === "checker"
          ? { ...station, modelChoice: { mode: "require" as const, binding: CLAUDE_OPUS } }
          : station,
    ),
  };
}

function driftingCatalogApi(cwd: string): openKalsApi {
  let snapshots = 0;
  return {
    workspaces: {
      ref() {
        return {
          async refresh() {
            return { workspaceDirectory: cwd };
          },
        };
      },
    },
    providers: {
      async snapshot() {
        snapshots += 1;
        // The host prices both DeepSeek models as free, so recovery may move flash to pro.
        // Without a price, pro reads as a pricier tier and recovery would hold the Maker.
        const free = { metadata: { cost: { input: 0, output: 0 } } };
        const models =
          snapshots <= 2
            ? [
                { id: "opencode/deepseek-v4-flash", ...free },
                { id: "opencode/deepseek-v4-pro", ...free },
                { id: "opencode/glm-5" },
              ]
            : [
                { id: "opencode/deepseek-v4-flash", ...free },
                { id: "opencode/deepseek-v4-pro", ...free },
              ];
        return {
          entries: [
            { provider: "opencode", status: "ready", enabled: true, models },
            {
              provider: "claude",
              status: "ready",
              enabled: true,
              models: [{ id: "claude-opus-5" }],
            },
          ],
        };
      },
    },
  } as unknown as openKalsApi;
}

const USER_SWITCH_WORKSPACE = "wks_user_switch";
const CODEX_SWITCH = "codex/gpt-5.4";

/** The host lists the run's providers and one more you can move a station to. */
function userSwitchCatalogApi(cwd: string): openKalsApi {
  return {
    workspaces: {
      ref() {
        return {
          async refresh() {
            return { workspaceDirectory: cwd };
          },
        };
      },
    },
    providers: {
      async snapshot() {
        return {
          entries: [
            {
              provider: "opencode",
              status: "ready",
              enabled: true,
              models: [{ id: "opencode/big-pickle" }],
            },
            {
              provider: "claude",
              status: "ready",
              enabled: true,
              models: [{ id: "claude-opus-5" }],
            },
            { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt-5.4" }] },
          ],
        };
      },
    },
  } as unknown as openKalsApi;
}

describe("Failed-checkpoint provider switch", () => {
  test("Maker catalog drift Retry preserves work and finishes the same Factory", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, requiredMakerCheckerTemplate());
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-maker-drift-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const host = new MakerDriftHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge,
      stationTimeoutMs: 20_000,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      openkals: driftingCatalogApi(cwd),
      enforceParallelLimit: false,
    });
    const goal = "Build a tested focus-list app";
    try {
      const started = await runtime.start({
        cwd,
        workspaceId: "wks_maker_drift",
        goal,
        packId: "app-maker-checker.v1",
        providerPool: [OPENCODE_PRIMARY, OPENCODE_ASSIGNED, OPENCODE_RECOVERY, CLAUDE_OPUS],
        defaultMakerProvider: OPENCODE_ASSIGNED,
        defaultCheckerProvider: CLAUDE_OPUS,
      });
      await pinIntent(cwd, started.factoryId, goal);
      await runtime.command({
        cwd,
        workspaceId: "wks_maker_drift",
        factoryId: started.factoryId,
        command: {
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const stalled = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "waiting_for_provider",
        20_000,
        "wks_maker_drift",
      );
      const gitCommonDir = await resolveGitCommonDir(cwd);
      const stalledCheckpoint = (await loadNativeCheckpoint(
        factoryRoot(gitCommonDir, started.factoryId),
      ))!;
      const stalledMaker = stalledCheckpoint.tasks.find((task) => task.id === "station_maker");
      expect(stalled.factoryId).toBe(started.factoryId);
      expect(stalled.error ?? "").not.toMatch(/does not match this Factory/i);
      expect(host.providersFor("implementation")).toEqual([OPENCODE_PRIMARY]);
      expect(
        stalledCheckpoint.plan.stations.find((station) => station.role === "implementation"),
      ).toMatchObject({
        provider: OPENCODE_PRIMARY,
        independenceClass: "opencode-agent",
        providerPin: "required",
      });
      expect(stalledMaker).toMatchObject({
        provider: OPENCODE_PRIMARY,
        independenceClass: "opencode-agent",
        providerPin: "required",
        status: "failed",
      });

      const recovered = await runtime.command({
        cwd,
        workspaceId: "wks_maker_drift",
        factoryId: started.factoryId,
        command: {
          id: `retry_${started.factoryId}`,
          expectedRevision: stalled.revision,
          kind: "accept_plan",
        },
      });
      expect(recovered).toMatchObject({ factoryId: started.factoryId, status: "running" });
      expect(recovered.error ?? "").not.toMatch(/does not match this Factory/i);
      const recoveredCheckpoint = (await loadNativeCheckpoint(
        factoryRoot(gitCommonDir, started.factoryId),
      ))!;
      expect(recoveredCheckpoint).toMatchObject({
        factoryId: stalledCheckpoint.factoryId,
        cwd: stalledCheckpoint.cwd,
        plan: stalledCheckpoint.plan,
      });
      expect(
        recoveredCheckpoint.tasks.map((task) => ({ id: task.id, dependsOn: task.dependsOn })),
      ).toEqual(
        stalledCheckpoint.tasks.map((task) => ({ id: task.id, dependsOn: task.dependsOn })),
      );
      expect(recoveredCheckpoint.tasks.find((task) => task.id === "station_maker")).toMatchObject({
        provider: OPENCODE_RECOVERY,
        independenceClass: "opencode-agent",
        providerPin: "required",
        freshSession: true,
      });
      expect(
        recoveredCheckpoint.providerSwitchReceipts?.some((receipt) =>
          receipt.commandId.includes(OPENCODE_RECOVERY),
        ),
      ).toBe(true);

      const delivered = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "verified" || snapshot.status === "needs_attention",
        45_000,
        "wks_maker_drift",
      );
      expect({
        factoryId: delivered.factoryId,
        status: delivered.status,
        error: delivered.error,
        maker: delivered.watch.tasks.find((task) => task.id === "station_maker")?.status,
        checker: delivered.watch.tasks.find((task) => task.id === "station_checker")?.status,
        makerProviders: host.providersFor("implementation"),
        checkerProviders: host.providersFor("checking"),
      }).toEqual({
        factoryId: started.factoryId,
        status: "verified",
        error: null,
        maker: "completed",
        checker: "completed",
        makerProviders: [OPENCODE_PRIMARY, OPENCODE_RECOVERY],
        checkerProviders: [CLAUDE_OPUS, CLAUDE_OPUS],
      });
      expect(await readFile(path.join(cwd, "partial-sentinel.txt"), "utf8")).toContain(
        "preserved from the failed primary Maker",
      );
      expect(await readFile(path.join(cwd, "server.mjs"), "utf8")).toBe(PRODUCT_SERVER);
    } finally {
      await runtime.shutdown();
      if (previousHome === undefined) {
        delete process.env.OPENKALS_HOME;
      } else {
        process.env.OPENKALS_HOME = previousHome;
      }
    }
  }, 60_000);

  test("quota on a required Claude Checker Recover-walks to Sonnet and finishes without a second Maker", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, requiredOpusCheckerTemplate());
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-f06-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const host = new ScriptedHost();
    const verification = createFixtureHostBrowserVerification({ forceFreshRun: true });
    const hostRunTrace: Array<{
      receiptFactoryId: string;
      receiptStationId: string;
      receiptCaptureDigest: string;
      receiptRequestDigest: string;
      receiptStatus: string;
      artifactUnchanged: boolean;
      inputFactoryId: string;
      inputStationId: string;
      inputCaptureDigest: string;
      inputRequestDigest: string;
    }> = [];
    let hostParses = 0;
    let hostValidates = 0;
    let lastValidate = true;
    const countedVerification = {
      ...verification,
      async parse(input: Parameters<typeof verification.parse>[0]) {
        hostParses += 1;
        return verification.parse(input);
      },
      async run(input: Parameters<NonNullable<typeof verification.run>>[0]) {
        const result = await verification.run(input);
        hostRunTrace.push({
          receiptFactoryId: result.receipt.factoryId,
          receiptStationId: result.receipt.stationId,
          receiptCaptureDigest: result.receipt.captureDigest,
          receiptRequestDigest: result.receipt.requestDigest,
          receiptStatus: result.receipt.status,
          artifactUnchanged: result.receipt.artifactUnchanged,
          inputFactoryId: input.factoryId,
          inputStationId: input.stationId,
          inputCaptureDigest: input.captureDigest,
          inputRequestDigest: input.requestDigest,
        });
        return result;
      },
      async validate(result: Parameters<NonNullable<typeof verification.validate>>[0]) {
        hostValidates += 1;
        lastValidate = await verification.validate(result);
        return lastValidate;
      },
    };
    const runtime = createFactoryRuntime(runtimeOptions(host, countedVerification));
    const goal = "Build a tested focus-list app";
    try {
      const started = await runtime.start({
        cwd,
        goal,
        packId: "app-maker-checker.v1",
        providerPool: [OPENCODE_MAKER, CLAUDE_OPUS, CLAUDE_SONNET],
        defaultMakerProvider: OPENCODE_MAKER,
        defaultCheckerProvider: CLAUDE_OPUS,
      });
      await pinIntent(cwd, started.factoryId, goal);
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const stalled = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "waiting_for_provider",
      );
      expect(stalled.error).toBe("Provider usage limit reached.");
      expect(stalled.pendingDecision?.id).toBe("waiting_for_provider");
      expect(stalled.pendingDecision?.question).toBe("Provider usage limit reached.");
      expect(stalled.pendingDecision?.whyNow).toContain("did not change your provider account");
      expect(stalled.error ?? "").not.toMatch(/claude\.ai|usage credits|cc_cli_limit_message/i);
      expect(stalled.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
        "completed",
      );
      expect(stalled.watch.tasks.find((task) => task.id === "station_checker")?.status).toBe(
        "failed",
      );
      expect(host.roles().filter((role) => role === "implementation")).toHaveLength(1);
      expect(host.providersFor("checking")).toEqual([CLAUDE_OPUS]);
      const gitCommonDir = await resolveGitCommonDir(cwd);
      const stalledCheckpoint = (await loadNativeCheckpoint(
        factoryRoot(gitCommonDir, started.factoryId),
      ))!;
      expect(stalledCheckpoint.tasks.find((task) => task.id === "station_checker")).toMatchObject({
        provider: CLAUDE_OPUS,
        status: "failed",
      });

      await expect(
        runtime.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            id: `stale_retry_${started.factoryId}`,
            expectedRevision: stalled.revision - 1,
            kind: "accept_plan",
          },
        }),
      ).rejects.toMatchObject({ code: "stale_revision" });
      const afterStale = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(afterStale.status).toBe("waiting_for_provider");
      expect(afterStale.error).toBe("Provider usage limit reached.");
      expect(host.roles().filter((role) => role === "implementation")).toHaveLength(1);

      const recovered = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `recover_${started.factoryId}`,
          expectedRevision: afterStale.revision,
          kind: "recover",
        },
      });
      const recoveredCheckpoint = (await loadNativeCheckpoint(
        factoryRoot(gitCommonDir, started.factoryId),
      ))!;
      expect(recovered.status).toBe("running");
      expect(recoveredCheckpoint.tasks.find((task) => task.id === "station_maker")).toMatchObject({
        status: "completed",
        provider: OPENCODE_MAKER,
      });
      expect(recoveredCheckpoint.tasks.find((task) => task.id === "station_checker")).toMatchObject(
        {
          provider: CLAUDE_SONNET,
          independenceClass: "anthropic-claude",
          providerPin: "required",
          freshSession: true,
        },
      );
      expect(
        recoveredCheckpoint.providerSwitchReceipts?.some((receipt) =>
          receipt.commandId.includes(CLAUDE_SONNET),
        ),
      ).toBe(true);

      const delivered = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) =>
          Boolean(snapshot.deliveryLabel) ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "failed" ||
          snapshot.status === "verified",
        45_000,
      );
      expect(hostParses).toBeGreaterThan(0);
      expect(hostRunTrace.length).toBeGreaterThan(0);
      const lastHostRun = hostRunTrace.at(-1);
      if (!lastHostRun) {
        throw new Error("host verification did not run");
      }
      expect(lastHostRun.receiptFactoryId).toBe(lastHostRun.inputFactoryId);
      expect(lastHostRun.receiptStationId).toBe(lastHostRun.inputStationId);
      expect(lastHostRun.receiptCaptureDigest).toBe(lastHostRun.inputCaptureDigest);
      expect(lastHostRun.receiptRequestDigest).toBe(lastHostRun.inputRequestDigest);
      expect(lastHostRun.artifactUnchanged).toBe(true);
      expect(lastHostRun.receiptStatus).toBe("passed");
      expect(lastValidate).toBe(true);
      expect(hostValidates).toBeGreaterThan(0);
      expect(host.checkerAttempts).toBe(2);
      expect({
        makers: host.roles().filter((role) => role === "implementation").length,
        checkers: host.roles().filter((role) => role === "checking").length,
        checkerProviders: host.providersFor("checking"),
        checker: delivered.watch.tasks.find((task) => task.id === "station_checker")?.status,
        error: delivered.error,
        deliveryLabel: delivered.deliveryLabel,
        status: delivered.status,
      }).toEqual({
        makers: 1,
        checkers: 3,
        checkerProviders: [CLAUDE_OPUS, CLAUDE_SONNET, CLAUDE_SONNET],
        checker: "completed",
        error: null,
        deliveryLabel: "verified",
        status: "verified",
      });
      expect(delivered.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
        "completed",
      );
      expect(await exists(path.join(cwd, "server.mjs"))).toBe(true);
      expect(await readFile(path.join(cwd, "server.mjs"), "utf8")).toBe(PRODUCT_SERVER);
    } finally {
      await runtime.shutdown();
      if (previousHome === undefined) {
        delete process.env.OPENKALS_HOME;
      } else {
        process.env.OPENKALS_HOME = previousHome;
      }
    }
  }, 60_000);

  test("your provider switch on a failed required Checker survives Retry", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, requiredOpusCheckerTemplate());
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-user-switch-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const host = new ScriptedHost();
    // Live provider modes, as on the host: Retry reads the catalog and checks the saved
    // progress against the approved plan.
    const runtime = createFactoryRuntime({
      host,
      knowledge,
      stationTimeoutMs: 20_000,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      openkals: userSwitchCatalogApi(cwd),
      enforceParallelLimit: false,
      automaticRetryDelaysMs: [],
    });
    const goal = "Build a tested focus-list app";
    try {
      const started = await runtime.start({
        cwd,
        workspaceId: USER_SWITCH_WORKSPACE,
        goal,
        packId: "app-maker-checker.v1",
        // Nothing in the Checker's pinned class can take over: only you can move it.
        providerPool: [OPENCODE_MAKER, CLAUDE_OPUS],
        defaultMakerProvider: OPENCODE_MAKER,
        defaultCheckerProvider: CLAUDE_OPUS,
      });
      await pinIntent(cwd, started.factoryId, goal);
      await runtime.command({
        cwd,
        workspaceId: USER_SWITCH_WORKSPACE,
        factoryId: started.factoryId,
        command: {
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "waiting_for_provider",
        20_000,
        USER_SWITCH_WORKSPACE,
      );
      expect(host.providersFor("checking")).toEqual([CLAUDE_OPUS]);
      const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);

      const failed = await runtime.stationControls({
        cwd,
        workspaceId: USER_SWITCH_WORKSPACE,
        factoryId: started.factoryId,
      });
      const checker = failed.controls.find((control) => control.stationId === "station_checker");
      if (!checker || failed.snapshot.activityRevision === undefined) {
        throw new Error("Failed Checker controls were missing");
      }
      const switchId = `switch_checker_${started.factoryId}`;
      const switched = await runtime.stationControl({
        cwd,
        workspaceId: USER_SWITCH_WORKSPACE,
        factoryId: started.factoryId,
        command: {
          id: switchId,
          kind: "switch_provider",
          stationId: checker.stationId,
          expectedGeneration: checker.generation,
          expectedActivityRevision: failed.snapshot.activityRevision,
          provider: CODEX_SWITCH,
        },
      });
      expect(
        switched.controls.find((control) => control.stationId === "station_checker"),
      ).toMatchObject({ provider: CODEX_SWITCH, status: "failed" });
      // Medic still may not move a station you pinned.
      await expect(
        runtime.stationControl({
          cwd,
          workspaceId: USER_SWITCH_WORKSPACE,
          factoryId: started.factoryId,
          command: {
            id: `cmd_medic_switch_provider_${started.factoryId}`,
            kind: "switch_provider",
            stationId: checker.stationId,
            expectedGeneration: checker.generation,
            expectedActivityRevision: (await loadNativeCheckpoint(root))!.revision,
            provider: CLAUDE_OPUS,
          },
        }),
      ).rejects.toMatchObject({ code: "station_pinned_by_you" });

      const waiting = await runtime.snapshot({
        cwd,
        workspaceId: USER_SWITCH_WORKSPACE,
        factoryId: started.factoryId,
      });
      const retried = await runtime.command({
        cwd,
        workspaceId: USER_SWITCH_WORKSPACE,
        factoryId: started.factoryId,
        command: {
          id: `retry_${started.factoryId}`,
          expectedRevision: waiting.revision,
          expectedActivityRevision: waiting.activityRevision,
          kind: "accept_plan",
        },
      });
      expect(retried.status).toBe("running");
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && host.providersFor("checking").length < 2) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      // The Checker restarts on the provider you chose, not the one the template pinned.
      expect(host.providersFor("checking").slice(0, 2)).toEqual([CLAUDE_OPUS, CODEX_SWITCH]);
      const saved = (await loadNativeCheckpoint(root))!;
      expect(saved.commandIds).toContain(switchId);
      expect(saved.providerSwitchReceipts?.map((receipt) => receipt.commandId)).toContain(switchId);
      expect(saved.tasks.find((task) => task.id === "station_checker")).toMatchObject({
        provider: CODEX_SWITCH,
        independenceClass: "openai-codex",
        providerPin: "required",
      });
      await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) =>
          snapshot.status === "verified" ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "failed",
        45_000,
        USER_SWITCH_WORKSPACE,
      );
    } finally {
      await runtime.shutdown();
      if (previousHome === undefined) {
        delete process.env.OPENKALS_HOME;
      } else {
        process.env.OPENKALS_HOME = previousHome;
      }
    }
  }, 90_000);
});
