import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { reserveManagedPiAttempt } from "../engine/managed-pi-attempt.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { StationExecutor, StationRunRequest, StationRunResult } from "../ports.shared";
import { intentContractDigest } from "./approved-intent.server";
import { isMandatoryHostPhaseDirectAccept } from "./app-maker-checker-verification.server";
import {
  createBoundStationExecutor,
  type HostBrowserVerificationService,
} from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import {
  parseHostBrowserVerificationRequest,
  type HostBrowserVerificationResult,
} from "./host-browser-verification.server";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "./host-browser-verification.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

describe("direct-accept eligibility for mandatory host correction", () => {
  test.each([
    "",
    "{}",
    "[]",
    '{"verdict":"accept"}',
    '{"verdict":"accept","blocking":null}',
    '{"verdict":"accept","blocking":"none"}',
    '{"verdict":"accept","blocking":["The main action fails."]}',
    '{"verdict":"reject","blocking":[]}',
    '{"verdict":"accept","blocking":[],"hostVerificationRequest":null}',
    '{"verdict":"accept","blocking":[],"hostVerificationEvidence":{}}',
    '```json\n{"verdict":"accept","blocking":[]}\n```',
    'Review complete: {"verdict":"accept","blocking":[]}',
    '{"verdict":"accept","blocking":[]} trailing text',
  ])("does not repair malformed, ambiguous or already-evidenced output: %s", (raw) => {
    expect(isMandatoryHostPhaseDirectAccept(raw)).toBe(false);
  });

  test.each([
    '{"verdict":"accept","blocking":[]}',
    ' \n{"verdict":"accept","blocking":[],"screenshots":["advisory.png"],"nonBlocking":[]} \n',
  ])("recognizes only a complete direct accept as a correction trigger: %s", (raw) => {
    expect(isMandatoryHostPhaseDirectAccept(raw)).toBe(true);
  });
});

test("managed Pi Checker completes the verified first phase before a distinct final goal", async () => {
  const events: string[] = [];
  const managedPi = {
    attemptId: "attempt-1",
    async completeGoal() {
      events.push("phase1-ack");
      return {
        version: 1 as const,
        goalId: "goal-1",
        generation: 7,
        objectiveDigest: "a".repeat(64),
        sessionId: "session-1",
        status: "completed" as const,
        revision: 1,
        visibility: "branch-visible" as const,
      };
    },
  };
  const finalPi = {
    attemptId: "attempt-2",
    async completeGoal(): Promise<never> {
      throw new Error("Engine owns final completion");
    },
  };
  const reserved = new Set<string>();
  let inspectHandoff: (() => Promise<void>) | undefined;
  const setup = await fixture(
    [
      { ...result('{"verdict":"accept","blocking":[]}'), managedPi },
      { ...result(requestEnvelope()), managedPi },
      {
        ...result('{"verdict":"accept","blocking":[],"findings":[]}', {
          ...IDENTITY,
          agentId: "checker_fresh_review",
          generation: 8,
        }),
        managedPi: finalPi,
      },
    ],
    {
      hostOutcomes: ["passed"],
      onChecker: async (request) => {
        const id = request.managedPiCheckerFinalSource ? "attempt-2" : "attempt-1";
        if (reserved.has(id)) return;
        reserved.add(id);
        if (id === "attempt-2") await inspectHandoff?.();
        events.push(`reserve-${id}`);
        await request.managedPiJournal!.reserve({
          version: 1,
          factoryId: "factory_hostrequestcorrection",
          stationId: "station_checking",
          engineGeneration: 1,
          providerGeneration: id === "attempt-1" ? 7 : 8,
          provider: "pi/model",
          authority: "verify",
          attemptId: id,
          goalId: id === "attempt-1" ? "goal-1" : "goal-2",
          objectiveDigest: "a".repeat(64),
          ...(request.managedPiCheckerFinalSource
            ? { checkerFinalSource: request.managedPiCheckerFinalSource }
            : {}),
        });
      },
    },
  );
  try {
    inspectHandoff = async () => {
      await expect(setup.bound.captureStoppedWrites(20)).rejects.toMatchObject({
        code: "managed_pi_quiescence_unconfirmed",
      });
    };
    const journal = {
      reserve: async (input: Parameters<typeof reserveManagedPiAttempt>[0]) =>
        reserveManagedPiAttempt(input),
      acceptPhase: async (
        id: string,
        evidenceDigest: string,
        artifactCommit: string,
        artifactDigest: string,
      ) => {
        events.push("phase1-accepted");
        return {
          attemptId: id,
          goalId: "goal-1",
          providerGeneration: 7,
          goalRevision: 0,
          completionCommandId: "complete-1",
          receiptDigest: evidenceDigest,
          artifactCommit,
          artifactDigest,
        };
      },
      completedPhase: async () => {
        events.push("phase1-durable");
      },
    } as unknown as NonNullable<StationRunRequest["managedPiJournal"]>;
    const final = await setup.bound.run(
      { ...CHECKER_REQUEST, managedPiJournal: journal },
      new AbortController().signal,
    );
    expect(final.exitStatus).toBe("completed");
    const calls = setup.inner.calls.filter((call) => call.authority === "verify");
    expect(calls).toHaveLength(3);
    expect(calls[1]).toMatchObject({
      managedPiContinuationId: "attempt-1",
      repairAgentId: IDENTITY.agentId,
    });
    expect(calls[2]).toMatchObject({
      managedPiCheckerFinalSource: { phase1AttemptId: "attempt-1" },
      goalScope: "app_checker_phase_2",
      freshSession: true,
    });
    expect(events).toEqual([
      "reserve-attempt-1",
      "phase1-accepted",
      "phase1-ack",
      "phase1-durable",
      "reserve-attempt-2",
    ]);
    expect(final.managedPi?.attemptId).toBe("attempt-2");
    await expect(setup.bound.captureStoppedWrites(20)).rejects.toMatchObject({
      code: "managed_pi_quiescence_unconfirmed",
    });
    final.managedPi!.onConfirmed!();
    await expect(setup.bound.captureStoppedWrites(20)).resolves.toMatchObject({ writerCount: 0 });
  } finally {
    await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
  }
});

