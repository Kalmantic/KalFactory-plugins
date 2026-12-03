import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { loadNativeCheckpoint } from "../engine/native-checkpoint-io.server";
import type { NativeCheckpointFile } from "../engine/native-checkpoint.shared";
import { factoryRoot, resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { createMedic, type MedicAsk, type MedicPorts } from "@openkals/medic/medic";
import type { LedgerEntry, MedicConfig, RunRef } from "@openkals/medic/types";
import { intentContractDigest, pinApprovedIntent } from "../execution/approved-intent.server";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "../execution/agent-host.shared";
import { createFixtureHostBrowserVerification } from "../execution/host-browser-verification.fixture";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "../execution/host-browser-verification.shared";
import { factoryCommandRpc } from "../factory-rpc.shared";
import { createFactoryRuntime, type FactoryRuntimeOptions } from "../factory-runtime.server";
import {
  factoryStationControlRpc,
  type FactoryStationControlState,
} from "../factory-station-control.shared";
import { FactoryRunHealthSchema } from "../medic/contracts.shared";
import { appendMedicRecord } from "../medic/record.server";
import { projectRunHealth } from "../medic/run-health.shared";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import { FACTORY_LABEL_ROLE, FACTORY_LABEL_STATION_ID } from "../recovery/ledger-state.shared";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import { writePendingFactoryTemplate } from "../templates/snapshot.server";
import type { FactoryTemplateV1 } from "../templates/template.shared";

// The heal simulation: the real Factory Medic (from the host checkout) checks a run on the real
// Factory runtime, with scripted agents in place of providers. Medic's clock is virtual, so its
// minutes of waiting cost nothing; the run itself takes the seconds its git and file work take.
//
// It exists because the two halves ship from two repositories and each used to be tested against
// a fake of the other: Medic's Retry was refused by the Factory for a whole release and no test
// saw it. Add a scenario here for every failure Medic is meant to heal without you.

const execFileAsync = promisify(execFile);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WORKSPACE_ID = "wks_heal_simulation";
const QUOTA_MESSAGE =
  "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.";
const TERMINAL = new Set(["verified", "verified_with_gaps", "delivered_single_path", "failed"]);
/** Medic's check interval, in its own virtual time. */
const TICK_MS = 30_000;
/** How long a working run gets to reach its next stop before the simulation gives up on it. */
const STOP_WAIT_MS = 120_000;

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

const BROWSER_REQUEST = {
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

const ACCEPT = {
  verdict: "accept",
  blocking: [],
  tests: ["npm test"],
  screenshots: ["test-evidence/wide.png", "test-evidence/compact.png"],
  viewports: ["1280x800", "390x844"],
  documentation: ["README.md", "openwiki/overview.md"],
};

/**
 * What a scripted station does wrong on its next turn, before it behaves.
 * "no_handoff": it stops with an empty answer, the way an agent that ran out of turns does; the
 * Factory fails the station and offers Retry. "quota": its provider's usage-limit message; the
 * run waits for a provider.
 */
export type StationFault = "no_handoff" | "quota";

class ScriptedAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private lastMessage = "{}";
  private heldFinish: Promise<AgentTurnResult> | null = null;
  private finishHold: ((result: AgentTurnResult) => void) | null = null;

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
    if (options.messageId.endsWith(":goal")) return;
    this.heldFinish = null;
    this.finishHold = null;
    const role = this.request.labels[FACTORY_LABEL_ROLE] ?? "";
    // The Governor has a role and no station; it only reports on the run.
    const station = this.request.labels[FACTORY_LABEL_STATION_ID] ?? role;
    this.host.turns.push({ station, provider: this.request.provider });
    const fault = this.host.faults.get(station)?.shift();
    if (fault === "quota") {
      this.lastMessage = QUOTA_MESSAGE;
      return;
    }
    if (fault === "no_handoff") {
      this.lastMessage = "{}";
      return;
    }
    if (this.host.holdOnce(station)) {
      this.heldFinish = new Promise((resolve) => {
        this.finishHold = resolve;
      });
      return;
    }
    if (role === "checking") {
      this.lastMessage = this.host.checkerReply();
      return;
    }
    if (role === "implementation") await writeMakerArtifact(this.request.cwd, station);
    this.lastMessage = JSON.stringify({ ok: true });
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    if (this.heldFinish) {
      this.host.signalHeld();
      return this.heldFinish;
    }
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    return { status: "idle", error: null, lastMessage: this.lastMessage, usage: null };
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "idle";
    this.finishHold?.({
      status: "idle",
      error: null,
      lastMessage: null,
      usage: null,
      canceled: { turnId: "controlled-held-turn" },
    });
    this.finishHold = null;
  }

  async archive(): Promise<void> {
    await this.cancel();
    this.snapshot.status = "closed";
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class ScriptedHost implements AgentHost {
  /** Every working turn, in order: which station, on which model. */
  readonly turns: { station: string; provider: string }[] = [];
  private nextId = 1;
  private awaitingVerdict = false;
  private readonly agents = new Map<string, ScriptedAgent>();

  readonly held: Promise<void>;
  private releaseHeld!: () => void;
  private didHold = false;
  constructor(
    readonly faults: Map<string, StationFault[]>,
    private readonly holdStation?: string,
  ) {
    this.held = new Promise((resolve) => {
      this.releaseHeld = resolve;
    });
  }

  signalHeld(): void {
    this.releaseHeld();
  }

  holdOnce(station: string): boolean {
    if (this.didHold || station !== this.holdStation) return false;
    this.didHold = true;
    return true;
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const agent = new ScriptedAgent(`agent_${String(this.nextId)}`, request, this);
    this.nextId += 1;
    this.agents.set(agent.id, agent);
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

  /** A Checker asks the host for browser evidence first, then gives its verdict. */
  checkerReply(): string {
    this.awaitingVerdict = !this.awaitingVerdict;
    return JSON.stringify(this.awaitingVerdict ? BROWSER_REQUEST : ACCEPT);
  }
}

async function writeMakerArtifact(cwd: string, station: string): Promise<void> {
  for (const folder of ["public", "tests", "openwiki", "test-evidence", "built-by"]) {
    await mkdir(path.join(cwd, folder), { recursive: true });
  }
  // Each Maker leaves its own mark, so a later Maker never hands on an unchanged tree.
  await writeFile(path.join(cwd, "built-by", `${station}.txt`), `${station}\n`);
  await writeFile(path.join(cwd, "public", "index.html"), PRODUCT_PAGE);
  await writeFile(path.join(cwd, "server.mjs"), PRODUCT_SERVER);
  await writeFile(
    path.join(cwd, "package.json"),
    `${JSON.stringify(
      {
        name: "heal-simulation",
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
  await writeFile(path.join(cwd, "README.md"), "# Focus list\n\nRun with `npm start`.\n");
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

function hostApi(cwd: string, providers: readonly string[]): openKalsApi {
  const byProvider = new Map<string, string[]>();
  for (const binding of providers) {
    const cut = binding.indexOf("/");
    const models = byProvider.get(binding.slice(0, cut)) ?? [];
    byProvider.set(binding.slice(0, cut), [...models, binding.slice(cut + 1)]);
  }
  return {
    workspaces: {
      ref(id: string) {
        return id === WORKSPACE_ID
          ? {
              async refresh() {
                return { workspaceDirectory: cwd };
              },
            }
          : undefined;
      },
    },
    providers: {
      async snapshot() {
        return {
          entries: [...byProvider].map(([provider, models]) => ({
            provider,
            status: "ready",
            enabled: true,
            models: models.map((id) => ({ id })),
          })),
        };
      },
    },
  } as unknown as openKalsApi;
}

function refusal(error: unknown) {
  const coded = error as { code?: unknown; message?: unknown } | null;
  return {
    ok: false,
    code: typeof coded?.code === "string" ? coded.code : "factory_error",
    message: typeof coded?.message === "string" ? coded.message : String(error),
  };
}

const ACCEPTED = { ok: true, code: null, message: null };

/** One station's model: required, or preferred so the Factory or Medic may move it. */
export type StationModel = string | { model: string; pin: "prefer" };

export interface HealSimulationInput {
  /**
   * The team, in working order: station id to model ("provider/model"). Every station but
   * `checker` is a Maker; the last Maker must be `maker`, and `checker` checks it. Each station
   * can sit on its own model.
   */
  team: Record<string, StationModel>;
  /** Every model the host offers, with its independence class. */
  bindings: readonly { provider: string; independenceClass: string }[];
  /** Faults by station id, one per turn of that station, before it behaves. */
  faults?: Record<string, StationFault[]>;
  /** Off: nobody heals, to show what the run does without Medic. */
  medic?: boolean;
  /** Medic's virtual minutes before the simulation gives up. */
  budgetMinutes?: number;
  runtime?: Partial<FactoryRuntimeOptions>;
  /** Stop with this station active, then create a fresh runtime from its durable checkpoint. */
  restart?: { atStation: string; pauseByUser?: boolean };
}

export interface HealSimulationResult {
  status: FactorySnapshot["status"];
  snapshot: FactorySnapshot;
  ledger: LedgerEntry[];
  /** What Medic asked of you; a run it healed by itself has none. */
  asks: MedicAsk[];
  /** Heals Medic sent, in order; a refused one carries the Factory's code. */
  heals: string[];
  /** Every working turn, in order: "station on model". */
  turns: string[];
  /** Medic's virtual time and the wall clock the simulation took. */
  virtualMinutes: number;
  wallMs: number;
  controls: FactoryStationControlState[];
  checkpoint: NativeCheckpointFile | null;
  restart?: {
    before: FactorySnapshot;
    beforeCheckpoint: NativeCheckpointFile | null;
    after: FactorySnapshot;
    afterCheckpoint: NativeCheckpointFile | null;
  };
}

function teamTemplate(team: Record<string, StationModel>): FactoryTemplateV1 {
  const [maker, checker] = APP_MAKER_CHECKER_TEMPLATE.stations;
  const ids = Object.keys(team);
  const makers = ids.filter((id) => id !== "checker");
  if (makers.at(-1) !== "maker" || ids.at(-1) !== "checker") {
    throw new Error("A team ends with its last Maker, `maker`, then `checker`.");
  }
  const choice = (model: StationModel) =>
    typeof model === "string"
      ? { mode: "require" as const, binding: model }
      : { mode: "prefer" as const, binding: model.model };
  return {
    ...APP_MAKER_CHECKER_TEMPLATE,
    id: "heal-simulation.v1",
    revision: 1,
    name: "Heal simulation",
    origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
    stations: ids.map((id) =>
      id === "checker"
        ? { ...checker!, modelChoice: choice(team[id]!) }
        : { ...maker!, id, name: id, modelChoice: choice(team[id]!) },
    ),
    dependencies: ids.slice(1).map((id, index) => ({
      from: ids[index]!,
      to: id,
      condition: "success" as const,
    })),
    layout: Object.fromEntries(ids.map((id, column) => [id, { column, order: 0 }])),
  };
}

/** Runs one Factory team to its end under the faults given, with Medic watching. */
export async function simulateHeal(input: HealSimulationInput): Promise<HealSimulationResult> {
  const started = Date.now();
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-heal-sim-"));
  const home = await mkdtemp(path.join(tmpdir(), "factory-heal-sim-home-"));
  const previousHome = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = home;
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  const host = new ScriptedHost(
    new Map(
      Object.entries(input.faults ?? {}).map(([id, faults]) => [`station_${id}`, [...faults]]),
    ),
    input.restart ? `station_${input.restart.atStation}` : undefined,
  );
  const pool = input.bindings.map((binding) => binding.provider);
  const modelOf = (id: string) => {
    const model = input.team[id]!;
    return typeof model === "string" ? model : model.model;
  };
  await writePendingFactoryTemplate(cwd, teamTemplate(input.team));
  const newRuntime = () =>
    createFactoryRuntime({
      host,
      openkals: hostApi(cwd, pool),
      knowledge,
      skipLiveModes: true,
      stationTimeoutMs: 20_000,
      hostBrowserVerification: createFixtureHostBrowserVerification({ forceFreshRun: true }),
      bindings: input.bindings.map((binding) => ({ ...binding, healthy: true })),
      // Delivery would start the built app to prove it serves; the simulation is about healing.
      proveWorkingApp: async () => ({
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        pageStatus: 200,
        pageBody: PRODUCT_PAGE,
        screenshotPng: null,
        primaryPath: "/",
      }),
      // The Factory's own retries are off: what heals the run here is Medic.
      automaticRetryDelaysMs: [],
      automaticReattachDelaysMs: [],
      ...input.runtime,
    });
  let runtime = newRuntime();
  let restart: HealSimulationResult["restart"];
  const goal = "Build a tested focus-list app";
  const ledger: LedgerEntry[] = [];
  const asks: MedicAsk[] = [];
  const heals: string[] = [];
  let clock = Date.parse("2026-11-11T09:00:00Z");
  try {
    const launched = await runtime.start({
      cwd,
      workspaceId: WORKSPACE_ID,
      goal,
      packId: "app-maker-checker.v1",
      providerPool: pool,
      defaultMakerProvider: modelOf("maker"),
      defaultCheckerProvider: modelOf("checker"),
    });
    const factoryId = launched.factoryId;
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
    await pinApprovedIntent({ cwd, factoryId, intent, digest: intentContractDigest(intent) });
    await runtime.command({
      cwd,
      workspaceId: WORKSPACE_ID,
      factoryId,
      command: {
        id: `accept_${factoryId}`,
        expectedRevision: launched.revision,
        kind: "accept_plan",
      },
    });
    const at = { cwd, workspaceId: WORKSPACE_ID, factoryId };
    if (input.restart) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          host.held,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("The restart station never started")),
              20_000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      const before = await runtime.snapshot(at);
      const beforeCheckpoint = await loadNativeCheckpoint(
        factoryRoot(await resolveGitCommonDir(cwd), factoryId),
      );
      if (
        beforeCheckpoint?.tasks.find((task) => task.id === `station_${input.restart!.atStation}`)
          ?.status !== "started"
      )
        throw new Error("The restart station has not reached its saved checkpoint");
      if (input.restart.pauseByUser) {
        const facts = await runtime.stationControls(at);
        const control = facts.controls.find(
          (control) => control.stationId === `station_${input.restart!.atStation}`,
        );
        if (!control) throw new Error("The restart station has no controls");
        await runtime.stationControl({
          ...at,
          command: {
            id: "user_pause_before_restart",
            kind: "pause",
            stationId: control.stationId,
            expectedGeneration: control.generation,
            expectedActivityRevision: facts.snapshot.activityRevision ?? 0,
          },
        });
        const deadline = Date.now() + 20_000;
        while (
          (await runtime.stationControls(at)).controls.find(
            (row) => row.stationId === control.stationId,
          )?.controlState !== "paused"
        ) {
          if (Date.now() >= deadline) throw new Error("The user pause did not settle");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      await runtime.shutdown();
      runtime = newRuntime();
      const after = await runtime.snapshot(at);
      restart = {
        before,
        beforeCheckpoint,
        after,
        afterCheckpoint: await loadNativeCheckpoint(
          factoryRoot(await resolveGitCommonDir(cwd), factoryId),
        ),
      };
    }
    let commands = 0;
    const commandId = (kind: string) => {
      commands += 1;
      return `cmd_medic_${kind}_${String(commands)}`;
    };
    const ports: MedicPorts = {
      daemonAnswers: async () => true,
      storageSuggestions: async () => null,
      async listRuns() {
        const snapshot = await runtime.snapshot(at);
        const run: RunRef = {
          ...at,
          name: "Focus list",
          status: snapshot.status,
          lastActivityAt: new Date(clock).toISOString(),
        };
        return [run];
      },
      async health() {
        const facts = await runtime.stationControls(at);
        return FactoryRunHealthSchema.parse(
          projectRunHealth({
            ...facts,
            workspaceId: WORKSPACE_ID,
            observedAt: new Date(clock).toISOString(),
          }),
        );
      },
      factoryPlugin: async () => "running",
      reloadFactoryPlugin: async () => {},
      // Each call goes through the Factory's own RPC schema first: a field Medic sends that the
      // contract does not know fails here, the way it would over the wire.
      async command(_run, kind, expectedRevision, expectedActivityRevision) {
        const request = factoryCommandRpc.input.parse({
          ...at,
          command: {
            id: commandId(kind),
            expectedRevision,
            kind,
            ...(expectedActivityRevision === undefined ? {} : { expectedActivityRevision }),
          },
        });
        try {
          await runtime.command(request);
          heals.push(kind);
          return ACCEPTED;
        } catch (error) {
          const refused = refusal(error);
          heals.push(`${kind} refused: ${refused.code}`);
          return refused;
        }
      },
      async stationControl(_run, command) {
        const request = factoryStationControlRpc.input.parse({
          ...at,
          command: { id: commandId(command.kind), ...command },
        });
        try {
          await runtime.stationControl(request);
          heals.push(command.kind);
          return ACCEPTED;
        } catch (error) {
          const refused = refusal(error);
          heals.push(`${command.kind} refused: ${refused.code}`);
          return refused;
        }
      },
      providers: async () => [],
      record: async (_run, entry) => appendMedicRecord(cwd, factoryId, entry),
      startHealer: async () => {
        throw new Error("The simulation has no healer: rules heal, or Medic asks.");
      },
      healerAnswer: async () => ({ text: null, problem: "no healer" }),
    };
    const config: MedicConfig = {
      enabled: true,
      leaveAlone: [],
      model: "auto",
      healAfterSeconds: 30,
    };
    const medic = createMedic({
      ports,
      // Asks about the machine or Medic's own model are not about this run.
      notify: (ask) => {
        if (ask.kind === "ask" && ask.factoryId === factoryId) asks.push(ask);
      },
      now: () => clock,
      pid: 1,
      sleep: async () => {},
      store: {
        readConfig: async () => config,
        append: async (entry) => void ledger.push(entry),
        writeState: async () => {},
        writeHeartbeat: async () => {},
      },
    });
    const first = clock;
    const budgetMs = (input.budgetMinutes ?? 90) * 60_000;
    let snapshot = await settle(runtime, at);
    while (
      !TERMINAL.has(snapshot.status) &&
      (snapshot.status !== "running" || snapshot.engineAttached === false) &&
      clock - first < budgetMs &&
      asks.length === 0 &&
      input.medic !== false
    ) {
      await medic.check();
      clock += TICK_MS;
      snapshot = await settle(runtime, at);
    }
    return {
      status: snapshot.status,
      snapshot,
      ledger,
      asks,
      heals,
      turns: host.turns.map(
        (turn) => `${turn.station.replace(/^station_/, "")} on ${turn.provider}`,
      ),
      virtualMinutes: Math.round((clock - first) / 60_000),
      wallMs: Date.now() - started,
      controls: (await runtime.stationControls(at)).controls,
      checkpoint: await loadNativeCheckpoint(
        factoryRoot(await resolveGitCommonDir(cwd), factoryId),
      ),
      ...(restart ? { restart } : {}),
    };
  } finally {
    await runtime.shutdown();
    if (previousHome === undefined) delete process.env.OPENKALS_HOME;
    else process.env.OPENKALS_HOME = previousHome;
    await rm(cwd, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
}

/**
 * Waits for the run to stop: verified, failed, or waiting on a decision. Medic looks only then.
 * A run that is working is left to work, because Medic's virtual minutes pass in real
 * milliseconds and a station busy with its git work would look stalled to it.
 */
async function settle(
  runtime: ReturnType<typeof createFactoryRuntime>,
  at: { cwd: string; workspaceId: string; factoryId: FactorySnapshot["factoryId"] },
): Promise<FactorySnapshot> {
  const deadline = Date.now() + STOP_WAIT_MS;
  let snapshot = await runtime.snapshot(at);
  while (
    snapshot.status === "running" &&
    snapshot.engineAttached !== false &&
    Date.now() < deadline
  ) {
    const facts = await runtime.stationControls(at);
    if (facts.controls.some((control) => control.controlState === "paused" && !control.pauseError))
      return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 40));
    snapshot = await runtime.snapshot(at);
  }
  return snapshot;
}
