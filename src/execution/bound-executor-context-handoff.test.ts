import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { structuredResultDigest } from "../context-provenance.server";
import { expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { StationExecutor, StationRunRequest } from "../ports.shared";
import { createBoundStationExecutor } from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import type { ContextHandoffRecorder, PreparedContextSource } from "./context-handoffs.server";

const execFileAsync = promisify(execFile);

test("names only a verified staged source contract in the target initial request", async () => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-bound-context-"));
  await initEmptyGitDirectory(repoRoot);
  await mkdir(path.join(repoRoot, ".openfactory"), { recursive: true });
  const relative = ".openfactory/intent-contract.v1.json";
  const contract = JSON.stringify({
    revision: 1,
    originalGoal: "Add a CSV export",
    outcomes: [{ id: "csv", statement: "Export CSV", observableEvidence: "CSV downloads" }],
  });
  await writeFile(path.join(repoRoot, relative), contract);
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot });
  const sent: StationRunRequest[] = [];
  const registered: PreparedContextSource[][] = [];
  const inner: StationExecutor = {
    async run(request) {
      sent.push(request);
      return {
        stationId: request.stationId,
        rawText: '{"ok":true}',
        exitStatus: "completed",
        outcome: "completed",
      };
    },
    async steer() {
      return { commandId: "unused", accepted: false };
    },
  };
  const recorder: ContextHandoffRecorder = {
    register(_request, sources) {
      registered.push([...sources]);
    },
    async accepted() {},
  };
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
    factoryId: "factory_bound_context01",
    repoRoot,
    contextHandoffRecorder: recorder,
  });
  const request: StationRunRequest = {
    stationId: "station_approach",
    skillId: "approach-author",
    provider: "codex/gpt-5.4",
    prompt: "approach",
    outputSchema: { type: "object" },
    role: "approach",
    authority: "read",
    targetTaskGeneration: 1,
    contextDependencies: [
      {
        sourceStationId: "station_discovery",
        sourceRole: "discovery",
        sourceGeneration: 1,
        sourceResultDigest: structuredResultDigest(contract) ?? undefined,
      },
    ],
  };
  await bound.run(request, new AbortController().signal);
  expect(registered).toMatchObject([
    [{ sourceStationId: "station_discovery", sourcePath: relative, sourceKind: "contract" }],
  ]);
  expect(sent[0]?.contextHandoffNote).toContain(relative);
  expect(sent[0]?.contextHandoffNote).toContain(registered[0]?.[0]?.sourceDigest);

  registered.length = 0;
  sent.length = 0;
  await bound.run(
    {
      ...request,
      stationId: "station_approach_stale",
      targetTaskGeneration: 2,
      contextDependencies: [
        {
          sourceStationId: "station_discovery",
          sourceRole: "discovery",
          sourceGeneration: 2,
          sourceResultDigest:
            structuredResultDigest('{"revision":2,"originalGoal":"different"}') ?? undefined,
        },
      ],
    },
    new AbortController().signal,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]?.contextHandoffNote).toBeUndefined();
  expect(registered).toEqual([[]]);

  await writeFile(path.join(repoRoot, relative), "{corrupt");
  registered.length = 0;
  sent.length = 0;
  await bound.run(
    { ...request, stationId: "station_approach_retry", targetTaskGeneration: 2 },
    new AbortController().signal,
  );
  // PR guard stops this run because its required intent contract is no longer valid.
  expect(sent).toEqual([]);
  expect(registered).toEqual([]);
  expect(await readFile(path.join(repoRoot, relative), "utf8")).toBe("{corrupt");
});

