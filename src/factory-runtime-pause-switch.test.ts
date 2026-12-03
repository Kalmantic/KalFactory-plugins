import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import type { openKalsApi } from "@openkals/client";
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

const WORKSPACE_ID = "wks_pause";
const OPENCODE_MAKER = "opencode/opencode/big-pickle";
const OPENCODE_SWITCH = "opencode/opencode/gpt-5.5";
const CLAUDE_CHECKER = "claude/claude-opus-5";
const BINDINGS = [
  { provider: OPENCODE_MAKER, independenceClass: "opencode-agent", healthy: true },
  { provider: OPENCODE_SWITCH, independenceClass: "opencode-agent", healthy: true },
  { provider: CLAUDE_CHECKER, independenceClass: "anthropic-claude", healthy: true },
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
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

class HeldMaker implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = "{}";
  private readonly waiters: Array<(result: AgentTurnResult) => void> = [];
  private holdFinish: boolean;

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly host: PauseSwitchHost,
  ) {
    this.holdFinish = request.labels[FACTORY_LABEL_ROLE] === "implementation" && host.holdNextMaker;
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      // The station inventory only accepts an agent that lives in the same
      // workspace. Without this the bounded Checker correction cannot find the
      // completed agent it is resuming.
      workspaceId: request.workspaceId,
      attentionReason: null,
    };
  }

  async send(text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    // Claude receives a separate native `/goal` command before the station
    // prompt. It is transport for the same turn, not another Checker verdict.
    if (role === "checking" && text.trimStart().startsWith("/goal ")) return;
    if (role === "implementation") {
      if (this.holdFinish) {
        await mkdir(path.join(this.request.cwd, "public"), { recursive: true });
        await writeFile(path.join(this.request.cwd, "server.mjs"), "// partial\n");
        this.host.markMakerWrote();
        this.lastMessage = JSON.stringify({ ok: true, partial: true });
        return;
      }
      await writeMakerArtifact(this.request.cwd);
      this.lastMessage = JSON.stringify({ ok: true });
      return;
    }
    if (role === "checking") {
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
    if (this.holdFinish) {
      return new Promise((resolve) => this.waiters.push(resolve));
    }
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    return { status: "idle", error: null, lastMessage: this.lastMessage, usage: null };
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
    for (const resolve of this.waiters.splice(0)) {
      resolve({ status: "error", error: "aborted", lastMessage: this.lastMessage, usage: null });
    }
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

class PauseSwitchHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  checkerAttempts = 0;
  holdNextMaker = true;
  private nextId = 1;
  private readonly agents = new Map<string, HeldMaker>();
  private resolveMakerWrote!: () => void;
  readonly makerWrote = new Promise<void>((resolve) => {
    this.resolveMakerWrote = resolve;
  });

  markMakerWrote(): void {
    this.resolveMakerWrote();
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new HeldMaker(id, request, this);
    this.agents.set(id, agent);
    if (request.labels[FACTORY_LABEL_ROLE] === "implementation") {
      this.holdNextMaker = false;
    }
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
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f06-pause-"));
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
        name: "f06-pause-switch",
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

function catalogApi(cwd: string): openKalsApi {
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
              models: [{ id: "opencode/big-pickle" }, { id: "opencode/gpt-5.5" }],
            },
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
): Promise<FactorySnapshot> {
  const deadline = Date.now() + timeoutMs;
  let latest: FactorySnapshot | null = null;
  while (Date.now() < deadline) {
    latest = await runtime.snapshot({ cwd, workspaceId: WORKSPACE_ID, factoryId });
    if (predicate(latest)) {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(
    `Factory did not reach the expected station (status=${latest?.status ?? "none"} active=${latest?.activeStationId ?? "none"})`,
  );
}

async function waitForCheckpoint(
  root: string,
  predicate: (checkpoint: NonNullable<Awaited<ReturnType<typeof loadNativeCheckpoint>>>) => boolean,
): Promise<NonNullable<Awaited<ReturnType<typeof loadNativeCheckpoint>>>> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const checkpoint = await loadNativeCheckpoint(root);
    if (checkpoint && predicate(checkpoint)) {
      return checkpoint;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Factory did not persist the expected native checkpoint");
}

describe("Pause a running worker and switch its provider", () => {
  test("pauses OpenCode Maker, switches to another OpenCode model, and finishes independent Claude Checker", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-f06-pause-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const host = new PauseSwitchHost();
    const runtime = createFactoryRuntime({
      host,
      openkals: catalogApi(cwd),
      knowledge,
      skipLiveModes: true,
      stationTimeoutMs: 20_000,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      bindings: [...BINDINGS],
    });
    const goal = "Build a tested focus-list app";
    try {
      const started = await runtime.start({
        cwd,
        workspaceId: WORKSPACE_ID,
        goal,
        packId: "app-maker-checker.v1",
        providerPool: [OPENCODE_MAKER, OPENCODE_SWITCH, CLAUDE_CHECKER],
        defaultMakerProvider: OPENCODE_MAKER,
        defaultCheckerProvider: CLAUDE_CHECKER,
      });
      await pinIntent(cwd, started.factoryId, goal);
      const accepted = await runtime.command({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
        command: {
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      expect(accepted.status).toBe("running");
      const running = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "running" && snapshot.activeStationId === "station_maker",
      );
      await host.makerWrote;
      const checkpointRoot = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
      await waitForCheckpoint(
        checkpointRoot,
        (checkpoint) =>
          checkpoint.tasks.find((task) => task.id === "station_maker")?.status === "started",
      );
      const live = await runtime.stationControls({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
      });
      const maker = live.controls.find((control) => control.stationId === "station_maker");
      if (!maker || live.snapshot.activityRevision === undefined) {
        throw new Error("Running Maker controls were missing");
      }

      await runtime.stationControl({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
        command: {
          id: `pause_${started.factoryId}`,
          kind: "pause",
          stationId: maker.stationId,
          expectedGeneration: maker.generation,
          expectedActivityRevision: live.snapshot.activityRevision,
        },
      });
      const paused = await waitForCheckpoint(
        checkpointRoot,
        (checkpoint) =>
          checkpoint.tasks.find((task) => task.id === "station_maker")?.controlState === "paused",
      );
      expect(paused.tasks.find((task) => task.id === "station_maker")).toMatchObject({
        status: "waiting",
        controlState: "paused",
        provider: OPENCODE_MAKER,
      });

      const pausedLive = await runtime.stationControls({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
      });
      const pausedMaker = pausedLive.controls.find(
        (control) => control.stationId === "station_maker",
      );
      if (!pausedMaker || pausedLive.snapshot.activityRevision === undefined) {
        throw new Error("Paused Maker controls were missing");
      }
      await expect(
        runtime.stationControl({
          cwd,
          workspaceId: WORKSPACE_ID,
          factoryId: started.factoryId,
          command: {
            id: `stale_switch_${started.factoryId}`,
            kind: "switch_provider",
            stationId: pausedMaker.stationId,
            expectedGeneration: pausedMaker.generation,
            expectedActivityRevision: running.activityRevision ?? 0,
            provider: OPENCODE_SWITCH,
          },
        }),
      ).rejects.toMatchObject({ code: "stale_revision" });

      const steered = await runtime.stationControl({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
        command: {
          id: `steer_${started.factoryId}`,
          kind: "steer",
          stationId: pausedMaker.stationId,
          expectedGeneration: pausedMaker.generation,
          expectedActivityRevision: pausedLive.snapshot.activityRevision,
          text: "Keep the captured product and finish the primary page.",
        },
      });
      if (steered.snapshot.activityRevision === undefined) {
        throw new Error("Steered Maker activity revision was missing");
      }
      const switched = await runtime.stationControl({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
        command: {
          id: `switch_${started.factoryId}`,
          kind: "switch_provider",
          stationId: pausedMaker.stationId,
          expectedGeneration: pausedMaker.generation,
          expectedActivityRevision: steered.snapshot.activityRevision,
          provider: OPENCODE_SWITCH,
        },
      });
      expect(
        switched.controls.find((control) => control.stationId === "station_maker"),
      ).toMatchObject({
        provider: OPENCODE_SWITCH,
        controlState: "paused",
      });
      if (switched.snapshot.activityRevision === undefined) {
        throw new Error("Switched Maker activity revision was missing");
      }
      await runtime.stationControl({
        cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: started.factoryId,
        command: {
          id: `resume_${started.factoryId}`,
          kind: "resume",
          stationId: pausedMaker.stationId,
          expectedGeneration: pausedMaker.generation,
          expectedActivityRevision: switched.snapshot.activityRevision,
        },
      });

      const delivered = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) =>
          snapshot.status === "verified" ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "failed",
        45_000,
      );
      expect({
        status: delivered.status,
        error: delivered.error,
        makers: host.providersFor("implementation"),
        checkers: host.providersFor("checking"),
      }).toEqual({
        status: "verified",
        error: null,
        makers: [OPENCODE_MAKER, OPENCODE_SWITCH],
        checkers: [CLAUDE_CHECKER, CLAUDE_CHECKER],
      });
      const finished = await loadNativeCheckpoint(checkpointRoot);
      expect(finished?.tasks.find((task) => task.id === "station_maker")).toMatchObject({
        status: "completed",
        provider: OPENCODE_SWITCH,
        resumeNote: expect.stringContaining("Keep the captured product"),
      });
      expect(finished?.tasks.find((task) => task.id === "station_checker")?.provider).toBe(
        CLAUDE_CHECKER,
      );
    } finally {
      await runtime.shutdown();
      if (previousHome === undefined) {
        delete process.env.OPENKALS_HOME;
      } else {
        process.env.OPENKALS_HOME = previousHome;
      }
    }
  }, 60_000);
});