test("a non-Pi final Checker keeps the Pi handoff fenced until its result is accepted", async () => {
  const managedPi = {
    attemptId: "attempt-1",
    async completeGoal() {
      return {
        version: 1 as const,
        goalId: "goal-1",
        generation: 7,
        objectiveDigest: "a".repeat(64),
        sessionId: "session-1",
        status: "completed" as const,
        revision: 1,
        visibility: "branch-visible" as const,
      };
    },
  };
  let reserved = false;
  const setup = await fixture(
    [
      { ...result(requestEnvelope()), managedPi },
      result('{"verdict":"accept","blocking":[],"findings":[]}', {
        ...IDENTITY,
        agentId: "fresh-codex",
        provider: "codex/gpt-5.4" as typeof IDENTITY.provider,
        generation: 8,
      }),
    ],
    {
      hostOutcomes: ["passed"],
      onChecker: async (request) => {
        if (reserved) return;
        reserved = true;
        await request.managedPiJournal!.reserve({
          version: 1,
          factoryId: "factory_hostrequestcorrection",
          stationId: "station_checking",
          engineGeneration: 1,
          providerGeneration: 7,
          provider: "pi/model",
          authority: "verify",
          attemptId: "attempt-1",
          goalId: "goal-1",
          objectiveDigest: "a".repeat(64),
        });
      },
    },
  );
  try {
    const journal = {
      reserve: async (input: Parameters<typeof reserveManagedPiAttempt>[0]) =>
        reserveManagedPiAttempt(input),
      acceptPhase: async (id: string) => ({
        attemptId: id,
        goalId: "goal-1",
        providerGeneration: 7,
        goalRevision: 0,
        completionCommandId: "complete-1",
      }),
      completedPhase: async () => undefined,
    } as unknown as NonNullable<StationRunRequest["managedPiJournal"]>;
    const final = await setup.bound.run(
      { ...CHECKER_REQUEST, managedPiJournal: journal },
      new AbortController().signal,
    );
    expect(final.exitStatus).toBe("completed");
    expect(final.managedPiHandoff?.source.phase1AttemptId).toBe("attempt-1");
    await expect(setup.bound.captureStoppedWrites(20)).rejects.toMatchObject({
      code: "managed_pi_quiescence_unconfirmed",
    });
    final.managedPiHandoff!.onAccepted();
    await expect(setup.bound.captureStoppedWrites(20)).resolves.toMatchObject({ writerCount: 0 });
  } finally {
    await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
  }
}, 15_000);

test.each(["invalid-evidence", "lost-phase1-ack"] as const)(
  "managed Pi Checker blocks the fresh phase after %s",
  async (failure) => {
    const events: string[] = [];
    const managedPi = {
      attemptId: "attempt-1",
      async completeGoal(): Promise<never> {
        events.push("phase1-ack");
        throw new Error("unknown completion");
      },
    };
    const setup = await fixture([{ ...result(requestEnvelope()), managedPi }], {
      hostOutcomes: ["passed"],
      validEvidence: failure !== "invalid-evidence",
      onChecker: async (request) => {
        await request.managedPiJournal!.reserve({
          version: 1,
          factoryId: "factory_hostrequestcorrection",
          stationId: "station_checking",
          engineGeneration: 1,
          providerGeneration: 7,
          provider: "pi/model",
          authority: "verify",
          attemptId: "attempt-1",
          goalId: "goal-1",
          objectiveDigest: "a".repeat(64),
        });
      },
    });
    try {
      const journal = {
        reserve: async (input: Parameters<typeof reserveManagedPiAttempt>[0]) =>
          reserveManagedPiAttempt(input),
        acceptPhase: async () => {
          events.push("phase1-accepted");
          return {
            attemptId: "attempt-1",
            goalId: "goal-1",
            providerGeneration: 7,
            goalRevision: 0,
            completionCommandId: "complete-1",
          };
        },
        completedPhase: async () => {
          events.push("phase1-durable");
        },
      } as unknown as NonNullable<StationRunRequest["managedPiJournal"]>;
      const result = await setup.bound.run(
        { ...CHECKER_REQUEST, managedPiJournal: journal },
        new AbortController().signal,
      );
      expect(result.exitStatus).toBe("failed");
      expect(result.managedPiFailure).toContain("manual recovery");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
      expect(events).not.toContain("phase1-durable");
      expect(events.includes("phase1-accepted")).toBe(failure === "lost-phase1-ack");
      await expect(setup.bound.captureStoppedWrites(20)).rejects.toMatchObject({
        code: "managed_pi_quiescence_unconfirmed",
      });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  },
  15_000,
);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const INTENT = {
  revision: 1,
  originalGoal: "Calculate a sum.",
  outcomes: [
    {
      id: "sum",
      statement: "Calculate a sum.",
      observableEvidence: "The Calculate action shows the sum.",
    },
  ],
};

const REQUEST = {
  schemaVersion: 1 as const,
  kind: "host_browser_request" as const,
  scenarios: (["wide", "compact"] as const).map((viewport) => ({
    id: `sum-${viewport}`,
    outcomeId: "sum",
    title: `${viewport} sum`,
    viewport,
    steps: [
      {
        action: "expect_visible" as const,
        target: { by: "role" as const, role: "button" as const, name: "Calculate" },
      },
    ],
  })),
};

const IDENTITY = {
  agentId: "checker_exact",
  provider: "claude/opus" as const,
  independenceClass: "anthropic-claude",
  generation: 7,
};

function result(rawText: string, identity = IDENTITY): StationRunResult {
  return {
    stationId: "station_checking",
    rawText,
    exitStatus: "completed",
    outcome: "completed",
    agentId: identity.agentId,
    generation: identity.generation,
    binding: identity.provider,
    resolvedBinding: identity,
  };
}

function requestEnvelope(
  request: unknown = REQUEST,
  issue: unknown = HOST_BROWSER_PHASE_1_BLOCKER.issue,
): string {
  return JSON.stringify({
    verdict: "needs_host_verification",
    blocking: [{ id: HOST_BROWSER_PHASE_1_BLOCKER.id, issue }],
    findings: [],
    hostVerificationRequest: request,
  });
}

const OVERLONG = requestEnvelope({
  ...REQUEST,
  scenarios: REQUEST.scenarios.map((scenario, index) => ({
    ...scenario,
    title: index === 0 ? "x".repeat(161) : scenario.title,
  })),
});

const MALFORMED_HOST_REQUEST =
  '{"verdict":"needs_host_verification","blocking":[{"id":"visual_inspection_unavailable","issue":"Browser access is unavailable here."}],"hostVerificationRequest":';

class Sequence implements StationExecutor {
  readonly calls: StationRunRequest[] = [];

  constructor(
    private readonly checkerResults: StationRunResult[],
    private readonly onChecker?: (request: StationRunRequest) => Promise<void>,
  ) {}

  async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
    this.calls.push(request);
    if (request.authority === "write") {
      await writeFile(path.join(request.cwd ?? "", "server.mjs"), "export const app = true;\n");
      return {
        stationId: request.stationId,
        rawText: '{"ok":true}',
        exitStatus: "completed",
        outcome: "completed",
      };
    }
    const next = this.checkerResults.shift();
    if (!next) throw new Error("Missing sequenced Checker result");
    await this.onChecker?.(request);
    return signal.aborted ? { ...next, exitStatus: "canceled" } : next;
  }

  async steer() {
    return { commandId: "unused", accepted: false };
  }
}

