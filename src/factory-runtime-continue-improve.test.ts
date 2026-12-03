import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { createFixtureHostBrowserVerification } from "./execution/host-browser-verification.fixture";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { RUN_REPORT_RELATIVE, runReportRelative } from "./projections/run-report.shared";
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
const PARENT_RECEIPT = '{"accepted":"old-source-only"}\n';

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

const PRODUCT_PAGE_IMPROVED = PRODUCT_PAGE.replace(
  "document.querySelector('#save').addEventListener('click', () => {",
  `document.querySelector('#task').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') document.querySelector('#save').click();
    });
    document.querySelector('#save').addEventListener('click', () => {`,
);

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

  async send(text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    // Claude receives a separate native `/goal` command before the station
    // prompt. It is transport for the same turn, not another Checker verdict.
    if (role === "checking" && text.trimStart().startsWith("/goal ")) return;
    if (role === "implementation") {
      this.host.makerAttempts += 1;
      await writeMakerArtifact(this.request.cwd, this.host.makerAttempts > 1);
      this.lastMessage = JSON.stringify({ ok: true, attempt: this.host.makerAttempts });
      return;
    }
    if (role === "checking") {
      this.host.checkerAttempts += 1;
      this.lastMessage =
        this.host.checkerAttempts % 2 === 1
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
  makerAttempts = 0;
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
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f04-"));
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

async function writeMakerArtifact(cwd: string, improved: boolean): Promise<void> {
  await mkdir(path.join(cwd, "public"), { recursive: true });
  await mkdir(path.join(cwd, "tests"), { recursive: true });
  await mkdir(path.join(cwd, "openwiki"), { recursive: true });
  await mkdir(path.join(cwd, "test-evidence"), { recursive: true });
  await writeFile(
    path.join(cwd, "public", "index.html"),
    improved ? PRODUCT_PAGE_IMPROVED : PRODUCT_PAGE,
  );
  await writeFile(path.join(cwd, "server.mjs"), PRODUCT_SERVER);
  await writeFile(
    path.join(cwd, "package.json"),
    `${JSON.stringify(
      {
        name: "f04-continue-improve",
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
    improved
      ? "# Focus list\n\nRun with `npm start`. Press Enter to add a task. Test with `npm test`.\n"
      : "# Focus list\n\nRun with `npm start`. Test with `npm test`.\n",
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
  timeoutMs = 45_000,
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

describe("Continue improving an old Factory", () => {
  test("completes a keyboard improvement without overwriting parent receipts, capture, or report", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-f04-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const host = new ScriptedHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge,
      skipLiveModes: true,
      stationTimeoutMs: 20_000,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      bindings: [...OPENCODE_CLAUDE_BINDINGS],
    });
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
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const parent = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "verified" || snapshot.status === "needs_attention",
      );
      expect({
        status: parent.status,
        error: parent.error,
        deliveryLabel: parent.deliveryLabel,
        makers: host.roles().filter((role) => role === "implementation").length,
      }).toEqual({
        status: "verified",
        error: null,
        deliveryLabel: "verified",
        makers: 1,
      });

      const captureFile = JSON.parse(
        await readFile(path.join(cwd, ".openfactory", "module-captures.json"), "utf8"),
      ) as { $productCapture?: { stationId?: string; commit?: string; digest?: string } };
      const parentCommit = captureFile.$productCapture?.commit ?? "";
      expect(parentCommit).toMatch(/^[a-f0-9]{40}$/);
      await expect(
        execFileAsync("git", ["show", `${parentCommit}:public/index.html`], { cwd }),
      ).resolves.toMatchObject({ stdout: PRODUCT_PAGE });
      const parentReport = JSON.parse(await readFile(path.join(cwd, RUN_REPORT_RELATIVE), "utf8"));
      const gitCommonDir = await resolveGitCommonDir(cwd);
      const parentReceiptPath = path.join(
        factoryRoot(gitCommonDir, started.factoryId),
        "receipts",
        "old.json",
      );
      await mkdir(path.dirname(parentReceiptPath), { recursive: true });
      await writeFile(parentReceiptPath, PARENT_RECEIPT);

      const continueCommand = {
        id: `continue_${started.factoryId}`,
        expectedRevision: parent.revision,
        kind: "continue_improving" as const,
      };
      const linked = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: continueCommand,
      });
      expect(linked.factoryId).not.toBe(started.factoryId);
      expect(linked.linkedFromFactoryId).toBe(started.factoryId);
      expect(linked.status).toBe("forming");
      expect(linked.pendingDecision?.id).toBe("accept_plan");
      expect(linked.goal).toBe(goal);
      expect(await readFile(parentReceiptPath, "utf8")).toBe(PARENT_RECEIPT);
      await expect(
        readFile(path.join(factoryRoot(gitCommonDir, linked.factoryId), "receipts", "old.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        execFileAsync("git", ["show", `${parentCommit}:public/index.html`], { cwd }),
      ).resolves.toMatchObject({ stdout: PRODUCT_PAGE });

      await expect(
        runtime.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            ...continueCommand,
            expectedRevision: parent.revision - 1,
            id: "stale_continue",
          },
        }),
      ).rejects.toMatchObject({ code: "stale_revision" });
      const retried = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: continueCommand,
      });
      expect(retried.factoryId).toBe(linked.factoryId);

      await runtime.command({
        cwd,
        factoryId: linked.factoryId,
        command: {
          id: `accept_${linked.factoryId}`,
          expectedRevision: linked.revision,
          kind: "accept_plan",
        },
      });
      const child = await waitForSnapshot(
        runtime,
        cwd,
        linked.factoryId,
        (snapshot) =>
          Boolean(snapshot.deliveryLabel) ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "failed" ||
          snapshot.status === "verified",
      );
      expect({
        status: child.status,
        error: child.error,
        deliveryLabel: child.deliveryLabel,
        makers: host.roles().filter((role) => role === "implementation").length,
      }).toEqual({
        status: "verified",
        error: null,
        deliveryLabel: "verified",
        makers: 2,
      });

      const parentAfter = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(parentAfter.status).toBe("verified");
      expect(parentAfter.deliveryLabel).toBe("verified");
      expect(parentAfter.error).toBeNull();
      expect(parentAfter.runReport).toEqual(parentReport);
      expect(
        JSON.parse(await readFile(path.join(cwd, runReportRelative(started.factoryId)), "utf8")),
      ).toEqual(parentReport);
      expect(await readFile(parentReceiptPath, "utf8")).toBe(PARENT_RECEIPT);
      await expect(
        execFileAsync("git", ["show", `${parentCommit}:public/index.html`], { cwd }),
      ).resolves.toMatchObject({ stdout: PRODUCT_PAGE });
      expect(await readFile(path.join(cwd, "public", "index.html"), "utf8")).toBe(
        PRODUCT_PAGE_IMPROVED,
      );
      expect(await exists(path.join(cwd, "server.mjs"))).toBe(true);
    } finally {
      await runtime.shutdown();
      if (previousHome === undefined) delete process.env.OPENKALS_HOME;
      else process.env.OPENKALS_HOME = previousHome;
    }
  }, 90_000);
});
