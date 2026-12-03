import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "../factory-runtime.server";
import { prepareFactoryWorkspace } from "../factory-prepare.server";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import { RUN_REPORT_RELATIVE } from "../projections/run-report.shared";
import { resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { loadFactory } from "../recovery/local-fs.server";
import { FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import {
  loadFactoryTemplateSnapshot,
  loadPendingFactoryTemplate,
  writePendingFactoryTemplate,
} from "../templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./approved-intent.server";
import { createFixtureHostBrowserVerification } from "./host-browser-verification.fixture";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface CheckerObservation {
  testsPassed: boolean;
  readme: boolean;
  openwiki: boolean;
  wideScreenshot: boolean;
  compactScreenshot: boolean;
}

class EvidenceAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = "{}";

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly host: EvidenceHost,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(text: string, _options: AgentSendOptions): Promise<void> {
    // Codex and Claude stations get their native `/goal` before each turn's
    // prompt. It sets the goal slot; it is not a turn.
    if (text.startsWith("/goal ")) return;
    this.snapshot.status = "running";
    this.host.prompts.push({ role: this.request.labels[FACTORY_LABEL_ROLE] ?? "", text });
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    if (role === "implementation") {
      this.host.makerAttempts += 1;
      await writeMakerArtifact(this.request.cwd, this.host.makerAttempts);
      this.lastMessage = JSON.stringify({ ok: true, attempt: this.host.makerAttempts });
      return;
    }
    if (role === "checking") {
      this.host.checkerAttempts += 1;
      const observation = await inspectMakerArtifact(this.request.cwd);
      this.host.observations.push(observation);
      if (this.host.checkerAttempts % 2 === 1) {
        this.lastMessage = JSON.stringify(HOST_BROWSER_REQUEST);
        return;
      }
      this.lastMessage = JSON.stringify({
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
    return {
      status: "idle",
      error: null,
      lastMessage: this.lastMessage,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async archive(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async refresh(): Promise<HostedAgentSnapshot> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot {
    return this.snapshot;
  }
}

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

class EvidenceHost implements AgentHost {
  makerAttempts = 0;
  checkerAttempts = 0;
  readonly observations: CheckerObservation[] = [];
  readonly prompts: Array<{ role: string; text: string }> = [];
  private nextId = 1;
  private readonly agents = new Map<string, EvidenceAgent>();

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new EvidenceAgent(id, request, this);
    this.agents.set(id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Unknown agent ${id}`);
    return agent;
  }
}

async function prepareMinimalFactory(): Promise<string> {
  const parentDir = await mkdtemp(path.join(tmpdir(), "app-maker-checker-contract-"));
  directories.push(parentDir);
  const prepared = await prepareFactoryWorkspace({
    parentDir,
    now: new Date("2026-09-06T06:30:00.000Z"),
    entropy: "077a",
    title: "Minimal app contract",
    openkals: {
      workspaces: {
        async create() {
          return { id: "wks_minimal_contract" };
        },
      },
    },
  });
  await writePendingFactoryTemplate(prepared.cwd, APP_MAKER_CHECKER_TEMPLATE);
  return prepared.cwd;
}

async function writeMakerArtifact(cwd: string, attempt: number): Promise<void> {
  await mkdir(path.join(cwd, "public"), { recursive: true });
  await mkdir(path.join(cwd, "tests"), { recursive: true });
  await mkdir(path.join(cwd, "openwiki"), { recursive: true });
  await mkdir(path.join(cwd, "test-evidence"), { recursive: true });
  await writeFile(
    path.join(cwd, "public", "index.html"),
    attempt > 1 ? PRODUCT_PAGE : PRODUCT_PAGE.replace(' data-testid="result"', ""),
  );
  await writeFile(path.join(cwd, "server.mjs"), PRODUCT_SERVER);
  await writeFile(
    path.join(cwd, "package.json"),
    `${JSON.stringify(
      {
        name: "minimal-app-contract",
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
  await writeFile(
    path.join(cwd, "openwiki", "overview.md"),
    "# Overview\n\nFocus list behavior.\n",
  );
  await writeFile(
    path.join(cwd, "openwiki", "design.md"),
    "# Design\n\nWide and compact layouts.\n",
  );
  await writeFile(
    path.join(cwd, "openwiki", "test-cases.md"),
    "# Test cases\n\nAdd a task and reload.\n",
  );
  await writeFile(
    path.join(cwd, "openwiki", "tech.md"),
    "# Technical design\n\nNode HTTP server.\n",
  );
  await writeFile(path.join(cwd, "test-evidence", "wide.png"), PNG_SIGNATURE);
  await writeFile(path.join(cwd, "test-evidence", "compact.png"), PNG_SIGNATURE);
}

async function inspectMakerArtifact(cwd: string): Promise<CheckerObservation> {
  let testsPassed = false;
  try {
    await execFileAsync("npm", ["test"], { cwd, timeout: 10_000 });
    testsPassed = true;
  } catch {
    testsPassed = false;
  }
  return {
    testsPassed,
    readme: await exists(path.join(cwd, "README.md")),
    openwiki: await exists(path.join(cwd, "openwiki", "overview.md")),
    wideScreenshot: await exists(path.join(cwd, "test-evidence", "wide.png")),
    compactScreenshot: await exists(path.join(cwd, "test-evidence", "compact.png")),
  };
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function waitForTerminalSnapshot(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
): Promise<FactorySnapshot> {
  const deadline = Date.now() + 45_000;
  let latest: FactorySnapshot | null = null;
  while (Date.now() < deadline) {
    latest = await runtime.snapshot({ cwd, factoryId });
    if (latest.deliveryLabel || latest.status === "needs_attention" || latest.status === "failed") {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!latest) throw new Error("Factory snapshot was never readable");
  return latest;
}

describe("app-maker-checker.v1 runtime contract", () => {
  test("prepare and start consume the exact two-station profile and pin it immutably", async () => {
    const cwd = await prepareMinimalFactory();
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [
        { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      ],
    });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a tested focus-list app",
        packId: "software-application.v1",
        providerPool: ["codex/gpt-5.4", "claude/opus"],
      });
      const stations = started.watch.tasks.filter((task) => task.role !== "governor");
      expect(started.mode).toBe("greenfield_product");
      expect(stations.map((station) => station.role)).toEqual(["implementation", "checking"]);
      expect(stations[1]?.dependsOn).toEqual([stations[0]?.id]);
      expect(await loadPendingFactoryTemplate(cwd)).toBeNull();

      const gitCommonDir = await resolveGitCommonDir(cwd);
      const loaded = await loadFactory(gitCommonDir, started.factoryId);
      expect(loaded.snapshot).toMatchObject({
        packId: "app-maker-checker.v1",
        assembly: { id: "app-maker-checker.v1", pack: "app-maker-checker.v1" },
        plan: { stations: [{ sourceRole: "implementation" }, { sourceRole: "checking" }] },
      });
      const pinned = await loadFactoryTemplateSnapshot({
        gitCommonDir,
        factoryId: started.factoryId,
      });
      expect(pinned?.template).toEqual(APP_MAKER_CHECKER_TEMPLATE);
      expect(pinned?.digest).toBe(loaded.snapshot?.plan?.templateOrigin?.digest);

      await writePendingFactoryTemplate(cwd, {
        ...APP_MAKER_CHECKER_TEMPLATE,
        revision: APP_MAKER_CHECKER_TEMPLATE.revision + 1,
        name: "Changed after run start",
      });
      expect(
        await loadFactoryTemplateSnapshot({ gitCommonDir, factoryId: started.factoryId }),
      ).toEqual(pinned);
    } finally {
      await runtime.shutdown();
    }
  });

  test("host verification bounces a missing semantic state and ignores claimed tiny PNG evidence", async () => {
    const cwd = await prepareMinimalFactory();
    const host = new EvidenceHost();
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-host-evidence-home-"));
    directories.push(evidenceHome);
    const previousEvidenceHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const runtime = createFactoryRuntime({
      host,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      skipLiveModes: true,
      stationTimeoutMs: 10_000,
      bindings: [
        { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      ],
      knowledge: {
        async generate() {
          return { revision: "fixture" };
        },
        async list() {
          return [];
        },
        async read() {
          return { body: "" };
        },
      },
    });
    try {
      const formed = await runtime.start({
        cwd,
        goal: "Build a tested focus-list app",
        packId: "software-application.v1",
        providerPool: ["codex/gpt-5.4", "claude/opus"],
      });
      expect(formed.pendingDecision?.id).toBe("accept_plan");
      const intent = {
        revision: 1,
        originalGoal: "Build a tested focus-list app",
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
        factoryId: formed.factoryId,
        intent,
        digest: intentContractDigest(intent),
      });
      await runtime.command({
        cwd,
        factoryId: formed.factoryId,
        command: {
          id: `cmd_accept_${formed.factoryId}`,
          expectedRevision: formed.revision,
          kind: "accept_plan",
        },
      });
      const delivered = await waitForTerminalSnapshot(runtime, cwd, formed.factoryId);

      expect(delivered.error).toBeNull();
      expect(delivered.deliveryLabel).toBe("verified");
      expect(
        delivered.watch.tasks.filter((task) => task.role !== "governor").map((task) => task.status),
      ).toEqual(["completed", "completed"]);
      expect(host.makerAttempts).toBe(1);
      expect(host.checkerAttempts).toBe(2);
      expect(host.observations).toEqual([
        {
          testsPassed: true,
          readme: true,
          openwiki: true,
          wideScreenshot: true,
          compactScreenshot: true,
        },
        {
          testsPassed: true,
          readme: true,
          openwiki: true,
          wideScreenshot: true,
          compactScreenshot: true,
        },
      ]);
      expect(host.prompts.find((prompt) => prompt.role === "checking")?.text).toMatch(/wide/i);
      expect(host.prompts.find((prompt) => prompt.role === "checking")?.text).toMatch(/compact/i);
      expect(delivered.runReport?.catchCount).toBe(0);
      expect(delivered.runReport?.chains).toEqual([
        expect.objectContaining({ verdict: "accept", bounceCount: 0, independence: "independent" }),
      ]);
      expect(delivered.receipts).toMatchObject({
        technical: true,
        runnable: true,
        dependency: true,
        knowledge: true,
        integrity: true,
      });
      expect(delivered.runnable).toMatchObject({ crashed: false, ready: true, httpStatus: 200 });
      expect(delivered.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
        status: "verified",
        path: expect.stringContaining("factory-host-evidence"),
      });
      expect(delivered.runReport?.docs?.find((item) => item.id === "readme")?.status).toBe(
        "verified",
      );
      expect(delivered.runReport?.docs?.find((item) => item.id === "wiki")?.status).toBe(
        "verified",
      );
      expect(await readFile(path.join(cwd, "tests", "app.test.js"), "utf8")).toContain(
        "app contract",
      );
      // Final sync restores only sealed product files; the Maker's claimed
      // screenshots are not product and never reach the project.
      expect(await exists(path.join(cwd, "test-evidence", "wide.png"))).toBe(false);
      expect(await exists(path.join(cwd, "test-evidence", "compact.png"))).toBe(false);
      expect(await readFile(path.join(cwd, "docs", "brief.md"), "utf8")).toContain("focus-list");
      expect(await exists(path.join(cwd, "docs", "requirements.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "plan.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "verification.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "handoff.md"))).toBe(true);
      expect(await exists(path.join(cwd, ".openfactory", "intent-contract.v1.json"))).toBe(true);
      const persistedRunReport = JSON.parse(
        await readFile(path.join(cwd, RUN_REPORT_RELATIVE), "utf8"),
      ) as FactorySnapshot["runReport"];
      expect(persistedRunReport?.visual.find((item) => item.id === "look")).toMatchObject({
        status: "verified",
        path: expect.stringContaining("factory-host-evidence"),
      });
      expect(persistedRunReport?.notVerified).not.toContain(
        "Real product look (layout, CSS, and graphics)",
      );
    } finally {
      await runtime.shutdown();
      if (previousEvidenceHome === undefined) delete process.env.OPENKALS_HOME;
      else process.env.OPENKALS_HOME = previousEvidenceHome;
    }
  }, 60_000);
});
