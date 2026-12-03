import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { openKalsApi } from "@openkals/client";
import { createFactoryRuntime } from "./factory-runtime.server";
import type { FactoryLaunchInput, FactoryLaunchOptions } from "./factory-launch.server";
import { pinApprovedIntent } from "./execution/approved-intent.server";
import { createFixtureHostBrowserVerification } from "./execution/host-browser-verification.fixture";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "./execution/host-browser-verification.shared";
import { defaultRolePromptConfiguration } from "./role-prompts/defaults.shared";
import type { RolePromptSnapshot } from "./role-prompts/contracts.shared";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { loadFactory } from "./recovery/local-fs.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { applyRolePromptsToTemplate } from "./templates/role-prompts.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { resolvedPackIdForTemplate } from "./templates/validate.shared";
import { fileFactoryIntakePersistence } from "./intake/persistence.server";
import { createFactoryIntakeService } from "./intake/service.server";
import type { FactoryIntakeState } from "./intake/contracts.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const hostApi = {} as openKalsApi;

const OPENCODE_MAKER = "opencode/opencode/big-pickle";
const CLAUDE_CHECKER = "claude/claude-opus-5";
const BINDINGS = [
  { provider: OPENCODE_MAKER, independenceClass: "opencode-agent", healthy: true },
  { provider: CLAUDE_CHECKER, independenceClass: "anthropic-claude", healthy: true },
] as const;