type HostOutcome =
  | "unavailable"
  | "missing"
  | "missing_diagnostic"
  | "ambiguous"
  | "passed"
  | "assertion"
  | "baseline"
  | "findings"
  | "mixed";

function hostService(outcomes: HostOutcome[] = [], validEvidence = true) {
  let runs = 0;
  const requests: string[] = [];
  const service: HostBrowserVerificationService = {
    parse: parseHostBrowserVerificationRequest,
    async load() {
      return null;
    },
    async run(input) {
      runs += 1;
      requests.push(input.requestDigest);
      return scenarioReceipt(input, outcomes.shift() ?? "unavailable");
    },
    async validate() {
      return validEvidence;
    },
  };
  return { service, runs: () => runs, requests };
}

async function fixture(
  checkerResults: StationRunResult[],
  options: {
    now?: () => number;
    timeoutMs?: number;
    hostOutcomes?: HostOutcome[];
    validEvidence?: boolean;
    onChecker?: (request: StationRunRequest) => Promise<void>;
    approvedIntent?: typeof INTENT;
    hostBrowserEvidence?: "required" | "none";
  } = {},
) {
  const repo = await mkdtemp(path.join(tmpdir(), "factory-host-request-correction-"));
  directories.push(repo);
  await initEmptyGitDirectory(repo);
  await execFileAsync("git", ["config", "user.email", "factory@test"], { cwd: repo });
  await execFileAsync("git", ["config", "user.name", "Factory"], { cwd: repo });
  const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot: repo });
  const inner = new Sequence(checkerResults, options.onChecker);
  const host = hostService(options.hostOutcomes, options.validEvidence);
  const approvedIntent = options.approvedIntent ?? INTENT;
  const bound = createBoundStationExecutor({
    inner,
    artifacts,
    knowledge: {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    },
    pack: pack.pack,
    packRoot: pack.root,
    factoryId: "factory_hostrequestcorrection",
    repoRoot: repo,
    approvedIntent: {
      schemaVersion: 1,
      factoryId: "factory_hostrequestcorrection",
      digest: intentContractDigest(approvedIntent),
      intent: approvedIntent,
    },
    hostBrowserVerification: host.service,
    ...(options.now ? { now: options.now } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.hostBrowserEvidence ? { hostBrowserEvidence: options.hostBrowserEvidence } : {}),
  });
  await bound.run(
    {
      stationId: "station_maker",
      skillId: "app-maker",
      provider: "codex/gpt-5.4",
      prompt: "write",
      outputSchema: { type: "object" },
      role: "implementation",
      sourceRole: "implementation",
      authority: "write",
    },
    new AbortController().signal,
  );
  return { repo, artifacts, bound, host, inner };
}

const CHECKER_REQUEST: StationRunRequest = {
  stationId: "station_checking",
  skillId: "app-checker",
  provider: "claude/opus",
  prompt: "check",
  outputSchema: { type: "object" },
  role: "checking",
  sourceRole: "checking",
  authority: "verify",
  freshSession: true,
  authorIndependenceClass: "openai-codex",
};

test("a native-format product rejection needs no fabricated Host request or correction", async () => {
  const rejection = {
    verdict: "reject",
    blocking: ["The Add button does not increment the counter."],
    hostVerificationRequest: null,
  };
  const setup = await fixture([result(JSON.stringify(rejection))]);
  try {
    const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
    expect(JSON.parse(final.rawText)).toEqual({
      ...rejection,
      blocking: ["Maker missed: The Add button does not increment the counter."],
    });
    expect(setup.host.runs()).toBe(0);
    expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
  } finally {
    await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
  }
});