test("restored Integration names both captured modules even when the second source was cherry-picked", async () => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-bound-context-modules-"));
  await initEmptyGitDirectory(repoRoot);
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot });
  const factoryId = "factory_bound_context_modules";
  const common = {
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
    factoryId,
    repoRoot,
  };
  const first = createBoundStationExecutor({
    ...common,
    inner: {
      async run(request) {
        const cwd = request.cwd ?? repoRoot;
        const name = request.stationId.endsWith("frontend") ? "frontend" : "backend";
        await writeFile(path.join(cwd, `${name}.mjs`), `export const ${name} = true;\n`);
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed" as const,
          outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
          generation: 7,
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    },
  });
  for (const name of ["backend", "frontend"]) {
    const result = await first.run(
      {
        stationId: `station_implementation_${name}`,
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: name,
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result, result.rawText).toMatchObject({ exitStatus: "completed" });
  }
  await artifacts.disposeFactory(factoryId);
  await mkdir(path.join(repoRoot, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(repoRoot, ".openfactory", "architecture-contract.v1.json"),
    JSON.stringify({
      revision: 1,
      intentDigest: "sha256:intent",
      modules: ["backend", "frontend"].map((name) => ({
        id: name,
        responsibility: name,
        writeScopes: [`${name}.mjs`],
        dependsOn: [],
        interfaces: [name],
        acceptanceChecks: [`${name}.test.ts`],
      })),
      sharedContracts: [],
      integrationOrder: ["backend", "frontend"],
      integrationChecks: ["integration.test.ts"],
    }),
  );

  const registered: PreparedContextSource[][] = [];
  let targetHead = "";
  const restored = createBoundStationExecutor({
    ...common,
    contextHandoffRecorder: {
      register(_request, sources) {
        registered.push([...sources]);
      },
      async accepted() {},
    },
    inner: {
      async run(request) {
        const cwd = request.cwd ?? repoRoot;
        targetHead = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
        expect(await readFile(path.join(cwd, "backend.mjs"), "utf8")).toContain("backend");
        expect(await readFile(path.join(cwd, "frontend.mjs"), "utf8")).toContain("frontend");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed" as const,
          outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    },
  });
  await restored.restoreCaptures();
  const integration = await restored.run(
    {
      stationId: "station_integration",
      skillId: "integration",
      provider: "codex/gpt-5.4",
      prompt: "integrate",
      outputSchema: { type: "object" },
      role: "integration",
      authority: "write",
      integrationWriterStationIds: [
        "station_implementation_backend",
        "station_implementation_frontend",
      ],
      targetTaskGeneration: 1,
      contextDependencies: ["backend", "frontend"].map((name) => ({
        sourceStationId: `station_implementation_${name}`,
        sourceRole: "implementation",
        sourceGeneration: 2,
        sourceProviderGeneration: 7,
      })),
    },
    new AbortController().signal,
  );
  expect(integration, integration.rawText).toMatchObject({ exitStatus: "completed" });
  expect(registered).toHaveLength(1);
  expect(registered[0]?.map((source) => source.sourceStationId)).toEqual([
    "station_implementation_backend",
    "station_implementation_frontend",
  ]);
  const frontend = registered[0]?.[1];
  expect(frontend?.sourceKind).toBe("capture");
  expect(targetHead).not.toBe(frontend?.sourcePath.slice(4));
  await expect(
    execFileAsync(
      "git",
      ["merge-base", "--is-ancestor", frontend?.sourcePath.slice(4) ?? "", targetHead],
      { cwd: repoRoot },
    ),
  ).rejects.toThrow();
  await artifacts.disposeFactory(factoryId);
});

test("a restored Checker receives the Maker capture identity in its initial request", async () => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-bound-context-checker-"));
  await initEmptyGitDirectory(repoRoot);
  const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot });
  const factoryId = "factory_bound_context_checker";
  const common = {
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
    factoryId,
    repoRoot,
  };
  const maker = createBoundStationExecutor({
    ...common,
    inner: {
      async run(request) {
        await writeFile(
          path.join(request.cwd ?? repoRoot, "server.mjs"),
          "export const ready = true;\n",
        );
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed" as const,
          outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
          generation: 7,
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    },
  });
  const made = await maker.run(
    {
      stationId: "station_maker",
      skillId: "app-maker",
      provider: "codex/gpt-5.4",
      prompt: "make",
      outputSchema: { type: "object" },
      role: "implementation",
      authority: "write",
    },
    new AbortController().signal,
  );
  expect(made.exitStatus).toBe("completed");
  const capture = maker.lastCapture();
  expect(capture?.commit).toBeTruthy();
  await artifacts.disposeFactory(factoryId);

  const registered: PreparedContextSource[][] = [];
  const checkerRequests: StationRunRequest[] = [];
  const checker = createBoundStationExecutor({
    ...common,
    contextHandoffRecorder: {
      register(_request, sources) {
        registered.push([...sources]);
      },
      async accepted() {},
    },
    inner: {
      async run(request) {
        checkerRequests.push(request);
        expect(await readFile(path.join(request.cwd ?? repoRoot, "server.mjs"), "utf8")).toContain(
          "ready",
        );
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed" as const,
          outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    },
  });
  await checker.restoreCaptures();
  await checker.run(
    {
      stationId: "station_checker",
      skillId: "app-checker",
      provider: "claude/opus",
      prompt: "check",
      outputSchema: { type: "object" },
      role: "checking",
      authority: "verify",
      targetTaskGeneration: 1,
      contextDependencies: [
        {
          sourceStationId: "station_maker",
          sourceRole: "implementation",
          sourceGeneration: 2,
          sourceProviderGeneration: 7,
        },
      ],
    },
    new AbortController().signal,
  );
  expect(registered).toMatchObject([
    [
      {
        sourceStationId: "station_maker",
        sourceGeneration: 2,
        sourceKind: "capture",
        sourcePath: `git:${capture?.commit}`,
      },
    ],
  ]);
  expect(checkerRequests[0]?.contextHandoffNote).toContain(`git:${capture?.commit}`);
  await artifacts.disposeFactory(factoryId);
});

test("the earlier stations ledger names captured changes and files missing from this workspace", async () => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-bound-ledger-"));
  await initEmptyGitDirectory(repoRoot);
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot });
  const factoryId = "factory_bound_ledger";
  const sent: StationRunRequest[] = [];
  const bound = createBoundStationExecutor({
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
    factoryId,
    repoRoot,
    inner: {
      async run(request) {
        sent.push(request);
        if (request.authority === "write") {
          const cwd = request.cwd ?? repoRoot;
          await mkdir(path.join(cwd, "src"), { recursive: true });
          await writeFile(path.join(cwd, "src", "store.mjs"), "export const store = [];\n");
        }
        return {
          stationId: request.stationId,
          rawText: '{"ok":true}',
          exitStatus: "completed" as const,
          outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
          generation: 1,
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    },
  });
  const made = await bound.run(
    {
      stationId: "station_implementation",
      skillId: "implementation",
      provider: "codex/gpt-5.4",
      prompt: "make",
      outputSchema: { type: "object" },
      role: "implementation",
      authority: "write",
    },
    new AbortController().signal,
  );
  expect(made, made.rawText).toMatchObject({ exitStatus: "completed" });
  await bound.run(
    {
      stationId: "station_handoff",
      skillId: "working-handoff",
      provider: "codex/gpt-5.4",
      prompt: "handoff",
      outputSchema: { type: "object" },
      role: "handoff",
      authority: "read",
      earlierStations: [
        {
          stationId: "station_research",
          role: "research",
          state: "finished",
          verdict: "ok",
          leaves: [".openfactory/component-research.v1.json", "docs/research.md"],
        },
        { stationId: "station_implementation", role: "implementation", state: "finished" },
      ],
    },
    new AbortController().signal,
  );
  expect(sent[1]?.earlierStations).toEqual([
    expect.objectContaining({
      stationId: "station_research",
      missing: [".openfactory/component-research.v1.json", "docs/research.md"],
    }),
    expect.objectContaining({
      stationId: "station_implementation",
      changed: expect.arrayContaining(["src/store.mjs"]),
    }),
  ]);
  await artifacts.disposeFactory(factoryId);
});