const READY_TEAM = {
  schemaVersion: 1 as const,
  status: "ready" as const,
  openQuestions: [] as [],
  rationale: "A small team covers the core journey and its independent check.",
  makers: [
    { id: "journey", name: "Journey Maker", responsibility: "Build the approved user journey." },
  ],
  checkers: [
    {
      id: "checker",
      name: "Journey Checker",
      responsibility: "Run the approved checks independently.",
    },
  ],
  intent: {
    revision: 1,
    originalGoal: "Build a tested focus-list app",
    outcomes: [
      {
        id: "working_app",
        statement: "The app starts and serves its primary page.",
        observableEvidence: "A successful local browser check and runnable receipt.",
      },
    ],
  },
};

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
  blocking: [HOST_BROWSER_PHASE_1_BLOCKER],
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

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.host.messages.push({ role: this.request.labels[FACTORY_LABEL_ROLE] ?? "", text: _text });
    // Native /goal is an out-of-band objective update, not another worker turn.
    if (_text.startsWith("/goal ")) return;
    this.snapshot.status = "running";
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    if (role === "implementation") {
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
  readonly messages: Array<{ role: string; text: string }> = [];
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

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f01-intake-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await mkdir(path.join(cwd, "openwiki"), { recursive: true });
  await writeFile(path.join(cwd, "openwiki", "overview.md"), "# Overview\n\nFocus list.\n");
  await writeFile(path.join(cwd, "openwiki", "design.md"), "# Design\n\nWide and compact.\n");
  await writeFile(path.join(cwd, "openwiki", "test-cases.md"), "# Test cases\n\nAdd a task.\n");
  await writeFile(path.join(cwd, "openwiki", "tech.md"), "# Technical design\n\nNode HTTP.\n");
  await execFileAsync("git", ["add", "README.md", "openwiki"], { cwd });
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
  await mkdir(path.join(cwd, "test-evidence"), { recursive: true });
  await writeFile(path.join(cwd, "public", "index.html"), PRODUCT_PAGE);
  await writeFile(path.join(cwd, "server.mjs"), PRODUCT_SERVER);
  await writeFile(
    path.join(cwd, "package.json"),
    `${JSON.stringify(
      {
        name: "f01-intake-checker",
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
    `Factory did not reach the expected station (status=${latest?.status ?? "none"} error=${latest?.error ?? "none"})`,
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

function requirementsState(value: FactoryIntakeState | null | undefined) {
  if (!value || value.schemaVersion !== 2) throw new Error("Expected requirements intake state");
  return value;
}

describe("Intake to independent Checker", () => {
  test("choosing a catalog template instead of the recommended team starts Maker then Checker and verifies", async () => {
    const cwd = await gitRepo();
    const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-f01-home-"));
    directories.push(evidenceHome);
    const previousHome = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = evidenceHome;
    const agentHost = new ScriptedHost();
    const runtime = createFactoryRuntime({
      host: agentHost,
      knowledge,
      skipLiveModes: true,
      stationTimeoutMs: 20_000,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      bindings: [...BINDINGS],
    });
    const launchedTemplates: string[] = [];
    const roleConfiguration: RolePromptSnapshot = {
      schemaVersion: 1,
      revision: 9,
      profiles: defaultRolePromptConfiguration().profiles.map((p) => ({
        ...p,
        inspiration: "",
        prompt: `Frozen commissioning guidance for ${p.role}.`,
      })),
    };
    const intake = createFactoryIntakeService({
      captureRolePrompts: async () => structuredClone(roleConfiguration),
      persistence: fileFactoryIntakePersistence,
      prepareProject: async () => ({ workspaceId: "wks_intake", cwd, name: "Focus list" }),
      createPlanner: async () => ({ id: "agent_intake_planner" }) as never,
      plannerStatus: async () => "idle",
      independentReviewAvailable: async () => true,
      templateStore: {
        async get(id) {
          return id === APP_MAKER_CHECKER_TEMPLATE.id ? APP_MAKER_CHECKER_TEMPLATE : null;
        },
      },
      validateTemplate: async () => ({
        valid: true,
        runnable: true,
        resolvedPackId: "app-maker-checker.v1",
        issues: [],
      }),
      launcher: {
        async launch(
          input: FactoryLaunchInput,
          _openkals: openKalsApi,
          options?: FactoryLaunchOptions,
        ) {
          launchedTemplates.push(input.template.id);
          if (!options?.gamePlanSource)
            throw new Error("Approved Game Plan source was not commissioned");
          expect(await readFile(path.join(cwd, options.gamePlanSource.documentPath), "utf8")).toBe(
            input.goal,
          );
          await writePendingFactoryTemplate(cwd, input.template);
          const packId = resolvedPackIdForTemplate(input.template);
          if (packId !== "app-maker-checker.v1") {
            throw new Error(`Expected Simple app pack, got ${packId ?? "none"}`);
          }
          const started = await runtime.start({
            gamePlanSource: options.gamePlanSource,
            cwd,
            goal: input.goal,
            packId,
            providerPool: [OPENCODE_MAKER, CLAUDE_CHECKER],
            defaultMakerProvider: OPENCODE_MAKER,
            defaultCheckerProvider: CLAUDE_CHECKER,
          });
          if (options?.approvedIntent) {
            await pinApprovedIntent({
              cwd,
              factoryId: started.factoryId,
              intent: options.approvedIntent.intent,
              digest: options.approvedIntent.digest,
            });
          }
          const accepted = await runtime.command({
            cwd,
            factoryId: started.factoryId,
            command: {
              id: `accept_${started.factoryId}`,
              expectedRevision: started.revision,
              kind: "accept_plan",
            },
          });
          return {
            ok: true,
            code: null,
            message: null,
            workspaceId: "wks_intake",
            cwd,
            name: "Focus list",
            snapshot: accepted,
          };
        },
      },
    });
    try {
      const prepared = await intake.prepare(
        {
          requestId: "f01-intake-prepare",
          title: "Focus list",
          project: { kind: "new", name: "focus-list", parentDirectory: cwd },
        },
        hostApi,
      );
      expect(prepared.ok).toBe(true);
      const preparedState = requirementsState(prepared.intake);
      await writeFile(
        path.join(cwd, preparedState.briefPath),
        `# Factory brief

## Outcome

Build a tested focus-list app.

## Acceptance criteria

The app starts and serves its primary page. A successful local browser check and runnable receipt.
`,
      );
      await writeFile(
        path.join(cwd, preparedState.recommendationPath),
        `${JSON.stringify(READY_TEAM)}\n`,
      );
      const reviewed = await intake.review(cwd, preparedState.id, hostApi);
      expect(reviewed.ok, reviewed.message ?? "review failed").toBe(true);
      const reviewedState = requirementsState(reviewed.intake);
      expect(reviewedState.review?.templateSource).toEqual({ kind: "recommended" });
      expect(reviewedState.review?.template.id).not.toBe(APP_MAKER_CHECKER_TEMPLATE.id);

      const selected = await intake.selectTemplate(
        {
          requestId: "f01-select-simple-app",
          cwd,
          intakeId: reviewedState.id,
          expectedRevision: reviewedState.revision,
          selection: { kind: "catalog", template: APP_MAKER_CHECKER_TEMPLATE },
        },
        hostApi,
      );
      expect(selected.ok, selected.message ?? "template select failed").toBe(true);
      const selectedState = requirementsState(selected.intake);
      expect(selectedState.review?.template).toEqual(
        applyRolePromptsToTemplate(APP_MAKER_CHECKER_TEMPLATE, selectedState.rolePromptSnapshot!),
      );
      roleConfiguration.profiles.forEach((p) => {
        p.prompt = `Changed after review for ${p.role}.`;
      });
      expect(selectedState.review?.templateSource).toEqual({
        kind: "catalog",
        templateId: APP_MAKER_CHECKER_TEMPLATE.id,
        revision: APP_MAKER_CHECKER_TEMPLATE.revision,
      });

      expect(await exists(path.join(cwd, "docs/brief.md"))).toBe(false);
      await mkdir(path.join(cwd, "docs"), { recursive: true });
      await writeFile(
        path.join(cwd, "docs/brief.md"),
        "# Author brief\nPreserve the repository document.\n",
      );
      const started = await intake.approve(
        {
          schemaVersion: 2,
          cwd,
          intakeId: selectedState.id,
          expectedRevision: selectedState.revision,
          briefDigest: selectedState.review!.briefDigest,
          recommendationDigest: selectedState.review!.recommendationDigest,
          templateDigest: selectedState.review!.templateDigest,
        },
        hostApi,
      );
      expect(started.ok, started.message ?? "approve failed").toBe(true);
      expect(launchedTemplates).toEqual([APP_MAKER_CHECKER_TEMPLATE.id]);
      const factoryId = started.snapshot?.factoryId;
      if (!factoryId) {
        throw new Error("Intake launch did not return a Factory id");
      }

      const delivered = await waitForSnapshot(
        runtime,
        cwd,
        factoryId,
        (snapshot) =>
          Boolean(snapshot.deliveryLabel) ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "failed" ||
          snapshot.status === "verified",
      );
      expect({
        status: delivered.status,
        error: delivered.error,
        deliveryLabel: delivered.deliveryLabel,
        makers: agentHost.roles().filter((role) => role === "implementation").length,
        checkers: agentHost.roles().filter((role) => role === "checking").length,
        makerProviders: agentHost.providersFor("implementation"),
        checkerProviders: agentHost.providersFor("checking"),
      }).toEqual({
        status: "verified",
        error: null,
        deliveryLabel: "verified",
        makers: 1,
        checkers: 2,
        makerProviders: [OPENCODE_MAKER],
        checkerProviders: [CLAUDE_CHECKER, CLAUDE_CHECKER],
      });
      // Delivered: no station is left idle holding a provider process.
      const settleDeadline = Date.now() + 5_000;
      while (
        (await agentHost.list()).some((agent) => agent.status !== "closed") &&
        Date.now() < settleDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect((await agentHost.list()).map((agent) => agent.status)).not.toContain("idle");

      const gitCommonDir = await resolveGitCommonDir(cwd);
      for (const role of ["implementation", "checking"]) {
        const messages = agentHost.messages.filter(
          (m) => m.role === role && !m.text.startsWith("/goal "),
        );
        expect(
          messages.some((m) => m.text.includes(`Frozen commissioning guidance for ${role}.`)),
        ).toBe(true);
        expect(messages.some((m) => m.text.includes("Changed after review"))).toBe(false);
        expect(
          messages
            .filter((m) => !m.text.startsWith("/goal "))
            .some((m) => m.text.includes("Factory goal:")),
        ).toBe(true);
      }
      const checkingGoals = agentHost.messages.filter(
        (m) => m.role === "checking" && m.text.startsWith("/goal "),
      );
      expect(checkingGoals).toHaveLength(2);
      expect(checkingGoals[0]?.text).toMatch(/^\/goal Check goal: Complete the Phase 1 review/);
      expect(checkingGoals[0]?.text).toContain(
        "Either result completes the review; the product does not have to pass.",
      );
      expect(checkingGoals[1]?.text).toMatch(/^\/goal Check goal: Complete the Phase 2 review/);
      expect(checkingGoals[1]?.text).toContain(
        "A justified rejection completes the review even when the Host receipt failed",
      );
      for (const nativeGoal of checkingGoals) {
        expect(nativeGoal.text).not.toContain("Frozen commissioning guidance");
        expect(nativeGoal.text).not.toContain("Changed after review");
        expect(nativeGoal.text).not.toContain("Tick the ## Checklist");
        expect(nativeGoal.text).not.toContain("Build slice");
      }
      const loaded = await loadFactory(gitCommonDir, factoryId);
      const sourcePath = `docs/factory-game-plan-${selectedState.id}.md`;
      expect(loaded.snapshot?.plan?.gamePlanSource).toMatchObject({
        documentPath: sourcePath,
        approvedBriefDigest: selectedState.review!.briefDigest,
      });
      expect(await readFile(path.join(cwd, "docs/brief.md"), "utf8")).toBe(
        "# Author brief\nPreserve the repository document.\n",
      );
      expect(await readFile(path.join(cwd, sourcePath), "utf8")).toBe(
        selectedState.review!.briefText,
      );
      for (const role of ["implementation", "checking"]) {
        expect(
          agentHost.messages
            .filter((message) => message.role === role && !message.text.startsWith("/goal "))
            .some((message) => message.text.includes(sourcePath)),
        ).toBe(true);
      }
      const checkingPrompts = agentHost.messages.filter(
        (message) => message.role === "checking" && !message.text.startsWith("/goal "),
      );
      expect(checkingPrompts).toHaveLength(2);
      for (const prompt of checkingPrompts) {
        expect(prompt.text).toContain("Frozen commissioning guidance for checking.");
        expect(prompt.text).toContain(`Factory goal: ${selectedState.review!.briefText.trim()}`);
        expect(prompt.text).toContain(sourcePath);
        expect(prompt.text).toContain("not new scope or authority");
      }
      // Native goals guard review completion; the regular prompt carries commissioning context.
      for (const nativeGoal of checkingGoals) {
        expect(nativeGoal.text).not.toContain(selectedState.review!.briefText.trim());
        expect(nativeGoal.text).not.toContain(sourcePath);
        expect(nativeGoal.text).not.toContain("not new scope or authority");
      }
      expect(loaded.snapshot).toMatchObject({
        packId: "app-maker-checker.v1",
        assembly: { id: "app-maker-checker.v1", pack: "app-maker-checker.v1" },
      });
      expect(await exists(path.join(cwd, "server.mjs"))).toBe(true);
      expect(
        await exists(path.join(factoryRoot(gitCommonDir, factoryId), "engine-checkpoint.json")),
      ).toBe(true);
      expect(await exists(path.join(cwd, "docs", "brief.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "requirements.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "plan.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "verification.md"))).toBe(true);
      expect(await exists(path.join(cwd, "docs", "handoff.md"))).toBe(true);
      expect(await exists(path.join(cwd, "openwiki", "overview.md"))).toBe(true);
      expect(await readFile(path.join(cwd, "openwiki", "overview.md"), "utf8")).toContain(
        "Focus list",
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