describe("bounded host-request correction", () => {
  const correctedRequest = {
    ...REQUEST,
    scenarios: REQUEST.scenarios.map((scenario) => ({
      ...scenario,
      steps: [{ action: "expect_visible", target: { by: "role", role: "button", name: "Add" } }],
    })),
  };
  const accept = () =>
    result('{"verdict":"accept","blocking":[],"findings":[]}', {
      ...IDENTITY,
      agentId: "checker_fresh_review",
      generation: 8,
    });
  const totalStepRequest = {
    ...REQUEST,
    scenarios: ([6, 9, 6, 5, 7] as const).map((stepCount, index) => ({
      ...REQUEST.scenarios[index % REQUEST.scenarios.length]!,
      id: `sum-${index}`,
      steps: Array.from({ length: stepCount }, () => ({
        action: "expect_visible" as const,
        target: { by: "role" as const, role: "button" as const, name: "Calculate" },
      })),
    })),
  };

  test("corrects the live unsupported image role with precise guidance on the same Checker", async () => {
    const malformed = {
      ...REQUEST,
      scenarios: REQUEST.scenarios.map((scenario) => ({
        ...scenario,
        steps: [{ action: "expect_visible", target: { by: "role", role: "img" } }],
      })),
    };
    const setup = await fixture(
      [result(requestEnvelope(malformed)), result(requestEnvelope()), accept()],
      { hostOutcomes: ["passed"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(3);
      expect(calls[1]).toMatchObject({
        repairAgentId: IDENTITY.agentId,
        repairAgentGeneration: IDENTITY.generation,
        freshSession: false,
      });
      expect(calls[1]?.resumeNote).toContain("name is required");
      expect(calls[1]?.resumeNote).toContain("button, link, textbox");
      expect(calls[1]?.resumeNote).toContain("img");
      expect(calls[1]?.resumeNote).toContain("expect_text");
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText)).toMatchObject({
        verdict: "accept",
        hostVerificationEvidence: { receipt: { status: "passed" } },
      });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  }, 15_000);

  test("requires host evidence after an initial direct Checker accept", async () => {
    const setup = await fixture(
      [
        result('{"verdict":"accept","blocking":[],"findings":[]}'),
        result(requestEnvelope()),
        accept(),
      ],
      { hostOutcomes: ["passed"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(3);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")[1]).toMatchObject({
        repairAgentId: IDENTITY.agentId,
        repairAgentGeneration: IDENTITY.generation,
        freshSession: false,
      });
      expect(
        setup.inner.calls.filter((call) => call.authority === "verify")[1]?.resumeNote,
      ).toContain("verdict needs_host_verification");
      expect(
        setup.inner.calls.filter((call) => call.authority === "verify")[1]?.resumeNote,
      ).not.toContain("Do not change the verdict to bypass required host evidence.");
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText)).toMatchObject({
        verdict: "accept",
        hostVerificationEvidence: { receipt: { status: "passed" } },
      });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  }, 15_000);

  test("an elaborated exact-ID blocker reaches the host without spending correction", async () => {
    const issue = `${HOST_BROWSER_PHASE_1_BLOCKER.issue} ${"x".repeat(233)}`;
    expect(issue).toHaveLength(305);
    const setup = await fixture([result(requestEnvelope(REQUEST, issue)), accept()], {
      hostOutcomes: ["passed"],
    });
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText)).toMatchObject({
        verdict: "accept",
        hostVerificationEvidence: { receipt: { status: "passed" } },
      });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test.each([
    ["a repeated direct accept", result('{"verdict":"accept","blocking":[]}')],
    ["a malformed correction", result('{"verdict":"needs_host_verification"}')],
  ])("exhausts the mandatory host phase after %s", async (_caseName, correction) => {
    const setup = await fixture([result('{"verdict":"accept","blocking":[]}'), correction]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final.exitStatus).toBe("failed");
      expect(JSON.parse(final.rawText).code).toBe("host_verification_request_exhausted");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("rejects a changed Checker identity before mandatory host evidence", async () => {
    const setup = await fixture([
      result('{"verdict":"accept","blocking":[]}'),
      result(requestEnvelope(), { ...IDENTITY, generation: 8 }),
    ]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(setup.host.runs()).toBe(0);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("a restored completed Checker response cannot grant another Host check or final turn past the recorded deadline", async () => {
    const setup = await fixture([result(requestEnvelope()), accept()], {
      now: () => 1000,
      timeoutMs: 10000,
      hostOutcomes: ["passed"],
    });
    try {
      const final = await setup.bound.run(
        { ...CHECKER_REQUEST, recoveryDeadline: { kind: "recorded", at: 999 } },
        new AbortController().signal,
      );
      expect(final.exitStatus).toBe("failed");
      expect(setup.host.runs()).toBe(0);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
      expect(JSON.parse(final.rawText).message).toContain("original station deadline");
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("does not correct the mandatory host phase after its original deadline", async () => {
    const setup = await fixture([result('{"verdict":"accept","blocking":[]}')], {
      now: () => 1_000,
      timeoutMs: 0,
    });
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("restores a source mutation by the mandatory correction so host verification can run", async () => {
    const setup = await fixture(
      [result('{"verdict":"accept","blocking":[]}'), result(requestEnvelope()), accept()],
      {
        hostOutcomes: ["passed"],
        onChecker: async (request) => {
          if (request.repairAgentId) {
            await writeFile(
              path.join(request.cwd!, "server.mjs"),
              "export const changed = true;\n",
            );
          }
        },
      },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
      expect(setup.host.runs()).toBe(1);
      const checkerCwd = setup.inner.calls.filter((call) => call.authority === "verify")[0]?.cwd;
      await expect(readFile(path.join(checkerCwd!, "server.mjs"), "utf8")).resolves.toBe(
        "export const app = true;\n",
      );
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("restores a source mutation before mandatory correction dispatch", async () => {
    const setup = await fixture(
      [result('{"verdict":"accept","blocking":[]}'), result(requestEnvelope()), accept()],
      {
        hostOutcomes: ["passed"],
        onChecker: async (request) => {
          if (!request.repairAgentId && !request.resumeNote) {
            await writeFile(
              path.join(request.cwd!, "server.mjs"),
              "export const changed = true;\n",
            );
          }
        },
      },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(3);
      expect(setup.host.runs()).toBe(1);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("shares mandatory correction budget with a valid request whose targets are missing", async () => {
    const setup = await fixture(
      [result('{"verdict":"accept","blocking":[]}'), result(requestEnvelope())],
      { hostOutcomes: ["missing"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(JSON.parse(final.rawText).code).toBe("host_verification_request_exhausted");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(1);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("preserves a direct Checker reject without mandatory correction", async () => {
    const rejection = result(
      '{"verdict":"reject","blocking":[{"issue":"The product does not meet the requirement."}]}',
    );
    const setup = await fixture([rejection]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(JSON.parse(final.rawText)).toMatchObject({
        verdict: "reject",
        blocking: [{ issue: expect.stringContaining("product does not meet") }],
      });
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test.each(["missing", "ambiguous", "missing_diagnostic"] as const)(
    "corrects a %s target once, reruns host evidence, then asks a fresh Checker",
    async (failure) => {
      const setup = await fixture(
        [result(requestEnvelope()), result(requestEnvelope(correctedRequest)), accept()],
        { hostOutcomes: [failure, "passed"] },
      );
      try {
        const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
        const calls = setup.inner.calls.filter((call) => call.authority === "verify");
        expect(calls[1]).toMatchObject({
          repairAgentId: IDENTITY.agentId,
          repairAgentGeneration: IDENTITY.generation,
          providerPin: "required",
          freshSession: false,
        });
        expect(calls[1]?.resumeNote).toContain("sum-wide");
        expect(calls[1]?.resumeNote).toContain("step 0");
        expect(calls[1]?.resumeNote).toContain(
          `Original complete request (JSON):\n${JSON.stringify(REQUEST)}`,
        );
        expect(calls[1]?.resumeNote).toContain(
          "Preserve every unaffected step, target, assertion, scenario id, outcome and order.",
        );
        // The correction names the Checker's own failed target so it does not repeat the guess.
        expect(calls[1]?.resumeNote).toContain(
          `${failure === "missing_diagnostic" ? "missing" : failure} accessible target role=button name="Calculate"`,
        );
        if (failure === "missing_diagnostic")
          expect(calls[1]?.resumeNote).toContain(
            "This scenario stopped here; later steps did not run.",
          );
        expect(calls[2]).toMatchObject({ freshSession: true, repairAgentId: undefined });
        expect(setup.host.runs()).toBe(2);
        expect(new Set(setup.host.requests).size).toBe(2);
        expect(JSON.parse(final.rawText)).toMatchObject({
          verdict: "accept",
          hostVerificationEvidence: { receipt: { status: "passed" } },
        });
      } finally {
        await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
      }
    },
  );

  test("final review identifies the immutable worktree instead of the parent checkout as its product source", async () => {
    const setup = await fixture([result(requestEnvelope()), accept()], {
      hostOutcomes: ["passed"],
    });
    try {
      await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(2);
      const final = calls[1]!;
      expect(final.cwd).toBeTruthy();
      expect(final.cwd).not.toBe(setup.repo);
      expect(final.resumeNote).toContain(JSON.stringify(final.cwd));
      expect(final.resumeNote).toContain("product source, tests, and documentation");
      expect(final.resumeNote).toContain("Confirm a missing file in this captured directory");
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("final Checker receives the exact failed request step and cannot infer an unrun click failed", async () => {
    const request = structuredClone(REQUEST);
    const setup = await fixture(
      [
        result(requestEnvelope(request)),
        result(
          '{"verdict":"reject","blocking":["Observed host assertion failed; later actions were not run."]}',
          { ...IDENTITY, agentId: "fresh-checker", generation: 8 },
        ),
      ],
      { hostOutcomes: ["assertion"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(2);
      expect(calls[1]?.resumeNote).toContain("Executed request: /tmp/request.json");
      expect(calls[1]?.resumeNote).toContain(
        'Failed scenario sum-wide, step 0: {"action":"expect_visible","target":{"by":"role","role":"button","name":"Calculate"}}',
      );
      expect(calls[1]?.resumeNote).toContain(
        "Later steps were not executed; do not report an unrun click or assertion as failed.",
      );
      expect(JSON.parse(final.rawText).verdict).toBe("reject");
      expect(setup.host.runs()).toBe(1);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("shares one correction budget across schema and missing-target failures", async () => {
    const setup = await fixture([result(OVERLONG), result(requestEnvelope()), accept()], {
      hostOutcomes: ["missing"],
    });
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(JSON.parse(final.rawText).message).toContain("Retry the Checker");
      expect(JSON.parse(final.rawText).code).toBe("host_verification_request_exhausted");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(1);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("uses one correction for path to equals while documentation stays on the host baseline", async () => {
    const retainedIntent = {
      ...INTENT,
      outcomes: [
        ...INTENT.outcomes,
        {
          id: "design_system_documented",
          statement:
            "The product's design system is documented in docs/design.md from the staged local evidence.",
          observableEvidence:
            "docs/design.md cites the staged evidence, records the selected direction, and documents its design system.",
        },
      ],
    };
    const invalidPathRequest = structuredClone(REQUEST) as unknown as {
      schemaVersion: 1;
      kind: "host_browser_request";
      scenarios: Array<{
        id: string;
        outcomeId: string;
        title: string;
        viewport: "wide" | "compact";
        steps: unknown[];
      }>;
    };
    invalidPathRequest.scenarios[0]!.steps = [{ action: "expect_url_path", path: "/" }];
    const corrected = structuredClone(REQUEST) as unknown as typeof invalidPathRequest;
    corrected.scenarios[0]!.steps = [{ action: "expect_url_path", equals: "/" }];
    const setup = await fixture(
      [result(requestEnvelope(invalidPathRequest)), result(requestEnvelope(corrected)), accept()],
      { approvedIntent: retainedIntent, hostOutcomes: ["passed"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(3);
      expect(calls.filter((call) => call.repairAgentId)).toHaveLength(1);
      expect(calls[1]?.resumeNote).toContain('Unrecognized key: "path"');
      expect(calls[1]?.resumeNote).not.toContain('replace "equals":"true"');
      expect(calls[1]?.resumeNote).not.toContain("Count every scenario's steps.length");
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("guides an aggregate 33-step request to a valid 32-step repair", async () => {
    const repairedRequest = {
      ...totalStepRequest,
      scenarios: totalStepRequest.scenarios.map((scenario, index) =>
        index === 4 ? { ...scenario, steps: scenario.steps.slice(0, -1) } : scenario,
      ),
    };
    const setup = await fixture(
      [
        result(requestEnvelope(totalStepRequest)),
        result(requestEnvelope(repairedRequest)),
        accept(),
      ],
      { hostOutcomes: ["passed"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(3);
      expect(calls.filter((call) => call.repairAgentId)).toHaveLength(1);
      expect(calls[1]?.resumeNote).toContain("Count every scenario's steps.length");
      expect(calls[1]?.resumeNote).toContain("sum at most 32");
      expect(calls[1]?.resumeNote).toContain("approved outcome coverage");
      expect(calls[1]?.resumeNote).toContain("wide and compact");
      expect(calls[1]?.resumeNote).toContain("same-scenario reload persistence");
      expect(calls[1]?.resumeNote).toContain("Do not resend unchanged JSON");
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("exhausts one correction when a 33-step request is resent unchanged", async () => {
    const request = requestEnvelope(totalStepRequest);
    const setup = await fixture([result(request), result(request)]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(2);
      expect(calls.filter((call) => call.repairAgentId)).toHaveLength(1);
      expect(calls[1]?.resumeNote).toContain("Count every scenario's steps.length");
      expect(JSON.parse(final.rawText).code).toBe("host_verification_request_exhausted");
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("points a string-valued checkbox expectation to an unquoted JSON boolean", async () => {
    const invalidBooleanRequest = {
      ...REQUEST,
      scenarios: REQUEST.scenarios.map((scenario, index) => ({
        ...scenario,
        steps:
          index === 0
            ? [
                {
                  action: "expect_checked",
                  target: { by: "role", role: "checkbox", name: "Task complete" },
                  equals: "true",
                },
              ]
            : scenario.steps,
      })),
    };
    const correctedBooleanRequest = {
      ...invalidBooleanRequest,
      scenarios: invalidBooleanRequest.scenarios.map((scenario, index) => ({
        ...scenario,
        steps:
          index === 0
            ? [
                {
                  action: "expect_checked",
                  target: { by: "role", role: "checkbox", name: "Task complete" },
                  equals: true,
                },
              ]
            : scenario.steps,
      })),
    };
    const setup = await fixture(
      [
        result(requestEnvelope(invalidBooleanRequest)),
        result(requestEnvelope(correctedBooleanRequest)),
        accept(),
      ],
      { hostOutcomes: ["passed"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const calls = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(calls).toHaveLength(3);
      expect(calls.filter((call) => call.repairAgentId)).toHaveLength(1);
      expect(calls[1]?.resumeNote).toContain(
        "hostVerificationRequest.scenarios.0.steps.0.equals: Invalid input: expected boolean, received string",
      );
      expect(calls[1]?.resumeNote).toContain('replace "equals":"true" with "equals":true');
      expect(calls[1]?.resumeNote).toContain('and "equals":"false" with "equals":false');
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("reports the final parser reason after the one request correction is exhausted", async () => {
    const setup = await fixture([result(OVERLONG), result(OVERLONG)]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const parsed = JSON.parse(final.rawText);
      expect(parsed.code).toBe("host_verification_request_exhausted");
      expect(parsed.message).toContain("Final parser reason:");
      expect(parsed.message).toContain("failed the bounded request contract");
      expect(parsed.message).not.toContain("x".repeat(50));
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("stops repeated missing targets at the Checker without routing a product rejection", async () => {
    const setup = await fixture(
      [result(requestEnvelope()), result(requestEnvelope(correctedRequest)), accept()],
      { hostOutcomes: ["missing", "missing"] },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(JSON.parse(final.rawText)).not.toHaveProperty("verdict");
      expect(JSON.parse(final.rawText).code).toBe("host_verification_request_exhausted");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(2);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test.each(["assertion", "baseline", "findings", "mixed"] as const)(
    "keeps a real %s failure on the product path",
    async (failure) => {
      const setup = await fixture([result(requestEnvelope()), accept()], {
        hostOutcomes: [failure],
      });
      try {
        const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
        expect(JSON.parse(final.rawText)).toMatchObject({
          verdict: "reject",
          blocking: [{ id: "host_verification_failed" }],
        });
        expect(
          setup.inner.calls.filter((call) => call.authority === "verify")[1]?.freshSession,
        ).toBe(true);
        expect(setup.host.runs()).toBe(1);
      } finally {
        await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
      }
    },
  );

  test("never repairs targets from tampered host evidence", async () => {
    const setup = await fixture([result(requestEnvelope()), accept()], {
      hostOutcomes: ["missing"],
      validEvidence: false,
    });
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(JSON.parse(final.rawText).blocking[0].id).toBe("visual_inspection_unavailable");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
      expect(setup.host.runs()).toBe(1);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("restores source changes during target correction so the next host check can run", async () => {
    const setup = await fixture(
      [result(requestEnvelope()), result(requestEnvelope(correctedRequest)), accept()],
      {
        hostOutcomes: ["missing", "passed"],
        onChecker: async (request) => {
          if (request.repairAgentId) {
            await writeFile(
              path.join(request.cwd!, "server.mjs"),
              "export const unauthorizedChange = true;\n",
            );
          }
        },
      },
    );
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(3);
      expect(setup.host.runs()).toBe(2);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  }, 15_000);

  test.each(["reject", "changed-identity", "invalid-request"] as const)(
    "preserves the %s boundary on target correction",
    async (kind) => {
      const correction =
        kind === "reject"
          ? result(
              '{"verdict":"reject","blocking":[{"issue":"The button is absent from the product."}]}',
            )
          : kind === "changed-identity"
            ? result(requestEnvelope(correctedRequest), { ...IDENTITY, generation: 8 })
            : result(requestEnvelope({ ...correctedRequest, arbitraryScript: "ignored" }));
      const setup = await fixture([result(requestEnvelope()), correction], {
        hostOutcomes: ["missing"],
      });
      try {
        const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
        if (kind === "reject") {
          expect(JSON.parse(final.rawText)).toMatchObject({
            verdict: "reject",
            blocking: [{ issue: expect.stringContaining("absent from the product") }],
          });
        } else {
          expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
        }
        expect(setup.host.runs()).toBe(1);
        expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      } finally {
        await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
      }
    },
  );

  test("repairs one overlong request on the exact Checker before opening the host", async () => {
    const setup = await fixture([result(OVERLONG), result(requestEnvelope())]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const correction = setup.inner.calls.filter((call) => call.authority === "verify")[1]!;
      expect(correction).toMatchObject({
        provider: IDENTITY.provider,
        providerPin: "required",
        independenceClass: IDENTITY.independenceClass,
        repairAgentId: IDENTITY.agentId,
        repairAgentGeneration: IDENTITY.generation,
        freshSession: false,
      });
      expect(correction.commandId).toMatch(/^factory:.*:host-request-correction:[a-f0-9]{64}$/);
      expect(correction.resumeNote).toContain("failed the bounded request contract");
      expect(correction.resumeNote).not.toContain("x".repeat(161));
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText).blocking[0].id).toBe("visual_inspection_unavailable");
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("repairs malformed JSON that explicitly requests host verification", async () => {
    const setup = await fixture([result(MALFORMED_HOST_REQUEST), result(requestEnvelope())]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(1);
      expect(JSON.parse(final.rawText).blocking[0].id).toBe("visual_inspection_unavailable");
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("preserves a provider failure from the malformed-request correction", async () => {
    const providerFailure = {
      category: "service" as const,
      detail: "The provider service is unavailable.",
      retryAt: null,
      retryHint: null,
      attempts: [],
    };
    const setup = await fixture([
      result(MALFORMED_HOST_REQUEST),
      { ...result("provider unavailable"), exitStatus: "failed", providerFailure },
    ]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", providerFailure });
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("charges the correction to the initial station deadline", async () => {
    const times = [0, 1_000, 1_250];
    const setup = await fixture([result(OVERLONG), result(requestEnvelope())], {
      now: () => times.shift() ?? 1_250,
      timeoutMs: 1_000,
    });
    try {
      await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      const [initial, correction] = setup.inner.calls.filter((call) => call.authority === "verify");
      expect(initial?.timeoutMs).toBe(1_000);
      expect(correction?.timeoutMs).toBe(750);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("does not dispatch a correction after the station deadline", async () => {
    const times = [0, 1_000, 2_000];
    const setup = await fixture([result(OVERLONG)], {
      now: () => times.shift() ?? 2_000,
      timeoutMs: 1_000,
    });
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(JSON.parse(final.rawText)).toMatchObject({
        code: "host_verification_required",
        message: expect.stringContaining("time budget"),
      });
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("accepts a same-Checker rejection without opening the host", async () => {
    const rejection = '{"verdict":"reject","blocking":[{"issue":"The sum is wrong."}]}';
    const setup = await fixture([result(OVERLONG), result(rejection)]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final.exitStatus).toBe("completed");
      expect(JSON.parse(final.rawText)).toMatchObject({
        verdict: "reject",
        blocking: [{ issue: expect.stringContaining("The sum is wrong.") }],
      });
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("treats a fenced product rejection as the Checker verdict", async () => {
    const rejection = [
      "Two requirement-backed defects remain.",
      "```json",
      '{"verdict":"reject","blocking":["The error state collapses the input."]}',
      "```",
    ].join("\n");
    const setup = await fixture([result(rejection)]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final.exitStatus).toBe("completed");
      expect(final.rawText).toContain('"verdict":"reject"');
      expect(setup.host.runs()).toBe(0);
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("accepts a fenced same-Checker rejection without opening the host", async () => {
    const rejection = [
      "```json",
      '{"verdict":"reject","blocking":["The error state collapses the input."]}',
      "```",
    ].join("\n");
    const setup = await fixture([result(OVERLONG), result(rejection)]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final.exitStatus).toBe("completed");
      expect(final.rawText).toContain('"verdict":"reject"');
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("exhausts after one malformed correction without opening the host", async () => {
    const setup = await fixture([result(OVERLONG), result(OVERLONG)]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(JSON.parse(final.rawText).code).toBe("host_verification_request_exhausted");
      expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("fails closed for missing or changed correction identity", async () => {
    for (const results of [
      [{ ...result(OVERLONG), resolvedBinding: undefined }],
      [result(OVERLONG), result(requestEnvelope(), { ...IDENTITY, agentId: "checker_other" })],
    ]) {
      const setup = await fixture(results);
      try {
        const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
        expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
        expect(JSON.parse(final.rawText).code).toBe("host_verification_required");
        expect(setup.host.runs()).toBe(0);
      } finally {
        await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
      }
    }
  });

  test("keeps arbitrary browser capabilities invalid after the one correction", async () => {
    const unsafe = JSON.parse(JSON.stringify(REQUEST)) as {
      scenarios: Array<{ steps: Array<Record<string, unknown>> }>;
    };
    unsafe.scenarios[0].steps[0].selector = "button";
    const setup = await fixture([result(OVERLONG), result(requestEnvelope(unsafe))]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });

  test("propagates cancellation from the correction turn", async () => {
    const setup = await fixture([
      result(OVERLONG),
      { ...result(requestEnvelope()), exitStatus: "canceled" },
    ]);
    try {
      const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
      expect(final.exitStatus).toBe("canceled");
      expect(setup.host.runs()).toBe(0);
    } finally {
      await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
    }
  });
});

function unavailableReceipt(
  input: Parameters<HostBrowserVerificationService["run"]>[0],
): HostBrowserVerificationResult {
  return {
    receipt: {
      schemaVersion: 1,
      kind: "host_browser_receipt",
      factoryId: input.factoryId,
      stationId: input.stationId,
      captureDigest: input.captureDigest,
      requestDigest: input.requestDigest,
      runner: "chrome-cdp",
      status: "unavailable",
      start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: null },
      scenarios: [],
      artifactUnchanged: true,
      findings: ["Chrome unavailable."],
    },
    receiptPath: "/tmp/factory-host-evidence/receipt.v1.json",
    evidence: {
      schemaVersion: 1,
      storeKey: "a".repeat(64),
      request: { path: "/tmp/request.json", bytes: 1, sha256: "b".repeat(64) },
      receipt: {
        path: "/tmp/factory-host-evidence/receipt.v1.json",
        bytes: 1,
        sha256: "c".repeat(64),
      },
      screenshots: [],
    },
  };
}

function scenarioReceipt(
  input: Parameters<HostBrowserVerificationService["run"]>[0],
  outcome: HostOutcome,
): HostBrowserVerificationResult {
  const host = unavailableReceipt(input);
  if (outcome === "unavailable") return host;
  host.receipt.status = outcome === "passed" ? "passed" : "failed";
  host.receipt.start.httpStatus = 200;
  host.receipt.findings = outcome === "findings" ? ["The host found a product defect."] : [];
  host.receipt.appBaseline = {
    profile: "app-maker-checker.v1",
    status: outcome === "baseline" ? "failed" : "passed",
    tests: {
      status: outcome === "baseline" ? "failed" : "passed",
      command: ["npm", "test"],
      detail: "Fixture tests",
    },
    docs: { status: "passed", paths: ["README.md"], findings: [] },
    productLook: { status: "passed", detail: "Fixture product look" },
  };
  host.receipt.scenarios = input.request.scenarios.map((scenario, index) => ({
    id: scenario.id,
    outcomeId: scenario.outcomeId,
    viewport: { width: scenario.viewport === "wide" ? 1280 : 390, height: 800 },
    status: outcome === "passed" || index > 0 ? "passed" : "failed",
    observations: [
      {
        step: 0,
        passed: outcome === "passed" || index > 0,
        detail:
          outcome === "assertion"
            ? "The requested text did not match."
            : outcome === "ambiguous"
              ? "The requested accessible target was ambiguous."
              : outcome === "passed" || index > 0
                ? "The target was visible."
                : "The requested accessible target was not visible.",
      },
    ],
    screenshot: {
      path: `/tmp/${scenario.id}.png`,
      width: 1280,
      height: 800,
      bytes: 1,
      sha256: "d".repeat(64),
    },
  }));
  if (outcome === "missing_diagnostic")
    host.receipt.scenarios[0]!.observations[0]!.detail =
      'The requested accessible target was not visible. Step 0: {"action":"expect_visible","target":{"by":"role","role":"button","name":"Calculate"}}. This scenario stopped here; later steps did not run.';
  if (outcome === "mixed") {
    host.receipt.scenarios[1]!.status = "failed";
    host.receipt.scenarios[1]!.observations = [
      { step: 0, passed: false, detail: "The requested text did not match." },
    ];
  }
  return host;
}

test("a plan-declared none skips the mandatory host phase for the whole pack", async () => {
  const setup = await fixture([result('{"verdict":"accept","blocking":[],"findings":[]}')], {
    hostOutcomes: ["passed"],
    hostBrowserEvidence: "none",
  });
  try {
    const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
    expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    expect(setup.host.runs()).toBe(0);
    expect(final.exitStatus).toBe("completed");
    expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
  } finally {
    await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
  }
}, 15_000);

test("a file-only product needs no host-browser request for a direct Checker accept", async () => {
  const noteIntent = {
    revision: 1,
    originalGoal: "Prove the note flow ran.",
    outcomes: [
      {
        id: "note_verification_product",
        statement: "NOTE.md file exists and proves both playbook steps ran.",
        observableEvidence: "NOTE.md file contains exactly 'playbook step one done'.",
      },
    ],
  };
  const { hostBrowserCoverableOutcomeIds } = await import("./host-browser-verification.server");
  expect(hostBrowserCoverableOutcomeIds(noteIntent as never)).toEqual([]);
  const setup = await fixture([result('{"verdict":"accept","blocking":[],"findings":[]}')], {
    approvedIntent: noteIntent,
  });
  try {
    const final = await setup.bound.run(CHECKER_REQUEST, new AbortController().signal);
    expect(setup.inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    expect(setup.host.runs()).toBe(0);
    expect(final.exitStatus).toBe("completed");
    expect(JSON.parse(final.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
  } finally {
    await setup.artifacts.disposeFactory("factory_hostrequestcorrection");
  }
}, 15_000);

test("process-only outcomes are not browser-coverable", async () => {
  const { hostBrowserCoverableOutcomeIds } = await import("./host-browser-verification.server");
  const intent = {
    revision: 1,
    originalGoal: "Prove the note flow ran.",
    outcomes: [
      {
        id: "note_step_one_output",
        statement: "NOTE.md file exists with exact single-line content 'playbook step one done'",
        observableEvidence:
          "NOTE.md file readable with exactly that line, no extra whitespace or lines",
      },
      {
        id: "step_two_independent_confirmation",
        statement:
          "Step two independently reads NOTE.md and replies with exactly 'playbook step two confirmed'",
        observableEvidence:
          "Step two execution produces exact output 'playbook step two confirmed', no extra whitespace or lines",
      },
      {
        id: "flow_executes_end_to_end",
        statement:
          "Both steps execute without errors to verify the scripted two-step note flow works end to end",
        observableEvidence:
          "No errors during step one or step two execution, flow completes successfully",
      },
      {
        id: "verification_independent",
        statement: "Independent verification confirms NOTE.md content without modifying the file",
        observableEvidence:
          "Verification step runs and reports success; NOTE.md remains unmodified",
      },
    ],
  };
  expect(hostBrowserCoverableOutcomeIds(intent as never)).toEqual([]);

  const contractNoUi = {
    revision: 1,
    originalGoal: "Prove the note flow ran.",
    outcomes: [
      {
        id: "note_created",
        statement:
          "NOTE.md file is created in the workspace root with exactly one line 'playbook step one done'",
        observableEvidence: "The NOTE.md file exists and contains exactly the specified line",
      },
      {
        id: "confirmation_replied",
        statement:
          "Independent confirmation step reads NOTE.md and outputs exactly 'playbook step two confirmed'",
        observableEvidence:
          "The confirm-note agent step produces output containing exactly that line",
      },
      {
        id: "verification_independent",
        statement: "Verification step independently confirms NOTE.md contains the expected line",
        observableEvidence:
          "The verify-note checker step reports successful independent verification",
      },
      {
        id: "flow_completes",
        statement: "All three playbook stages execute sequentially to completion without errors",
        observableEvidence:
          "Playbook execution log shows all three stages (write-note, confirm-note, verify-note) completed",
      },
    ],
  };
  expect(hostBrowserCoverableOutcomeIds(contractNoUi as never)).toEqual([]);
});
