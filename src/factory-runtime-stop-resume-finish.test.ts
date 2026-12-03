import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { loadFloorOverlay } from "./projections/floor-overlay-io.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { createFixtureHostBrowserVerification } from "./execution/host-browser-verification.fixture";
import { loadNativeCheckpoint } from "./engine/native-checkpoint-io.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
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
const CLAUDE_CHECKER = "claude/claude-opus-5";
const OPENCODE_CLAUDE_BINDINGS = [
  { provider: OPENCODE_MAKER, independenceClass: "opencode-agent", healthy: true },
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
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

class ScriptedAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = "{}";
  private readonly waiters: Array<(result: AgentTurnResult) => void> = [];
  private readonly holdFinish: boolean;

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly host: ScriptedHost,
    holdFinish: boolean,
  ) {
    this.holdFinish = holdFinish;
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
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
      await writeMakerArtifact(this.request.cwd);
      this.lastMessage = JSON.stringify({ ok: true });
      return;
    }
    if (role === "checking") {
      this.host.checkerAttempts += 1;
      await mkdir(path.join(this.request.cwd, "docs"), { recursive: true });
      await writeFile(
        path.join(this.request.cwd, "docs", "verification.md"),
        "# Verification summary\n\n## Checklist\n\n- [x] Host receipt covers the primary page\n",
      );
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
    if (this.holdFinish && this.request.labels[FACTORY_LABEL_ROLE] === "checking") {
      return new Promise((resolve) => this.waiters.push(resolve));
    }
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    return { status: "idle", error: null, lastMessage: this.lastMessage, usage: null };
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
    for (const resolve of this.waiters.splice(0)) {
      resolve({ status: "error", error: "aborted", lastMessage: null, usage: null });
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

class ScriptedHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  checkerAttempts = 0;
  private nextId = 1;
  private readonly agents = new Map<string, ScriptedAgent>();
  private resolveCheckerCreated!: () => void;
  readonly checkerCreated = new Promise<void>((resolve) => {
    this.resolveCheckerCreated = resolve;
  });

  constructor(private readonly holdChecker: boolean) {}

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const role = request.labels[FACTORY_LABEL_ROLE];
    const agent = new ScriptedAgent(id, request, this, this.holdChecker && role === "checking");
    this.agents.set(id, agent);
    if (role === "checking") {
      this.resolveCheckerCreated();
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

  roles(): string[] {
    return this.creates.map((request) => request.labels[FACTORY_LABEL_ROLE] ?? "");
  }
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f03-"));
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
        name: "f03-stop-resume",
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
    bindings: [...OPENCODE_CLAUDE_BINDINGS],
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
): Promise<FactorySnapshot> {
  const deadline = Date.now() + timeoutMs;
  let latest: FactorySnapshot | null = null;
  while (Date.now() < deadline) {
    latest = await runtime.snapshot({ cwd, factoryId });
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

describe("Stop, reopen, Restart, and finish", () => {
  test("Stop after Maker completes, reopen, reject a stale Restart, then finish Checker without a second Maker", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-f03-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const firstHost = new ScriptedHost(true);
    const first = createFactoryRuntime(runtimeOptions(firstHost));
    const goal = "Build a tested focus-list app";
    try {
      const started = await first.start({
        cwd,
        goal,
        packId: "app-maker-checker.v1",
        providerPool: [OPENCODE_MAKER, CLAUDE_CHECKER],
        defaultMakerProvider: OPENCODE_MAKER,
        defaultCheckerProvider: CLAUDE_CHECKER,
      });
      await pinIntent(cwd, started.factoryId, goal);
      await first.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const running = await waitForSnapshot(
        first,
        cwd,
        started.factoryId,
        (snapshot) =>
          snapshot.status === "running" && snapshot.activeStationId === "station_checker",
      );
      await firstHost.checkerCreated;
      const makerBeforeStop = running.watch.tasks.find((task) => task.id === "station_maker");
      const checkerBeforeStop = running.watch.tasks.find((task) => task.id === "station_checker");
      expect(makerBeforeStop?.status).toBe("completed");
      expect(checkerBeforeStop?.status).not.toBe("completed");
      expect(firstHost.roles().filter((role) => role === "implementation")).toHaveLength(1);
      expect(await exists(path.join(cwd, "server.mjs"))).toBe(true);
      expect(await readFile(path.join(cwd, "server.mjs"), "utf8")).toBe(PRODUCT_SERVER);

      const archived = await first.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `archive_${started.factoryId}`,
          expectedRevision: running.revision,
          kind: "archive",
        },
      });
      expect(archived.status).toBe("archived");
      expect(archived.pendingDecision?.id).toBe("archived_restart");
      expect(archived.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
        "completed",
      );
      expect(archived.watch.tasks.find((task) => task.id === "station_checker")?.status).toBe(
        "canceled",
      );
      expect(archived.watch.tasks.find((task) => task.id === "station_checker")?.status).not.toBe(
        "completed",
      );
      expect(await exists(path.join(cwd, "server.mjs"))).toBe(true);
      expect(await readFile(path.join(cwd, "server.mjs"), "utf8")).toBe(PRODUCT_SERVER);
      const overlay = await loadFloorOverlay(cwd, started.factoryId);
      const captureFile = JSON.parse(
        await readFile(path.join(cwd, ".openfactory", "module-captures.json"), "utf8"),
      ) as { $productCapture?: { stationId?: string; commit?: string; digest?: string } };
      const productCommit = overlay?.artifactCommit ?? captureFile.$productCapture?.commit;
      expect(captureFile.$productCapture).toMatchObject({ stationId: "station_maker" });
      expect(productCommit).toMatch(/^[a-f0-9]{40}$/);
      expect(captureFile.$productCapture?.digest).toMatch(/^[a-f0-9]{40}$/);
      await expect(
        execFileAsync("git", ["show", `${productCommit}:server.mjs`], { cwd }),
      ).resolves.toMatchObject({ stdout: PRODUCT_SERVER });
      const artifacts = await createGitArtifactStore({ repoRoot: cwd });
      const checkerTree = await artifacts.openCheckerWorktree({ commit: productCommit ?? "" });
      await expect(
        artifacts.verifyUnchanged({
          cwd: checkerTree.cwd,
          digest: captureFile.$productCapture?.digest ?? "",
        }),
      ).resolves.toEqual({ unchanged: true });
      await first.shutdown();

      const secondHost = new ScriptedHost(false);
      const verification = createFixtureHostBrowserVerification({ forceFreshRun: true });
      let hostRuns = 0;
      let hostParses = 0;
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
      let hostValidates = 0;
      let lastValidate = true;
      const countedVerification = {
        ...verification,
        async parse(input: Parameters<typeof verification.parse>[0]) {
          hostParses += 1;
          return verification.parse(input);
        },
        async run(input: Parameters<NonNullable<typeof verification.run>>[0]) {
          hostRuns += 1;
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
      const second = createFactoryRuntime(runtimeOptions(secondHost, countedVerification));
      try {
        const restored = await second.snapshot({ cwd, factoryId: started.factoryId });
        expect(restored.status).toBe("archived");
        expect(restored.pendingDecision?.id).toBe("archived_restart");
        expect(restored.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
          "completed",
        );
        expect(restored.watch.tasks.find((task) => task.id === "station_checker")?.status).not.toBe(
          "completed",
        );
        expect(secondHost.creates).toEqual([]);

        await expect(
          second.command({
            cwd,
            factoryId: started.factoryId,
            command: {
              id: `stale_restart_${started.factoryId}`,
              expectedRevision: restored.revision - 1,
              kind: "accept_plan",
            },
          }),
        ).rejects.toMatchObject({ code: "stale_revision" });
        const afterStale = await second.snapshot({ cwd, factoryId: started.factoryId });
        expect(afterStale.status).toBe("archived");
        expect(afterStale.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
          "completed",
        );
        expect(secondHost.roles().filter((role) => role === "implementation")).toEqual([]);

        const restarted = await second.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            id: `restart_${started.factoryId}`,
            expectedRevision: afterStale.revision,
            kind: "accept_plan",
          },
        });
        expect(restarted.status).toBe("running");
        const delivered = await waitForSnapshot(
          second,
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
        expect(hostRuns).toBeGreaterThan(0);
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
        expect({
          makers: secondHost.roles().filter((role) => role === "implementation").length,
          checkers: secondHost.roles().filter((role) => role === "checking").length,
          checker: delivered.watch.tasks.find((task) => task.id === "station_checker")?.status,
          error: delivered.error,
          deliveryLabel: delivered.deliveryLabel,
          status: delivered.status,
        }).toEqual({
          makers: 0,
          checkers: 2,
          checker: "completed",
          error: null,
          deliveryLabel: "verified",
          status: "verified",
        });
        expect(delivered.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
          "completed",
        );
        expect(delivered.watch.tasks.find((task) => task.id === "station_checker")?.status).toBe(
          "completed",
        );
        expect(secondHost.roles().filter((role) => role === "implementation")).toEqual([]);
        expect(secondHost.roles().filter((role) => role === "checking")).toHaveLength(2);
        expect(await exists(path.join(cwd, "server.mjs"))).toBe(true);
        expect(await readFile(path.join(cwd, "server.mjs"), "utf8")).toBe(PRODUCT_SERVER);
        expect(await exists(path.join(cwd, "openwiki", "overview.md"))).toBe(true);
      } finally {
        await second.shutdown();
      }
    } finally {
      await first.shutdown();
      if (previousHome === undefined) delete process.env.OPENKALS_HOME;
      else process.env.OPENKALS_HOME = previousHome;
    }
  }, 60_000);

  test("a throwing Host browser run degrades to the environment-blocked reject instead of a failed station", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-hbv-throw-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const host = new ScriptedHost(false);
    const base = createFixtureHostBrowserVerification({ forceFreshRun: true });
    const throwing = {
      ...base,
      run: async () => {
        throw new Error("controlled host browser crash");
      },
    };
    const runtime = createFactoryRuntime(runtimeOptions(host, throwing));
    const goal = "Build a tested focus-list app";
    try {
      const started = await runtime.start({
        cwd,
        goal,
        packId: "app-maker-checker.v1",
        providerPool: [OPENCODE_MAKER, CLAUDE_CHECKER],
        defaultMakerProvider: OPENCODE_MAKER,
        defaultCheckerProvider: CLAUDE_CHECKER,
      });
      await pinIntent(cwd, started.factoryId, goal);
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_hbv_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
      const recorded = await vi.waitFor(
        async () => {
          const checkpoint = await loadNativeCheckpoint(root);
          const rawText =
            checkpoint?.tasks.find((candidate) => candidate.id === "station_checker")
              ?.lastRawText ?? "";
          if (rawText.trim()) return rawText;
          throw new Error("checker result not recorded yet");
        },
        { timeout: 20_000, interval: 200 },
      );
      expect(recorded).toContain("Bounded host browser verification was unavailable");
      expect(recorded).toContain("controlled host browser crash");
    } finally {
      if (previousHome === undefined) delete process.env.OPENKALS_HOME;
      else process.env.OPENKALS_HOME = previousHome;
      await runtime.shutdown();
    }
  }, 30_000);
});
