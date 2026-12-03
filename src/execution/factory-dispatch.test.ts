import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { appMakerCheckerPreset } from "../assemblies/presets.shared";
import type { FactoryPlan } from "../contracts.shared";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "../engine/native-checkpoint-io.server";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";
import { startDispatch } from "../factory-dispatch.server";
import { createFactoryRuntime, type FactoryRuntime } from "../factory-runtime.server";
import type { FactoryService } from "../factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import { loadFloorOverlay } from "../projections/floor-overlay-io.server";
import { createOpenWikiProvider } from "../knowledge/openwiki.server";
import { factoryRoot } from "../recovery/git-common-dir.server";
import type { LedgerSnapshot } from "../recovery/ledger-state.shared";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { prepareOwnedReviewWorkspace } from "../recovery/owned-review-workspace.server";
import {
  intentContractDigest,
  loadApprovedIntent,
  pinApprovedIntent,
} from "./approved-intent.server";
import { createFixtureHostBrowserVerification } from "./host-browser-verification.fixture";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
let previousEvidenceHome: string | undefined;
const fixtureCli = fileURLToPath(new URL("../fixtures/openwiki-cli.mjs", import.meta.url));
const PRODUCT_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Inbox</title>
<style>
  body { margin: 0; font-family: Georgia, serif; background: #111; color: #f4f0e6; }
  header { padding: 48px; }
  main { padding: 32px; max-width: 40rem; }
  label, input, button { font: inherit; display: block; margin-top: 12px; }
  button { background: #e8c07a; color: #111; border: 0; padding: 12px 20px; }
</style>
</head>
<body>
<header>
<svg width="640" height="200" viewBox="0 0 640 200" role="img" aria-label="Notebook on a desk">
  <rect width="640" height="200" fill="#1c1914"/>
  <rect x="48" y="40" width="200" height="120" fill="#e8c07a"/>
</svg>
</header>
<main>
<label>Title <input name="title" placeholder="Add a note"></label>
<button type="submit">Save</button>
</main>
</body>
</html>`;
const PLAIN_SERVER = `import http from "node:http";
const port = Number(process.env.PORT ?? "0");
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.url === "/") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
const PRODUCT_SERVER = `import http from "node:http";
const page = ${JSON.stringify(PRODUCT_PAGE)};
const port = Number(process.env.PORT ?? "0");
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.url === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
const FIXTURE_HOST_BROWSER_REQUEST = {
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
        id: "primary_page_wide",
        outcomeId: "working_app",
        title: "Inspect the primary page",
        viewport: "wide",
        steps: [
          {
            action: "expect_text",
            target: { by: "role", role: "button", name: "Save" },
            contains: "Save",
          },
        ],
      },
      {
        id: "primary_page_compact",
        outcomeId: "working_app",
        title: "Inspect the primary page on a compact viewport",
        viewport: "compact",
        steps: [
          {
            action: "expect_text",
            target: { by: "role", role: "button", name: "Save" },
            contains: "Save",
          },
        ],
      },
    ],
  },
};

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          await rm(directory, { recursive: true, force: true });
          return;
        } catch (error) {
          if (attempt === 7) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
    }),
  );
  if (previousEvidenceHome === undefined) delete process.env.OPENKALS_HOME;
  else process.env.OPENKALS_HOME = previousEvidenceHome;
});

beforeEach(async () => {
  previousEvidenceHome = process.env.OPENKALS_HOME;
  const evidenceHome = await mkdtemp(path.join(tmpdir(), "factory-host-evidence-home-"));
  directories.push(evidenceHome);
  process.env.OPENKALS_HOME = evidenceHome;
});

function createTestRuntime(
  options: Parameters<typeof createFactoryRuntime>[0] = {},
): ReturnType<typeof createFactoryRuntime> {
  return createFactoryRuntime({
    ...options,
    hostBrowserVerification:
      options.hostBrowserVerification ?? createFixtureHostBrowserVerification(),
  });
}

class WritingAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = '{"ok":true}';
  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly checkerResponse: () => string,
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
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    if (role === "discovery") {
      this.lastMessage = JSON.stringify({
        revision: 1,
        originalGoal: "Add a scoped health-page change as a review-ready branch",
        outcomes: [
          {
            id: "health_page",
            statement: "The health page remains available for review.",
            observableEvidence: "The scoped health page responds over the local server.",
          },
        ],
      });
    } else if (role === "approach") {
      this.lastMessage = JSON.stringify({
        revision: 1,
        summary: "Keep the health-page change scoped.",
      });
    } else if (role === "design") {
      this.lastMessage = JSON.stringify({
        primaryJourney: "Review the scoped health-page change.",
        exercised: true,
      });
      await mkdir(path.join(this.request.cwd, "docs"), { recursive: true });
      await writeFile(
        path.join(this.request.cwd, "docs", "design.md"),
        "# Design\n\nPreserve the existing app identity while exposing the scoped health page.\n",
      );
    } else if (role === "approachReview" || role === "architectureReview") {
      this.lastMessage = '{"verdict":"accept","blocking":[]}';
    } else if (role === "checking") {
      this.lastMessage = this.checkerResponse();
    }
    if (role === "implementation" || role === "integration") {
      await mkdir(path.join(this.request.cwd, "public"), { recursive: true });
      await writeFile(path.join(this.request.cwd, "public", "index.html"), PRODUCT_PAGE);
      await writeFile(path.join(this.request.cwd, "server.mjs"), PRODUCT_SERVER);
    }
    this.snapshot.status = "running";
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
  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }
  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class WritingHost implements AgentHost {
  private nextId = 1;
  private checkerTurns = 0;
  private readonly agents = new Map<string, WritingAgent>();
  constructor(
    private readonly hostVerificationRequests = true,
    private readonly onCreate?: (request: AgentCreateRequest) => Promise<void>,
  ) {}
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    await this.onCreate?.(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new WritingAgent(id, request, () => this.checkerResponse());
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

  private checkerResponse(): string {
    if (!this.hostVerificationRequests || this.checkerTurns++ > 0) {
      return '{"verdict":"accept","blocking":[]}';
    }
    return JSON.stringify(FIXTURE_HOST_BROWSER_REQUEST);
  }
}

class PausingAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private waiters: Array<(result: AgentTurnResult) => void> = [];
  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    readonly host: PausingHost,
  ) {
    this.snapshot = {
      id,
      status: "running",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }
  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
  }
  async waitForFinish(): Promise<AgentTurnResult> {
    if (this.request.labels[FACTORY_LABEL_ROLE] === "governor") {
      this.snapshot.status = "idle";
      return { status: "idle", error: null, lastMessage: '{"ok":true}', usage: null };
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
  async cancel(): Promise<void> {
    this.host.cancels.push(this.id);
    this.snapshot.status = "idle";
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) {
      waiter({ status: "error", error: "aborted", lastMessage: null, usage: null });
    }
  }
  async archive(): Promise<void> {
    this.host.archives.push(this.id);
    this.snapshot.status = "closed";
  }
  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }
  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class GatedHost extends WritingHost {
  allow = false;

  override async create(request: AgentCreateRequest): Promise<HostedAgent> {
    if (request.labels[FACTORY_LABEL_ROLE] === "governor" || this.allow) {
      return super.create(request);
    }
    throw new Error("unavailable");
  }
}

class SlowGovernorHost extends WritingHost {
  private fail!: (error: Error) => void;
  private readonly blocked = new Promise<void>((_resolve, reject) => {
    this.fail = reject;
  });

  constructor() {
    super();
    void this.blocked.catch(() => undefined);
  }

  close(): void {
    this.fail(new Error("Governor spawn canceled"));
  }

  override async create(request: AgentCreateRequest): Promise<HostedAgent> {
    if (request.labels[FACTORY_LABEL_ROLE] === "governor") {
      await this.blocked;
    }
    return super.create(request);
  }
}

class PausingHost implements AgentHost {
  cancels: string[] = [];
  archives: string[] = [];
  private nextId = 1;
  private readonly agents = new Map<string, PausingAgent>();
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new PausingAgent(id, request, this);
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
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-dispatch-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    {
      cwd,
    },
  );
  return cwd;
}

async function existingAppRepo(): Promise<string> {
  const cwd = await gitRepo();
  await writeFile(path.join(cwd, "server.mjs"), PLAIN_SERVER);
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({ name: "app", scripts: { start: "node server.mjs" } }),
  );
  await execFileAsync("git", ["add", "server.mjs", "package.json"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "app"],
    {
      cwd,
    },
  );
  return cwd;
}

async function waitForSnapshot(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
  isDone: (snapshot: FactorySnapshot) => boolean,
  timeoutMs = 45_000,
  workspaceId?: string,
): Promise<FactorySnapshot> {
  const deadline = Date.now() + timeoutMs;
  let snapshot: FactorySnapshot | null = null;
  while (Date.now() < deadline) {
    try {
      snapshot = await runtime.snapshot({ cwd, factoryId, workspaceId });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    if (isDone(snapshot)) {
      return snapshot;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!snapshot) {
    throw new Error("Factory snapshot never became readable");
  }
  return snapshot;
}

async function startAndApprove(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  goal: string,
  packId: string,
  providers: Pick<
    Parameters<FactoryRuntime["start"]>[0],
    "providerPool" | "defaultMakerProvider"
  > = {},
): Promise<FactorySnapshot> {
  const started = await runtime.start({ cwd, goal, packId, ...providers });
  expect(started.pendingDecision?.id).toBe("accept_plan");
  expect(started.receipts?.runnable).not.toBe(true);
  if (started.runnable) {
    expect(started.runnable.ready).toBe(false);
    expect(started.runnable.httpStatus).toBeNull();
  }
  if (packId === "software-application.v1") {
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
      factoryId: started.factoryId,
      intent,
      digest: intentContractDigest(intent),
    });
  }
  return runtime.command({
    cwd,
    factoryId: started.factoryId,
    command: {
      id: `cmd_accept_plan_${started.factoryId}`,
      expectedRevision: started.revision,
      kind: "accept_plan",
    },
  });
}

describe("Factory dispatch", () => {
  test("a legacy Simple app restore preserves files and requires a new reviewed-intent run", async () => {
    const cwd = await gitRepo();
    const factoryId = "factory_restorecapture";
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const assembly = appMakerCheckerPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: {
        codex: "openai-codex",
        claude: "anthropic-claude",
      },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan: FactoryPlan = {
      revision: 1,
      stations: [
        {
          stationId: "station_maker",
          role: "implementation",
          sourceRole: "implementation",
          name: "Maker",
          skillId: "app-maker",
          authority: "write",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "required",
          parallelizable: false,
          reviewsOutput: null,
          dependsOn: [],
        },
        {
          stationId: "station_checker",
          role: "checking",
          sourceRole: "checking",
          name: "Checker",
          skillId: "app-checker",
          authority: "verify",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
          providerPin: "required",
          parallelizable: false,
          reviewsOutput: "implementation",
          dependsOn: ["station_maker"],
        },
      ],
      resolvedAssurance: "independent",
    };
    const artifactCommit = (
      await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })
    ).stdout.trim();
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "module-captures.json"),
      `${JSON.stringify({
        $productCapture: {
          stationId: "station_maker",
          commit: artifactCommit,
          digest: artifactCommit,
        },
        station_maker: { commit: artifactCommit, digest: artifactCommit },
      })}\n`,
    );
    const gitCommonDir = path.join(cwd, ".git");
    persistNativeCheckpointSync(factoryRoot(gitCommonDir, factoryId), {
      factoryId,
      epoch: 1,
      revision: 4,
      assembly,
      plan,
      goal: "Build and verify a small app",
      cwd,
      tasks: plan.stations.map((station) => ({
        id: station.stationId,
        role: station.role,
        sourceRole: station.sourceRole,
        name: station.name,
        skillId: station.skillId,
        provider: station.provider,
        providerPin: station.providerPin,
        authority: station.authority,
        parallelizable: station.parallelizable,
        dependsOn: station.dependsOn ?? [],
        status: "completed" as const,
        generation: 1,
        attempts: 1,
        lastRawText: "{}",
      })),
      commandIds: [],
      engineFacts: ["accepted", "queued", "started", "completed"],
      stallCycles: 0,
    });
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId,
      epoch: 1,
      sequence: 1,
      revision: 1,
      status: "running",
      goal: "Build and verify a small app",
      cwd,
      gitCommonDir,
      packId: pack.pack.id,
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: [],
      sourceWorkspaceId: null,
      executionWorkspaceId: null,
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const statuses: Array<{ status: string; reason: string }> = [];
    const service = {
      async ledger() {
        return ledger;
      },
      async updateStatus(_factoryId: string, status: string, reason: string) {
        statuses.push({ status, reason });
        return {} as FactorySnapshot;
      },
    } as unknown as FactoryService;

    const restored = await startDispatch({
      service,
      factoryId,
      cwd,
      host: new PausingHost(),
      pack,
      skipLiveModes: true,
      restore: true,
    });

    expect("handle" in restored).toBe(false);
    expect(restored.overlay.pendingDecision?.id).toBe("legacy_intent_review");
    expect(restored.overlay.pendingDecision?.options.map((option) => option.id)).toEqual([
      "review_legacy_intent",
      "stop",
    ]);
    expect(restored.overlay.error).toContain("cannot invent a past approval");
    expect(statuses).toContainEqual({
      status: "needs_attention",
      reason: "approved_intent_required",
    });
    await expect(
      readFile(path.join(cwd, ".openfactory", "module-captures.json")),
    ).resolves.toBeDefined();
  });

  test("review_legacy_intent opens a linked review without inventing the parent approval", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({ skipLiveModes: true });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Keep the saved Astro app running.",
        packId: "app-maker-checker.v1",
      });
      expect(await loadApprovedIntent({ cwd, factoryId: started.factoryId })).toBeNull();
      const linked = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: "cmd_review_legacy",
          expectedRevision: started.revision,
          kind: "review_legacy_intent",
        },
      });
      expect(linked.factoryId).not.toBe(started.factoryId);
      expect(linked.pendingDecision?.id).toBe("accept_plan");
      expect(linked.pendingDecision?.question).toBe("Review this continuation");
      expect(await loadApprovedIntent({ cwd, factoryId: started.factoryId })).toBeNull();
      expect(await loadApprovedIntent({ cwd, factoryId: linked.factoryId })).toBeNull();
    } finally {
      await runtime.shutdown();
    }
  });

  test("start forms a roster and waits for approve before any station runs", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({
      host: new WritingHost(),
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await runtime.start({
      cwd,
      goal: "Build a small HTTP app that starts without crashing",
      packId: "software-application.v1",
    });
    expect(started.pendingDecision?.id).toBe("accept_plan");
    expect(started.watch.tasks.length).toBeGreaterThan(0);
    expect(started.runnable).toBeNull();
    expect(started.deliveryLabel).toBeNull();
    await runtime.shutdown();
  });

  test("engine plus proveWorkingApp can verify a crash-free HTTP app", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({
      host: new WritingHost(),
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    expect(started.factoryId).toMatch(/^factory_/);
    const deadline = Date.now() + 45_000;
    let snapshot = started;
    while (Date.now() < deadline) {
      snapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      if (
        snapshot.deliveryLabel ||
        snapshot.status === "needs_attention" ||
        snapshot.status === "failed"
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(snapshot.error).toBeNull();
    expect(snapshot.runnable?.crashed).toBe(false);
    expect(snapshot.runnable?.ready).toBe(true);
    expect(snapshot.deliveryLabel).toBe("verified");
    expect(snapshot.runReport?.chains.length).toBeGreaterThan(0);
    expect(snapshot.runReport?.visual.length).toBe(5);
    expect(snapshot.runReport?.visual.some((item) => item.id === "shot")).toBe(true);
    expect(snapshot.runReport?.runSteps[0]).toMatch(/^cd /);
    expect(snapshot.runReport?.visual[0]?.status).toBe("verified");
    await expect(runtime.reloadGuard()).resolves.toEqual({ ok: true, message: null });
    const continued = await runtime.command({
      cwd,
      factoryId: snapshot.factoryId,
      command: {
        id: `cmd_continue_${snapshot.factoryId}`,
        expectedRevision: snapshot.revision,
        kind: "continue_improving",
      },
    });
    expect(continued.factoryId).not.toBe(snapshot.factoryId);
    expect(continued.linkedFromFactoryId).toBe(snapshot.factoryId);
    expect(continued.goal).toBe(snapshot.goal);
    expect(continued.status).toBe("forming");
    expect(continued.pendingDecision?.id).toBe("accept_plan");
    expect(continued.receipts?.integrity).not.toBe(true);
    expect(continued.runReport).toBeUndefined();
    await runtime.shutdown();
  }, 60_000);

  test("accept_plan returns while Governor is still spawning", async () => {
    const cwd = await gitRepo();
    const host = new SlowGovernorHost();
    const runtime = createTestRuntime({
      host,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app that starts without crashing",
        packId: "software-application.v1",
      });
      const began = Date.now();
      const approved = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `cmd_accept_plan_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      expect(Date.now() - began).toBeLessThan(2_000);
      expect(approved.pendingDecision).toBeNull();
      expect(approved.status).toBe("running");
      expect(approved.deliveryLabel).toBeNull();
    } finally {
      // Shutdown waits for an in-flight Governor create to settle, so release it first.
      host.close();
      await runtime.shutdown();
    }
  }, 20_000);

  test("missing OpenWiki waits on a knowledge gap after a crash-free prove", async () => {
    const cwd = await gitRepo();
    const previous = process.env.OPENWIKI_BIN;
    delete process.env.OPENWIKI_BIN;
    const runtime = createTestRuntime({
      host: new WritingHost(),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    try {
      const started = await startAndApprove(
        runtime,
        cwd,
        "Build a small HTTP app that starts without crashing",
        "software-application.v1",
      );
      const deadline = Date.now() + 45_000;
      let snapshot = started;
      while (Date.now() < deadline) {
        snapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });
        if (snapshot.pendingDecision && snapshot.status === "needs_attention") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(snapshot.runnable?.crashed).toBe(false);
      expect(snapshot.runnable?.ready).toBe(true);
      expect(snapshot.pendingDecision?.id).toBe("accept_gap");
      expect(snapshot.deliveryLabel).toBeNull();
      snapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      const accepted = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: "cmd_accept_gap",
          expectedRevision: snapshot.revision,
          kind: "accept_gap",
          gap: "knowledge",
        },
      });
      expect(accepted.deliveryLabel).toBe("verified_with_gaps");
      expect(accepted.receipts?.knowledge).toBe(true);
    } finally {
      if (previous) {
        process.env.OPENWIKI_BIN = previous;
      }
      await runtime.shutdown();
    }
  }, 60_000);

  test("accept_gap cannot waive a review failure when no gap was offered", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({
      host: new WritingHost(),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Fix and independently verify a pull request",
        packId: "pull-request.v1",
      });
      expect(started.pendingDecision?.id).toBe("accept_plan");
      await expect(
        runtime.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            id: "cmd_unoffered_gap",
            expectedRevision: started.revision,
            kind: "accept_gap",
            gap: "knowledge",
          },
        }),
      ).rejects.toMatchObject({ code: "gap_not_offered" });
      const unchanged = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(unchanged.revision).toBe(started.revision);
      expect(unchanged.pendingDecision?.id).toBe("accept_plan");
      expect(unchanged.deliveryLabel).toBeNull();
    } finally {
      await runtime.shutdown();
    }
  });

  test("accept_gap after shutdown uses the disk overlay and can run the proven app", async () => {
    const cwd = await gitRepo();
    const previous = process.env.OPENWIKI_BIN;
    delete process.env.OPENWIKI_BIN;
    const runtime = createTestRuntime({
      host: new WritingHost(),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    try {
      const started = await startAndApprove(
        runtime,
        cwd,
        "Build a small HTTP app that starts without crashing",
        "software-application.v1",
      );
      const blocked = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.pendingDecision?.id === "accept_gap",
      );
      expect(blocked.runnable?.ready).toBe(true);
      expect(blocked.receipts?.runnable).toBe(true);
      const running = await runtime.run({ cwd, factoryId: started.factoryId });
      expect(running.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const page = await fetch(running.previewUrl ?? "");
      expect(page.status).toBe(200);
      await runtime.shutdown();
      const restarted = createTestRuntime({
        host: new WritingHost(),
        stationTimeoutMs: 8_000,
        skipLiveModes: true,
      });
      try {
        const restored = await restarted.snapshot({ cwd, factoryId: started.factoryId });
        expect(restored.runnable?.ready).toBe(true);
        expect(restored.pendingDecision?.id).toBe("accept_gap");
        const seats = await restarted.seats({ cwd, factoryId: started.factoryId });
        expect(seats.find((seat) => seat.role === "governor")?.doing).toBe("waiting");
        expect(seats.find((seat) => seat.role === "governor")?.block).toContain("OpenWiki");
        expect(seats.find((seat) => seat.role === "design")?.doing).toBe("done");
        const current = await restarted.snapshot({ cwd, factoryId: started.factoryId });
        const accepted = await restarted.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            id: "cmd_accept_gap_restart",
            expectedRevision: current.revision,
            kind: "accept_gap",
            gap: "knowledge",
          },
        });
        expect(accepted.deliveryLabel).toBe("verified_with_gaps");
        expect(accepted.receipts?.knowledge).toBe(true);
      } finally {
        await restarted.shutdown();
      }
    } finally {
      if (previous) {
        process.env.OPENWIKI_BIN = previous;
      }
      await runtime.shutdown();
    }
  }, 60_000);

  test("archive disposes generation worktrees and keeps the Factory archived", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({
      host: new WritingHost(),
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    const verified = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.deliveryLabel === "verified",
    );
    expect(verified.deliveryLabel).toBe("verified");
    const current = await runtime.snapshot({ cwd, factoryId: started.factoryId });
    const before = await execFileAsync("git", ["worktree", "list"], { cwd });
    expect(before.stdout).toContain("factory-gen-");
    const archived = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: { id: "cmd_archive", expectedRevision: current.revision, kind: "archive" },
    });
    expect(archived.status).toBe("archived");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = await runtime.snapshot({ cwd, factoryId: started.factoryId });
    expect(after.status).toBe("archived");
    const remaining = await execFileAsync("git", ["worktree", "list"], { cwd });
    expect(remaining.stdout).not.toContain("factory-gen-");
    await runtime.shutdown();
  }, 60_000);

  test("interrupt of a paused run stops conversations and does not archive", async () => {
    const cwd = await gitRepo();
    const host = new PausingHost();
    const runtime = createTestRuntime({
      host,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    const running = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.status === "running" && snapshot.activeStationId !== null,
    );
    expect(running.status).toBe("running");
    const current = await runtime.snapshot({ cwd, factoryId: started.factoryId });
    const interrupted = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: { id: "cmd_interrupt", expectedRevision: current.revision, kind: "interrupt" },
    });
    expect(interrupted.status).not.toBe("archived");
    expect(host.cancels.length).toBeGreaterThan(0);
    expect(host.archives).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = await runtime.snapshot({ cwd, factoryId: started.factoryId });
    expect(after.status).not.toBe("archived");
    expect(host.archives).toEqual([]);
    await runtime.shutdown();
  }, 20_000);

  test("archive of a paused run cancels work and does not rewrite status", async () => {
    const cwd = await gitRepo();
    const host = new PausingHost();
    const runtime = createTestRuntime({
      host,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    const running = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.status === "running" && snapshot.activeStationId !== null,
    );
    expect(running.status).toBe("running");
    const current = await runtime.snapshot({ cwd, factoryId: started.factoryId });
    const archived = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: { id: "cmd_cancel", expectedRevision: current.revision, kind: "archive" },
    });
    expect(archived.status).toBe("archived");
    expect(host.archives.length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = await runtime.snapshot({ cwd, factoryId: started.factoryId });
    expect(after.status).toBe("archived");
    expect(after.deliveryLabel).toBeNull();
    expect(after.pendingDecision?.id).toBe("archived_restart");
    const restarted = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: {
        id: "cmd_restart",
        expectedRevision: after.revision,
        kind: "accept_plan",
      },
    });
    expect(restarted.status).toBe("running");
    await runtime.shutdown();
  }, 60_000);

  test("Floor Retry restores a waiting_for_provider Factory while the session is still in memory", async () => {
    const cwd = await gitRepo();
    const host = new GatedHost();
    const runtime = createTestRuntime({
      host,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    const waiting = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.status === "waiting_for_provider",
      8_000,
    );
    const persisted = await loadFloorOverlay(cwd, started.factoryId);
    const checkpoint = await loadNativeCheckpoint(
      path.join(cwd, ".git", "openkals", "factories", started.factoryId),
    );
    const waitDiagnostic = JSON.stringify({
      error: waiting.error,
      pendingDecision: waiting.pendingDecision,
      persistedError: persisted?.error,
      checkpointRevision: checkpoint?.revision,
    });
    expect(waiting.status, waitDiagnostic).toBe("waiting_for_provider");
    expect(waiting.pendingDecision?.id).toBe("waiting_for_provider");
    expect(waiting.pendingDecision?.whyNow).toContain("Retry");
    expect(waiting.pendingDecision?.whyNow).toContain("checkpoint");
    expect(waiting.pendingDecision?.options.map((option) => option.id)).toEqual(["retry", "stop"]);
    expect(persisted?.pendingDecision?.id).toBe("waiting_for_provider");
    expect(persisted?.error).toBe(waiting.error);
    expect(persisted?.activityRevision).toBe(checkpoint?.revision);
    host.allow = true;
    const retried = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: {
        id: `cmd_retry_${started.factoryId}`,
        expectedRevision: waiting.revision,
        kind: "accept_plan",
      },
    });
    expect(retried.status).toBe("running");
    const progressed = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) =>
        snapshot.watch.tasks.some(
          (task) => task.id !== "station_governor" && task.status === "completed",
        ) || snapshot.deliveryLabel !== null,
    );
    expect(
      progressed.watch.tasks.some(
        (task) => task.id !== "station_governor" && task.status === "completed",
      ),
    ).toBe(true);
    await runtime.shutdown();
  }, 20_000);

  test("offline provider recovery fences replay, persisted state, and both review directions", async () => {
    const cwd = await gitRepo();
    const unavailable = new GatedHost();
    const initial = createTestRuntime({
      host: unavailable,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      initial,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    const waiting = await waitForSnapshot(
      initial,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.status === "waiting_for_provider",
      8_000,
    );
    await initial.shutdown();
    const checkpointRoot = path.join(cwd, ".git", "openkals", "factories", started.factoryId);
    const checkpointPath = path.join(checkpointRoot, "engine-checkpoint.json");
    const recoveryDiagnostic = JSON.stringify({
      status: waiting.status,
      error: waiting.error,
      eventsTail: (await readFile(path.join(checkpointRoot, "events.ndjson"), "utf8")).slice(
        -4_000,
      ),
    });
    expect(waiting.status, recoveryDiagnostic).toBe("waiting_for_provider");
    const original = (await loadNativeCheckpoint(checkpointRoot))!;
    const failedTask = original.tasks.find((task) => task.status === "failed")!;
    failedTask.resumeNote = "Keep the captured product and finish its existing checks.";
    failedTask.lastRawText = "Previous provider could not complete the station.";
    persistNativeCheckpointSync(checkpointRoot, original);

    const hostCatalog = {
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
              { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt-5.4" }] },
              { provider: "claude", status: "ready", enabled: true, models: [{ id: "opus" }] },
              { provider: "opencode", status: "ready", enabled: true, models: [{ id: "default" }] },
            ],
          };
        },
      },
    };
    let recovery = createTestRuntime({ skipLiveModes: true }).withHost(hostCatalog as never);
    try {
      const adopted = await recovery.adoptWorkspace({
        cwd,
        workspaceId: "workspace_recovery",
        factoryId: started.factoryId,
        expectedRevision: waiting.revision,
      });
      expect(adopted.status).toBe("waiting_for_provider");
      const before = await recovery.stationControls({
        cwd,
        workspaceId: "workspace_recovery",
        factoryId: started.factoryId,
      });
      expect(before.snapshot.status).toBe("waiting_for_provider");
      expect(before.controls).toHaveLength(1);
      const failed = before.controls[0]!;
      const command = {
        id: "switch_recovery_once",
        kind: "switch_provider" as const,
        stationId: failed.stationId,
        expectedGeneration: failed.generation,
        expectedActivityRevision: waiting.activityRevision!,
        provider: "opencode/default" as const,
      };
      const changed = await recovery.stationControl({
        cwd,
        workspaceId: "workspace_recovery",
        factoryId: started.factoryId,
        command,
      });
      expect(changed.snapshot.status).toBe("waiting_for_provider");
      expect(changed.snapshot.activityRevision).toBe(command.expectedActivityRevision + 1);
      expect(changed.controls.filter((control) => control.status === "failed")).toEqual([
        expect.objectContaining({
          stationId: failed.stationId,
          provider: "opencode/default",
          status: "failed",
        }),
      ]);
      const persisted = (await loadNativeCheckpoint(checkpointRoot))!;
      expect(persisted.goal).toBe(original.goal);
      expect(persisted.plan).toEqual(original.plan);
      expect(persisted.intentDigest).toBe(original.intentDigest);
      expect(persisted.tasks.filter((task) => task.id !== failed.stationId)).toEqual(
        original.tasks.filter((task) => task.id !== failed.stationId),
      );
      expect(persisted.tasks.find((task) => task.id === failed.stationId)).toMatchObject({
        resumeNote: failedTask.resumeNote,
        lastRawText: failedTask.lastRawText,
        generation: failedTask.generation,
        status: "failed",
        freshSession: true,
        providerPin: "required",
      });
      const bytesAfterSwitch = await readFile(checkpointPath, "utf8");
      await recovery.shutdown();
      recovery = createTestRuntime({ skipLiveModes: true }).withHost(hostCatalog as never);
      const replay = await recovery.stationControl({
        cwd,
        workspaceId: "workspace_recovery",
        factoryId: started.factoryId,
        command,
      });
      expect(replay.controls).toEqual(changed.controls);
      expect(replay.snapshot.activityRevision).toBe(changed.snapshot.activityRevision);
      expect(await readFile(checkpointPath, "utf8")).toBe(bytesAfterSwitch);
      await expect(
        recovery.stationControl({
          cwd,
          workspaceId: "workspace_recovery",
          factoryId: started.factoryId,
          command: { ...command, provider: "codex/gpt-5.4" },
        }),
      ).rejects.toMatchObject({ code: "station_command_conflict" });

      const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8")) as {
        revision: number;
        tasks: Array<{ id: string; status: string; generation: number }>;
      };
      const maker = checkpoint.tasks.find((task) => task.id === "station_integration")!;
      const checker = checkpoint.tasks.find((task) => task.id === "station_checking")!;
      maker.status = "failed";
      checker.status = "failed";
      await writeFile(checkpointPath, `${JSON.stringify(checkpoint)}\n`);
      await expect(
        recovery.stationControl({
          cwd,
          workspaceId: "workspace_recovery",
          factoryId: started.factoryId,
          command: {
            id: "switch_maker_conflict",
            kind: "switch_provider",
            stationId: maker.id,
            expectedGeneration: maker.generation,
            expectedActivityRevision: checkpoint.revision,
            provider: "claude/opus",
          },
        }),
      ).rejects.toMatchObject({ code: "review_independence_conflict" });
      await expect(
        recovery.stationControl({
          cwd,
          workspaceId: "workspace_recovery",
          factoryId: started.factoryId,
          command: {
            id: "switch_checker_conflict",
            kind: "switch_provider",
            stationId: checker.id,
            expectedGeneration: checker.generation,
            expectedActivityRevision: checkpoint.revision,
            provider: "codex/gpt-5.4",
          },
        }),
      ).rejects.toMatchObject({ code: "review_independence_conflict" });
    } finally {
      await recovery.shutdown();
    }
  }, 30_000);

  test("present resumes a running Factory from engine-checkpoint.json after runtime shutdown", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({
      host: new PausingHost(),
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
    );
    const running = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.status === "running" && snapshot.activeStationId !== null,
    );
    expect(running.status).toBe("running");
    const checkpointPath = path.join(
      cwd,
      ".git",
      "openkals",
      "factories",
      started.factoryId,
      "engine-checkpoint.json",
    );
    const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8")) as {
      factoryId: string;
      cwd: string;
    };
    expect(checkpoint.factoryId).toBe(started.factoryId);
    expect(checkpoint.cwd).toBe(cwd);
    await runtime.shutdown();
    const resumed = createTestRuntime({
      host: new PausingHost(),
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    const after = await resumed.snapshot({ cwd, factoryId: started.factoryId });
    expect(after.factoryId).toBe(started.factoryId);
    expect(after.status).toBe("running");
    const archived = await resumed.command({
      cwd,
      factoryId: started.factoryId,
      command: {
        id: "cmd_archive_resume",
        expectedRevision: after.revision,
        kind: "archive",
      },
    });
    expect(archived.status).toBe("archived");
    await resumed.shutdown();
  }, 20_000);

  test("one healthy class stays single-path without independent upgrade evidence", async () => {
    const cwd = await gitRepo();
    const runtime = createTestRuntime({
      host: new WritingHost(),
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    const started = await startAndApprove(
      runtime,
      cwd,
      "Build a small HTTP app that starts without crashing",
      "software-application.v1",
      { providerPool: ["codex/gpt-5.4"], defaultMakerProvider: "codex/gpt-5.4" },
    );
    const snapshot = await waitForSnapshot(
      runtime,
      cwd,
      started.factoryId,
      (snapshot) => snapshot.deliveryLabel !== null || snapshot.status === "needs_attention",
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.runnable?.crashed).toBe(false);
    expect(snapshot.runnable?.ready).toBe(true);
    expect(snapshot.deliveryLabel).toBe("delivered_single_path");
    expect(snapshot.watch.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "station_governor",
          role: "governor",
          provider: undefined,
        }),
        expect.objectContaining({
          id: "station_documentation",
          role: "documentation",
          provider: undefined,
        }),
      ]),
    );
    const expectedProductTaskIds = [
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
      "station_handoff",
    ];
    const productTasks = snapshot.watch.tasks.filter(
      (task) => task.role !== "governor" && task.id !== "station_documentation",
    );
    expect(productTasks.map((task) => task.id)).toEqual(expectedProductTaskIds);
    expect(productTasks.map((task) => task.provider)).toEqual(
      expectedProductTaskIds.map(() => "codex/gpt-5.4"),
    );
    const upgraded = await runtime.command({
      cwd,
      factoryId: snapshot.factoryId,
      command: {
        id: `cmd_upgrade_${snapshot.factoryId}`,
        expectedRevision: snapshot.revision,
        kind: "upgrade_verification",
      },
    });
    expect(upgraded.deliveryLabel).toBe("delivered_single_path");
    expect(upgraded.status).toBe("delivered_single_path");
    expect(upgraded.error).toBe("Upgrade verification still has only one independence class");
    await runtime.shutdown();
  }, 60_000);

  test("issue review promotes an owned real-Git worktree without modifying the source checkout", async () => {
    const source = await existingAppRepo();
    const parent = await mkdtemp(path.join(tmpdir(), "factory-review-parent-"));
    const remote = await mkdtemp(path.join(tmpdir(), "factory-review-remote-"));
    directories.push(parent, remote);
    const previousParent = process.env.OPENFACTORY_PARENT;
    process.env.OPENFACTORY_PARENT = await (await import("node:fs/promises")).realpath(parent);
    await execFileAsync("git", ["init", "--bare"], { cwd: remote });
    await execFileAsync("git", ["remote", "add", "origin", remote], { cwd: source });
    await writeFile(path.join(source, "README.md"), "staged user change\n");
    await execFileAsync("git", ["add", "README.md"], { cwd: source });
    await writeFile(path.join(source, "README.md"), "unstaged user change\n");
    await writeFile(path.join(source, "user-notes.txt"), "private notes\n");
    const sourceHead = (
      await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: source })
    ).stdout.trim();
    const sourceIndex = (await execFileAsync("git", ["write-tree"], { cwd: source })).stdout.trim();
    const workspaceEntries: Array<{ id: string; workspaceDirectory: string; projectId: string }> =
      [];
    const workspaceHost = {
      providers: {
        snapshot: async () => ({
          entries: [
            { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt-5.4" }] },
            { provider: "claude", status: "ready", enabled: true, models: [{ id: "opus" }] },
          ],
        }),
      },
      agents: { list: async () => ({ entries: [] }) },
      workspaces: {
        async create(input: { source: { path: string } }) {
          const id = `workspace-${workspaceEntries.length + 1}`;
          workspaceEntries.push({
            id,
            workspaceDirectory: input.source.path,
            projectId: "project-test",
          });
          return { id, directory: input.source.path };
        },
        async list() {
          return { entries: workspaceEntries, pageInfo: { hasMore: false, nextCursor: null } };
        },
        ref(id: string) {
          return { refresh: async () => workspaceEntries.find((entry) => entry.id === id) ?? null };
        },
      },
    };
    let factoryCwd = "";
    let parentWorkspaceId = "";
    let precreatedCommit: string | null = null;
    let branchHiddenBeforeReceipt = false;
    const host = new WritingHost(false, async (request) => {
      if (precreatedCommit || request.labels[FACTORY_LABEL_ROLE] !== "checking") return;
      const factoryId = request.labels[FACTORY_LABEL_FACTORY_ID];
      if (!factoryId) throw new Error("Checking agent is missing its Factory id");
      const captures = await execFileAsync(
        "git",
        ["for-each-ref", "--format=%(refname) %(objectname)", `refs/openkals/factory/${factoryId}`],
        { cwd: source },
      );
      const commit = captures.stdout
        .trim()
        .split("\n")
        .find((line) => line.includes("/station_implementation-"))
        ?.split(" ")[1];
      if (!commit) throw new Error("Checking started without a capture");
      await execFileAsync(
        "git",
        [
          "update-ref",
          `refs/heads/issue-eng-123-${factoryId}`,
          commit,
          "0000000000000000000000000000000000000000",
        ],
        { cwd: source },
      );
      precreatedCommit = commit;
      branchHiddenBeforeReceipt =
        (await runtime.snapshot({ cwd: factoryCwd, factoryId, workspaceId: parentWorkspaceId }))
          .reviewBranch === undefined;
    });
    const runtime = createTestRuntime({
      host,
      openkals: workspaceHost as unknown as NonNullable<
        Parameters<typeof createFactoryRuntime>[0]
      >["openkals"],
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });
    try {
      const request = {
        sourceCwd: source,
        requestId: "issue-review-behavior",
        title: "Issue review",
        host: workspaceHost,
      };
      const prepared = await prepareOwnedReviewWorkspace(request);
      factoryCwd = prepared.cwd;
      parentWorkspaceId = prepared.workspaceId;
      const retry = await prepareOwnedReviewWorkspace(request);
      expect(retry.workspaceId).toBe(prepared.workspaceId);
      expect(workspaceEntries).toHaveLength(1);
      const started = await runtime.start({
        cwd: prepared.cwd,
        workspaceId: prepared.workspaceId,
        defaultMakerProvider: "codex/gpt-5.4",
        defaultCheckerProvider: "claude/opus",
        goal: "Add a scoped health-page change as a review-ready branch",
        packId: "pull-request.v1",
        reviewSource: { kind: "user_provided_issue", identifier: "ENG-123" },
        reviewWorkspaceOwnership: prepared.ownership,
      });
      expect(started.pendingDecision?.id).toBe("accept_plan");
      await runtime.command({
        cwd: prepared.cwd,
        workspaceId: prepared.workspaceId,
        factoryId: started.factoryId,
        command: {
          id: "accept-issue-review",
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const delivered = await waitForSnapshot(
        runtime,
        prepared.cwd,
        started.factoryId,
        (snapshot) =>
          snapshot.deliveryLabel !== null ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "failed",
        45_000,
        prepared.workspaceId,
      );
      expect(delivered.error).toBeNull();
      expect(delivered.deliveryLabel).toBe("verified");
      expect(delivered.reviewBranch).toBe(`issue-eng-123-${started.factoryId}`);
      const promoted = (
        await execFileAsync("git", ["rev-parse", `refs/heads/${delivered.reviewBranch}`], {
          cwd: source,
        })
      ).stdout.trim();
      expect(precreatedCommit).toBe(promoted);
      expect(branchHiddenBeforeReceipt).toBe(true);
      const deliveredFile = (
        await execFileAsync("git", ["show", `${promoted}:server.mjs`], { cwd: source })
      ).stdout;
      expect(deliveredFile).toBe(PRODUCT_SERVER);
      const continuation = {
        id: "continue-issue-review",
        expectedRevision: delivered.revision,
        kind: "continue_improving" as const,
      };
      const child = await runtime.command({
        cwd: prepared.cwd,
        workspaceId: prepared.workspaceId,
        factoryId: started.factoryId,
        command: continuation,
      });
      expect(child.factoryId).not.toBe(started.factoryId);
      expect(child.linkedFromFactoryId).toBe(started.factoryId);
      expect(child.executionWorkspaceId).toBeTruthy();
      expect(child.executionWorkspaceId).not.toBe(prepared.workspaceId);
      const childWorkspace = workspaceEntries.find(
        (entry) => entry.id === child.executionWorkspaceId,
      );
      expect(childWorkspace?.projectId).toBe("project-test");
      expect(childWorkspace?.workspaceDirectory).not.toBe(prepared.cwd);
      expect(
        (
          await execFileAsync("git", ["rev-parse", "HEAD"], {
            cwd: childWorkspace!.workspaceDirectory,
          })
        ).stdout.trim(),
      ).toBe(promoted);
      const routed = await runtime.snapshot({
        cwd: childWorkspace!.workspaceDirectory,
        workspaceId: childWorkspace!.id,
        factoryId: child.factoryId,
      });
      expect(routed.factoryId).toBe(child.factoryId);
      const childRetry = await runtime.command({
        cwd: prepared.cwd,
        workspaceId: prepared.workspaceId,
        factoryId: started.factoryId,
        command: continuation,
      });
      expect(childRetry.factoryId).toBe(child.factoryId);
      expect(childRetry.executionWorkspaceId).toBe(childWorkspace!.id);
      expect(workspaceEntries).toHaveLength(2);
      expect(await readFile(path.join(source, "README.md"), "utf8")).toBe("unstaged user change\n");
      expect(await readFile(path.join(source, "user-notes.txt"), "utf8")).toBe("private notes\n");
      expect((await execFileAsync("git", ["write-tree"], { cwd: source })).stdout.trim()).toBe(
        sourceIndex,
      );
      expect(
        (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: source })).stdout.trim(),
      ).toBe(sourceHead);
      expect(
        (await execFileAsync("git", ["for-each-ref", "refs/heads"], { cwd: remote })).stdout.trim(),
      ).toBe("");
    } finally {
      await runtime.shutdown();
      if (previousParent === undefined) delete process.env.OPENFACTORY_PARENT;
      else process.env.OPENFACTORY_PARENT = previousParent;
    }
  }, 60_000);

  test("legacy pull-request checkout stops before dispatch when ownership cannot be verified", async () => {
    const cwd = await existingAppRepo();
    const beforeServer = await readFile(path.join(cwd, "server.mjs"), "utf8");
    const beforeIndex = (await execFileAsync("git", ["write-tree"], { cwd })).stdout.trim();
    const beforeHead = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
    const host = new WritingHost(false);
    const runtime = createTestRuntime({ host, stationTimeoutMs: 8_000, skipLiveModes: true });
    try {
      const started = await startAndApprove(
        runtime,
        cwd,
        "Add a scoped health-page change as a review-ready branch",
        "pull-request.v1",
      );
      // Dispatch writes the status a moment before the overlay that explains it.
      const snapshot = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (entry) =>
          (entry.status === "needs_attention" && Boolean(entry.error)) || entry.status === "failed",
      );
      expect(snapshot.status).toBe("needs_attention");
      expect(snapshot.error).toMatch(/cannot verify an isolated workspace/i);
      expect(await host.list()).toEqual([]);
      expect(await readFile(path.join(cwd, "server.mjs"), "utf8")).toBe(beforeServer);
      expect((await execFileAsync("git", ["write-tree"], { cwd })).stdout.trim()).toBe(beforeIndex);
      expect((await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim()).toBe(
        beforeHead,
      );
      expect(
        (
          await execFileAsync("git", ["for-each-ref", "refs/heads/factory/"], { cwd })
        ).stdout.trim(),
      ).toBe("");
    } finally {
      await runtime.shutdown();
    }
  }, 60_000);
});