test("the earlier stations ledger lists what every generation of a station changed", async () => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-bound-ledger-gens-"));
  await initEmptyGitDirectory(repoRoot);
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot });
  const factoryId = "factory_bound_ledger_gens";
  const sent: StationRunRequest[] = [];
  let writes = 0;
  const bound = createBoundStationExecutor({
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
    factoryId,
    repoRoot,
    inner: {
      async run(request) {
        sent.push(request);
        let generation = 1;
        if (request.authority === "write") {
          writes += 1;
          generation = writes;
          const cwd = request.cwd ?? repoRoot;
          await mkdir(path.join(cwd, "src"), { recursive: true });
          const file = writes === 1 ? "store.mjs" : "view.mjs";
          await writeFile(path.join(cwd, "src", file), `export const n = ${writes};\n`);
          if (writes === 2) {
            // An agent may commit its own work; the capture then sits on top of that commit.
            await execFileAsync("git", ["add", "-A"], { cwd });
            await execFileAsync(
              "git",
              ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "agent work"],
              { cwd },
            );
            await mkdir(path.join(cwd, "docs"), { recursive: true });
            await writeFile(path.join(cwd, "docs", "plan.md"), "- [x] view\n");
          }
        }
        return {
          stationId: request.stationId,
          rawText: '{"ok":true}',
          exitStatus: "completed" as const,
          outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
          generation,
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    },
  });
  const make = {
    stationId: "station_implementation",
    skillId: "implementation",
    provider: "codex/gpt-5.4",
    prompt: "make",
    outputSchema: { type: "object" },
    role: "implementation",
    authority: "write" as const,
  };
  expect((await bound.run(make, new AbortController().signal)).exitStatus).toBe("completed");
  expect((await bound.run(make, new AbortController().signal)).exitStatus).toBe("completed");
  await bound.run(
    {
      stationId: "station_handoff",
      skillId: "working-handoff",
      provider: "codex/gpt-5.4",
      prompt: "handoff",
      outputSchema: { type: "object" },
      role: "handoff",
      authority: "read",
      earlierStations: [
        { stationId: "station_implementation", role: "implementation", state: "finished" },
      ],
    },
    new AbortController().signal,
  );
  const ledger = sent.at(-1)?.earlierStations?.[0];
  expect(ledger?.changed).toEqual(expect.arrayContaining(["src/store.mjs", "src/view.mjs"]));
  await artifacts.disposeFactory(factoryId);
});
