import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import { appMakerCheckerPreset, softwarePrPreset } from "../assemblies/presets.shared";
import {
  intentContractDigest,
  loadApprovedIntent,
  pinApprovedIntent,
} from "../execution/approved-intent.server";
import { createFactoryService } from "../factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { APP_MAKER_CHECKER_TEMPLATE, MAINTENANCE_TEMPLATE } from "../templates/catalog.shared";
import { compileFactoryTemplate } from "../templates/compiler.server";
import { TEMPLATE_SNAPSHOT_FILE } from "../templates/snapshot.server";
import { factoryRoot } from "./git-common-dir.server";
import { appendEvent, loadFactory, withChecksum, writeSnapshotAtomic } from "./local-fs.server";
import type { ReviewSource } from "./review-branch.shared";
import {
  prepareOwnedReviewWorkspace,
  prepareOwnedReviewWorkspaceFromPromotion,
} from "./owned-review-workspace.server";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
async function fixture(reviewSource?: ReviewSource) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-linked-upgrade-"));
  roots.push(cwd);
  await exec("git", ["init"], { cwd });
  const gitCommonDir = path.join(cwd, ".git");
  const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = appMakerCheckerPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: bindings.map((item) => item.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const original = createFactoryService({ cwd, gitCommonDir, holderId: "first" });
  const compiled = compileFactoryTemplate({
    template: APP_MAKER_CHECKER_TEMPLATE,
    pack: pack.pack,
    assembly,
    bindings,
  });
  const started = await original.start({
    cwd,
    ...(reviewSource ? { reviewSource } : {}),
    workspaceId: "wks_parent",
    goal: "Keep the existing app and improve keyboard navigation",
    packId: pack.pack.id,
    assembly,
    bindings,
    planOverride: compiled.plan,
    template: APP_MAKER_CHECKER_TEMPLATE,
  });
  const intent = {
    revision: 1,
    originalGoal: started.goal,
    outcomes: [
      {
        id: "keyboard_navigation",
        statement: "The existing app supports keyboard navigation.",
        observableEvidence: "The primary task can be completed without a pointer.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId: started.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
  await mkdir(path.join(factoryRoot(gitCommonDir, started.factoryId), "receipts"), {
    recursive: true,
  });
  await writeFile(
    path.join(factoryRoot(gitCommonDir, started.factoryId), "receipts", "old.json"),
    '{"accepted":"old-source-only"}',
  );
  const delivered = await original.updateStatus(started.factoryId, "verified", "qa_delivered");
  const ledger = await original.ledger(started.factoryId);
  await original.shutdown();
  const oldDigest = `sha256:${"a".repeat(64)}` as const;
  await writeSnapshotAtomic(factoryRoot(gitCommonDir, delivered.factoryId), {
    ...ledger,
    packDigest: oldDigest,
    assembly: { ...ledger.assembly, packDigest: oldDigest },
  });
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "second" });
  return { cwd, gitCommonDir, pack, service, delivered, oldDigest };
}

test("verified review branch survives restart and linked continuation gets its own identity", async () => {
  const source = {
    kind: "pull_request" as const,
    number: 42,
    headOid: "a".repeat(40),
    remoteDigest: "b".repeat(64),
    sourceDigest: "c".repeat(64),
  };
  const { cwd, gitCommonDir, service, delivered } = await fixture(source);
  const parent = await service.ledger(delivered.factoryId);
  expect(parent.reviewBranch).toEqual({
    version: 1,
    source,
    branch: `pr-42-${delivered.factoryId}`,
  });
  const command = {
    id: "continue-pr",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const linked = await service.startLinked(delivered.factoryId, command);
  expect((await service.ledger(linked.factoryId)).reviewBranch).toEqual({
    version: 1,
    source,
    branch: `pr-42-${linked.factoryId}`,
  });
  await service.shutdown();
  const reopened = createFactoryService({ cwd, gitCommonDir, holderId: "reopened-pr" });
  expect((await reopened.ledger(delivered.factoryId)).reviewBranch).toEqual(parent.reviewBranch);
  expect((await reopened.ledger(linked.factoryId)).reviewBranch?.branch).toBe(
    `pr-42-${linked.factoryId}`,
  );
  expect((await reopened.startLinked(delivered.factoryId, command)).factoryId).toBe(
    linked.factoryId,
  );
  await reopened.shutdown();
});

test("only a recorded promotion exposes the review branch and survives restart", async () => {
  const source = { kind: "user_provided_issue" as const, identifier: "123" };
  const { cwd, gitCommonDir, service, delivered } = await fixture(source);
  const branch = `issue-123-${delivered.factoryId}`;
  expect((await service.snapshot(delivered.factoryId)).reviewBranch).toBeUndefined();
  await service.recordReviewPromotion(delivered.factoryId, branch, "a".repeat(40));
  expect((await service.snapshot(delivered.factoryId)).reviewBranch).toBe(branch);
  await expect(
    service.recordReviewPromotion(delivered.factoryId, branch, "b".repeat(40)),
  ).rejects.toMatchObject({ code: "review_promotion_conflict" });
  await service.shutdown();
  const reopened = createFactoryService({ cwd, gitCommonDir, holderId: "review-promotion-reopen" });
  expect((await reopened.snapshot(delivered.factoryId)).reviewBranch).toBe(branch);
  await reopened.shutdown();
});

test("a v1 event appended after a v2 event fails closed", async () => {
  const source = { kind: "user_provided_issue" as const, identifier: "123" };
  const { gitCommonDir, service, delivered } = await fixture(source);
  await service.shutdown();
  const prior = await loadFactory(gitCommonDir, delivered.factoryId);
  expect(prior.health).toBe("valid");
  const snapshot = prior.snapshot!;
  await appendEvent(
    factoryRoot(gitCommonDir, delivered.factoryId),
    withChecksum({
      sequence: snapshot.sequence + 1,
      factoryId: delivered.factoryId,
      epoch: snapshot.epoch,
      schemaVersion: 1,
      idempotencyKey: "old-writer",
      kind: "shutdown",
      payload: { status: snapshot.status },
    }),
  );
  expect((await loadFactory(gitCommonDir, delivered.factoryId)).health).toBe("unsupported_version");
});

test("a post-append reservation failure fences retry until verified journal recovery", async () => {
  const { cwd, gitCommonDir, service, delivered } = await requiredGenericFixture(false);
  const before = await service.ledger(delivered.factoryId);
  await service.shutdown();
  const ownership = {
    version: 1 as const,
    kind: "factory_owned_review_worktree" as const,
    sourceCwd: cwd,
    sourceRepoRoot: cwd,
    worktreeCwd: cwd,
    worktreeRoot: cwd,
    gitCommonDir,
    baseCommit: "a".repeat(40),
    requestId: "parent",
  };
  await writeSnapshotAtomic(factoryRoot(gitCommonDir, delivered.factoryId), {
    ...before,
    schemaVersion: 2,
    reviewWorkspaceOwnership: ownership,
    reviewPromotion: { branch: `factory/${delivered.factoryId}`, commit: "b".repeat(40) },
  });
  let releaseWrite!: () => void;
  let markEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const broken = createFactoryService({
    cwd,
    gitCommonDir,
    holderId: "reservation-failure",
    writeSnapshot: vi.fn(async () => {
      markEntered();
      await release;
      throw new Error("injected snapshot failure");
    }),
  });
  const command = {
    id: "continue-after-append",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const first = broken.reserveLinkedReview(delivered.factoryId, command, "project_test");
  await entered;
  const second = broken.reserveLinkedReview(delivered.factoryId, command, "project_test");
  const queuedStart = broken.startLinked(delivered.factoryId, command);
  const settled = Promise.allSettled([first, second, queuedStart]);
  releaseWrite();
  const results = await settled;
  expect(results).toEqual([
    expect.objectContaining({
      status: "rejected",
      reason: expect.objectContaining({ code: "factory_persistence_uncertain" }),
    }),
    expect.objectContaining({
      status: "rejected",
      reason: expect.objectContaining({ code: "factory_persistence_uncertain" }),
    }),
    expect.objectContaining({
      status: "rejected",
      reason: expect.objectContaining({ code: "factory_persistence_uncertain" }),
    }),
  ]);
  await broken.shutdown();
  const reopened = createFactoryService({ cwd, gitCommonDir, holderId: "reservation-recovery" });
  const reservation = await reopened.reserveLinkedReview(
    delivered.factoryId,
    command,
    "project_test",
  );
  expect(reservation.commandId).toBe(command.id);
  const loaded = await loadFactory(gitCommonDir, delivered.factoryId);
  expect(loaded.events.filter((event) => event.kind === "linked_review_reserved")).toHaveLength(1);
  await reopened.shutdown();
});

test("a second process cannot append while a Factory journal transaction is in flight", async () => {
  const { cwd, gitCommonDir, service, delivered } = await requiredGenericFixture(false);
  const before = await service.ledger(delivered.factoryId);
  await service.shutdown();
  const ownership = {
    version: 1 as const,
    kind: "factory_owned_review_worktree" as const,
    sourceCwd: cwd,
    sourceRepoRoot: cwd,
    worktreeCwd: cwd,
    worktreeRoot: cwd,
    gitCommonDir,
    baseCommit: "a".repeat(40),
    requestId: "parent",
  };
  await writeSnapshotAtomic(factoryRoot(gitCommonDir, delivered.factoryId), {
    ...before,
    schemaVersion: 2,
    reviewWorkspaceOwnership: ownership,
    reviewPromotion: { branch: `factory/${delivered.factoryId}`, commit: "b".repeat(40) },
  });
  const ready = path.join(cwd, "test-child-ready");
  const release = path.join(cwd, "test-child-release");
  const command = {
    id: "cross-process",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const script = `import {createFactoryService} from './src/factory-service.server.ts'; import {writeSnapshotAtomic} from './src/recovery/local-fs.server.ts'; import {writeFile,access} from 'node:fs/promises'; const p=JSON.parse(process.env.FACTORY_LOCK_TEST); (async()=>{const s=createFactoryService({cwd:p.cwd,gitCommonDir:p.gitCommonDir,holderId:'child-process',writeSnapshot:async(root,snapshot)=>{await writeFile(p.ready,'ready'); if(p.crash) process.kill(process.pid,'SIGKILL'); for(;;){try{await access(p.release);break}catch{await new Promise(r=>setTimeout(r,20))}} await writeSnapshotAtomic(root,snapshot)}}); await s.reserveLinkedReview(p.factoryId,p.command,'project_test'); await s.shutdown();})().catch(e=>{console.error(e);process.exitCode=1});`;
  const child = spawn("../Software-Factory-Core/node_modules/.bin/tsx", ["-e", script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      FACTORY_LOCK_TEST: JSON.stringify({
        cwd,
        gitCommonDir,
        ready,
        release,
        factoryId: delivered.factoryId,
        command,
      }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const childExit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  let errors = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    errors += chunk;
  });
  try {
    const deadline = Date.now() + 15_000;
    while (
      Date.now() < deadline &&
      !(await access(ready).then(
        () => true,
        () => false,
      ))
    ) {
      if (child.exitCode !== null) throw new Error(`Child exited before reservation: ${errors}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await access(ready);
    const competing = createFactoryService({ cwd, gitCommonDir, holderId: "competing-process" });
    await expect(
      competing.reserveLinkedReview(delivered.factoryId, command, "project_test"),
    ).rejects.toMatchObject({ code: "factory_transaction_busy" });
    await writeFile(release, "go");
    const exitCode = await childExit;
    expect(exitCode, errors).toBe(0);
    const reservation = await competing.reserveLinkedReview(
      delivered.factoryId,
      command,
      "project_test",
    );
    expect(reservation.commandId).toBe(command.id);
    const loaded = await loadFactory(gitCommonDir, delivered.factoryId);
    expect(loaded.events.filter((event) => event.kind === "linked_review_reserved")).toHaveLength(
      1,
    );
    await competing.shutdown();
    const crashReady = path.join(cwd, "test-crash-ready");
    const crashCommand = { ...command, id: "cross-process-crash" };
    const crashing = spawn("../Software-Factory-Core/node_modules/.bin/tsx", ["-e", script], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        FACTORY_LOCK_TEST: JSON.stringify({
          cwd,
          gitCommonDir,
          ready: crashReady,
          release,
          factoryId: delivered.factoryId,
          command: crashCommand,
          crash: true,
        }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const crashExit = new Promise<void>((resolve, reject) => {
      crashing.once("error", reject);
      crashing.once("exit", () => resolve());
    });
    await crashExit;
    await access(crashReady);
    const observer = createFactoryService({ cwd, gitCommonDir, holderId: "crash-observer" });
    await expect(
      observer.reserveLinkedReview(delivered.factoryId, crashCommand, "project_test"),
    ).rejects.toMatchObject({ code: "factory_transaction_busy" });
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}, 30_000);

test("review continuation reserves isolated children and replays the winning child after restart", async () => {
  const source = await mkdtemp(path.join(tmpdir(), "factory-linked-review-source-"));
  const home = await mkdtemp(path.join(tmpdir(), "factory-linked-review-home-"));
  roots.push(source, home);
  vi.stubEnv("OPENFACTORY_PARENT", await (await import("node:fs/promises")).realpath(home));
  await exec("git", ["init"], { cwd: source });
  await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    ],
    { cwd: source },
  );
  await writeFile(path.join(source, "user-notes.txt"), "preserve me");
  const entries: Array<{ id: string; workspaceDirectory: string; projectId: string }> = [];
  const host = {
    workspaces: {
      async create(input: { source: { path: string; projectId?: string } }) {
        const id = `workspace-${entries.length + 1}`;
        entries.push({
          id,
          workspaceDirectory: input.source.path,
          projectId: input.source.projectId ?? "project_test",
        });
        return { id, directory: input.source.path };
      },
      async list() {
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
    },
  };
  const parentWorkspace = await prepareOwnedReviewWorkspace({
    sourceCwd: source,
    requestId: "parent-review",
    host,
    title: "Parent",
    projectId: "project_test",
  });
  const gitCommonDir = parentWorkspace.ownership.gitCommonDir;
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const service = createFactoryService({
    cwd: parentWorkspace.cwd,
    gitCommonDir,
    holderId: "linked-review-parent",
  });
  const started = await service.start({
    cwd: parentWorkspace.cwd,
    workspaceId: parentWorkspace.workspaceId,
    goal: "Improve this change",
    packId: "pull-request.v1",
    assembly,
    bindings: [
      { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
    ],
    reviewSource: { kind: "user_provided_issue", identifier: "123" },
    reviewWorkspaceOwnership: parentWorkspace.ownership,
  });
  const branch = `issue-123-${started.factoryId}`;
  const commit = parentWorkspace.ownership.baseCommit;
  await exec("git", ["update-ref", `refs/heads/${branch}`, commit], { cwd: source });
  await service.recordReviewPromotion(started.factoryId, branch, commit);
  const delivered = await service.updateStatus(started.factoryId, "verified", "fixture_verified");
  const commandA = {
    id: "continue-a",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const commandB = {
    id: "continue-b",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const [reservationA, reservationB] = await Promise.all([
    service.reserveLinkedReview(started.factoryId, commandA, "project_test"),
    service.reserveLinkedReview(started.factoryId, commandB, "project_test"),
  ]);
  await expect(
    service.reserveLinkedReview(
      started.factoryId,
      { ...commandA, kind: "start_repair" },
      "project_test",
    ),
  ).rejects.toMatchObject({ code: "request_conflict" });
  await expect(
    service.reserveLinkedReview(
      started.factoryId,
      { ...commandA, expectedActivityRevision: 9 },
      "project_test",
    ),
  ).rejects.toMatchObject({ code: "request_conflict" });
  const prepare = (requestId: string) =>
    prepareOwnedReviewWorkspaceFromPromotion({
      parentCwd: parentWorkspace.cwd,
      parentOwnership: parentWorkspace.ownership,
      promotion: { branch, commit },
      requestId,
      host,
      title: "Child",
      projectId: "project_test",
    });
  const [childA, childB] = await Promise.all([
    prepare(reservationA.requestId),
    prepare(reservationB.requestId),
  ]);
  expect(childA.cwd).not.toBe(childB.cwd);
  const targetA = {
    cwd: childA.cwd,
    workspaceId: childA.workspaceId,
    projectId: "project_test",
    ownership: childA.ownership,
  };
  const targetB = {
    cwd: childB.cwd,
    workspaceId: childB.workspaceId,
    projectId: "project_test",
    ownership: childB.ownership,
  };
  await expect(
    service.startLinked(
      started.factoryId,
      { ...commandA, kind: "start_repair" },
      undefined,
      targetA,
    ),
  ).rejects.toMatchObject({ code: "review_continuation_unverified" });
  const linked = await service.startLinked(started.factoryId, commandA, undefined, targetA);
  expect(await service.ledger(linked.factoryId)).toMatchObject({
    cwd: childA.cwd,
    executionWorkspaceId: childA.workspaceId,
  });
  await expect(
    service.startLinked(started.factoryId, commandB, undefined, targetB),
  ).rejects.toMatchObject({ code: "stale_revision" });
  expect(
    (await service.startLinked(started.factoryId, commandA, undefined, targetA)).factoryId,
  ).toBe(linked.factoryId);
  await service.shutdown();
  const reopened = createFactoryService({
    cwd: parentWorkspace.cwd,
    gitCommonDir,
    holderId: "linked-review-reopen",
  });
  expect(await reopened.reserveLinkedReview(started.factoryId, commandA, "project_test")).toEqual(
    reservationA,
  );
  expect((await prepare(reservationA.requestId)).workspaceId).toBe(childA.workspaceId);
  expect(
    (await reopened.startLinked(started.factoryId, commandA, undefined, targetA)).factoryId,
  ).toBe(linked.factoryId);
  expect(await readFile(path.join(source, "user-notes.txt"), "utf8")).toBe("preserve me");
  await reopened.shutdown();
}, 60_000);

test("user-provided issue identity persists across restart and linked continuation", async () => {
  const source = { kind: "user_provided_issue" as const, identifier: "ENG-123" };
  const { cwd, gitCommonDir, service, delivered } = await fixture(source);
  expect((await service.ledger(delivered.factoryId)).reviewBranch).toEqual({
    version: 1,
    source,
    branch: `issue-eng-123-${delivered.factoryId}`,
  });
  const command = {
    id: "continue-issue",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const linked = await service.startLinked(delivered.factoryId, command);
  await service.shutdown();
  const reopened = createFactoryService({ cwd, gitCommonDir, holderId: "reopened-issue" });
  expect((await reopened.ledger(delivered.factoryId)).reviewBranch?.source).toEqual(source);
  expect((await reopened.ledger(linked.factoryId)).reviewBranch).toEqual({
    version: 1,
    source,
    branch: `issue-eng-123-${linked.factoryId}`,
  });
  expect((await reopened.startLinked(delivered.factoryId, command)).factoryId).toBe(
    linked.factoryId,
  );
  await reopened.shutdown();
});

async function requiredGenericFixture(changedPack: boolean) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-linked-required-host-"));
  roots.push(cwd);
  await exec("git", ["init"], { cwd });
  const gitCommonDir = path.join(cwd, ".git");
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: bindings.map((item) => item.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const compiled = compileFactoryTemplate({
    template: MAINTENANCE_TEMPLATE,
    pack: pack.pack,
    assembly,
    bindings,
  });
  const first = createFactoryService({ cwd, gitCommonDir, holderId: "required-parent" });
  const started = await first.start({
    cwd,
    workspaceId: "wks_required_parent",
    goal: "Preserve the product identity while adding a persistent session note",
    packId: pack.pack.id,
    assembly,
    bindings,
    planOverride: { ...compiled.plan, hostBrowserEvidence: "required" },
    template: MAINTENANCE_TEMPLATE,
  });
  const intent = {
    revision: 1,
    originalGoal: started.goal,
    outcomes: [
      {
        id: "persistent_session_note",
        statement: "A saved session note remains visible after reload.",
        observableEvidence: "The note is visible at wide and compact viewports after reload.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId: started.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
  const delivered = await first.updateStatus(started.factoryId, "verified", "fixture_verified");
  const ledger = await first.ledger(started.factoryId);
  await first.shutdown();
  if (changedPack) {
    const oldDigest = `sha256:${"b".repeat(64)}` as const;
    await writeSnapshotAtomic(factoryRoot(gitCommonDir, delivered.factoryId), {
      ...ledger,
      packDigest: oldDigest,
      assembly: { ...ledger.assembly, packDigest: oldDigest },
    });
  }
  return {
    cwd,
    gitCommonDir,
    delivered,
    service: createFactoryService({ cwd, gitCommonDir, holderId: "required-child" }),
  };
}

test("old-pack continuation recompiles the pinned team, preserves parent evidence and retries the same linked run", async () => {
  const { cwd, gitCommonDir, pack, service, delivered, oldDigest } = await fixture();
  const command = {
    id: "continue-keyboard",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  const linked = await service.startLinked(delivered.factoryId, command);
  expect(linked.linkedFromFactoryId).toBe(delivered.factoryId);
  expect(linked.status).toBe("forming");
  expect(linked.goal).toBe(delivered.goal);
  const child = await service.ledger(linked.factoryId);
  expect(child.packDigest).toBe(pack.digest);
  expect(child.assembly.packDigest).toBe(pack.digest);
  expect(child.plan?.stations).toHaveLength(2);
  expect(child.executionWorkspaceId).toBe("wks_parent");
  const parentIntent = await loadApprovedIntent({ cwd, factoryId: delivered.factoryId });
  expect(parentIntent).not.toBeNull();
  expect(await loadApprovedIntent({ cwd, factoryId: linked.factoryId })).toEqual({
    ...parentIntent!,
    factoryId: linked.factoryId,
  });
  const parent = await service.ledger(delivered.factoryId);
  expect(parent.packDigest).toBe(oldDigest);
  expect(parent.status).toBe("verified");
  expect(parent.commandIds.filter((id) => id === command.id)).toHaveLength(1);
  await expect(
    readFile(
      path.join(factoryRoot(gitCommonDir, delivered.factoryId), "receipts", "old.json"),
      "utf8",
    ),
  ).resolves.toBe('{"accepted":"old-source-only"}');
  await service.shutdown();
  const reopened = createFactoryService({ cwd: child.cwd, gitCommonDir, holderId: "third" });
  expect((await reopened.startLinked(delivered.factoryId, command)).factoryId).toBe(
    linked.factoryId,
  );
  expect((await reopened.preflight()).factoryIds).toHaveLength(2);
  await expect(
    readFile(path.join(factoryRoot(gitCommonDir, linked.factoryId), "receipts", "old.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readFile(
      path.join(factoryRoot(gitCommonDir, delivered.factoryId), "receipts", "old.json"),
      "utf8",
    ),
  ).resolves.toBe('{"accepted":"old-source-only"}');
  await reopened.shutdown();
});

test.each([
  ["same-pack", false],
  ["changed-pack", true],
] as const)(
  "required Host PR continuation fails closed before sharing a checkout across %s recovery",
  async (_, changedPack) => {
    const { cwd, service, delivered } = await requiredGenericFixture(changedPack);
    const before = await service.ledger(delivered.factoryId);
    await expect(
      service.startLinked(delivered.factoryId, {
        id: `continue-required-${changedPack ? "changed" : "same"}`,
        kind: "continue_improving",
        expectedRevision: delivered.revision,
      }),
    ).rejects.toMatchObject({ code: "review_continuation_requires_new_workspace" });
    expect(await service.ledger(delivered.factoryId)).toEqual(before);
    expect((await service.preflight()).factoryIds).toEqual([delivered.factoryId]);
    const parentIntent = await loadApprovedIntent({ cwd, factoryId: delivered.factoryId });
    expect(parentIntent).not.toBeNull();
    await service.shutdown();
  },
);

test("stale continuation does not consume a command or create a new run", async () => {
  const { gitCommonDir, service, delivered } = await fixture();
  const before = await service.ledger(delivered.factoryId);
  await expect(
    service.startLinked(delivered.factoryId, {
      id: "stale",
      kind: "continue_improving",
      expectedRevision: delivered.revision - 1,
    }),
  ).rejects.toMatchObject({ code: "stale_revision" });
  expect(await service.ledger(delivered.factoryId)).toEqual(before);
  expect((await service.preflight()).factoryIds).toEqual([delivered.factoryId]);
  expect((await loadFactory(gitCommonDir, delivered.factoryId)).health).toBe("valid");
  await service.shutdown();
});

test("a failed continuation can retry the same command after restoring its missing template", async () => {
  const { gitCommonDir, service, delivered } = await fixture();
  const pinned = path.join(factoryRoot(gitCommonDir, delivered.factoryId), TEMPLATE_SNAPSHOT_FILE);
  await rename(pinned, `${pinned}.qa-backup`);
  const before = await service.ledger(delivered.factoryId);
  const command = {
    id: "retry-template",
    kind: "continue_improving" as const,
    expectedRevision: before.revision,
  };
  await expect(service.startLinked(delivered.factoryId, command)).rejects.toMatchObject({
    code: "template_snapshot_missing",
  });
  expect(await service.ledger(delivered.factoryId)).toEqual(before);
  expect((await service.preflight()).factoryIds).toEqual([delivered.factoryId]);
  await rename(`${pinned}.qa-backup`, pinned);
  const linked = await service.startLinked(delivered.factoryId, command);
  expect(linked.linkedFromFactoryId).toBe(delivered.factoryId);
  expect(linked.status).toBe("forming");
  await service.shutdown();
});

test("interrupted linked creation finishes the decision handoff before consuming the parent command", async () => {
  const { cwd, gitCommonDir, service, delivered } = await fixture();
  const decisions = path.join(factoryRoot(gitCommonDir, delivered.factoryId), "decisions");
  await mkdir(path.join(decisions, "invalid-directory"), { recursive: true });
  const command = {
    id: "retry-handoff",
    kind: "continue_improving" as const,
    expectedRevision: delivered.revision,
  };
  await expect(service.startLinked(delivered.factoryId, command)).rejects.toBeDefined();
  expect((await service.ledger(delivered.factoryId)).commandIds).not.toContain(command.id);
  const childId = (await service.preflight()).factoryIds.find((id) => id !== delivered.factoryId)!;
  expect(childId).toBeDefined();
  await service.shutdown();
  await rename(path.join(decisions, "invalid-directory"), path.join(decisions, ".qa-backup"));
  await writeFile(path.join(decisions, "requirements.json"), '{"keep":"keyboard navigation"}');
  const reopened = createFactoryService({ cwd, gitCommonDir, holderId: "resume-handoff" });
  await expect(
    reopened.startLinked(delivered.factoryId, {
      ...command,
      expectedRevision: delivered.revision - 1,
    }),
  ).rejects.toMatchObject({ code: "stale_revision" });
  const linked = await reopened.startLinked(delivered.factoryId, command);
  expect(linked.factoryId).toBe(childId);
  expect(
    await readFile(
      path.join(factoryRoot(gitCommonDir, childId), "decisions", "requirements.json"),
      "utf8",
    ),
  ).toBe('{"keep":"keyboard navigation"}');
  expect(
    (await reopened.ledger(delivered.factoryId)).commandIds.filter((id) => id === command.id),
  ).toHaveLength(1);
  expect((await reopened.preflight()).factoryIds).toHaveLength(2);
  await reopened.shutdown();
});

test("legacy execution workspace adoption is durable, single-owner and does not consume a command revision", async () => {
  const { cwd, gitCommonDir, service, delivered } = await fixture();
  const previous = await service.ledger(delivered.factoryId);
  await service.shutdown();
  await writeSnapshotAtomic(factoryRoot(gitCommonDir, delivered.factoryId), {
    ...previous,
    executionWorkspaceId: null,
  });
  const adopting = createFactoryService({ cwd, gitCommonDir, holderId: "adopter" });
  const beforeAdopt = await adopting.ledger(delivered.factoryId);
  await adopting.bindExecutionWorkspace(delivered.factoryId, "wks_reopened");
  await adopting.bindExecutionWorkspace(delivered.factoryId, "wks_reopened");
  const bound = await adopting.ledger(delivered.factoryId);
  expect(bound.executionWorkspaceId).toBe("wks_reopened");
  expect(bound.revision).toBe(previous.revision);
  expect(bound.sequence).toBe(beforeAdopt.sequence + 1);
  await expect(
    adopting.bindExecutionWorkspace(delivered.factoryId, "wks_wrong"),
  ).rejects.toMatchObject({ code: "workspace_conflict" });
  await adopting.shutdown();
  // Simulate losing only the snapshot write; replay must retain the binding.
  await writeSnapshotAtomic(factoryRoot(gitCommonDir, delivered.factoryId), {
    ...previous,
    executionWorkspaceId: null,
  });
  const replayed = createFactoryService({ cwd, gitCommonDir, holderId: "replayer" });
  expect((await replayed.ledger(delivered.factoryId)).executionWorkspaceId).toBe("wks_reopened");
  await replayed.shutdown();
});
