import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { userInfo } from "node:os";
import { constants, type Stats } from "node:fs";
import { lstat, realpath, open } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createOwnership, launchOwned } from "./runner-runtime/owned-launch.server.mjs";
import { parseDescriptor, parseManifest } from "./runner-runtime/protocol.server.mjs";
import {
  sha256,
  type ClockPorts,
  type AdmissionEnvelope,
  type VerifiedRuntime,
} from "./runtime.server";
import type { RunnerOriginal } from "./runner.server";

type Owner = Readonly<{ installId: string; hostId: string; workspaceId: string }>;
export interface ParentBridgeInput {
  readonly host: Readonly<{
    serverId: string;
    home: string;
    pluginId: string;
    installationId: string;
    packagedRuntime: Readonly<{ resourcesPath: string; nodeExecPath: string }> | null;
  }>;
  readonly jobRoot: string;
  readonly descriptorBytes: Buffer;
  readonly owner: Owner;
  readonly originalEnd: number;
}
type Identity = Readonly<{
  dev: number;
  ino: number;
  mode: number;
  uid: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  directory: boolean;
}>;
interface ToolSpec {
  command: "/usr/bin/codesign";
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  shell: false;
  detached: false;
  stdio: readonly ["pipe", "pipe", "pipe"];
}
interface Session {
  resolve(
    input: Readonly<{
      resourcesPath: string;
      nodeExecPath: string;
      platform: "darwin";
      arch: "arm64";
    }>,
  ): Promise<{ resourceDigest: string; version: string; adapterVersion: string }>;
  join(
    end: number,
  ): Promise<{ joined: boolean; uncertain: boolean; pendingIO: number; attestation: unknown }>;
  receipt(): unknown;
}
/** Private server construction only. Never expose these ports through RPC/config. */
export interface ParentBridgeConstruction {
  readonly platform: string;
  readonly arch: string;
  readonly uid: number;
  readonly userReadRoot: string;
  spawn(spec: ToolSpec): RunnerOriginal;
  importModule(url: string): Promise<unknown>;
  /** Private, passive diagnostic sink; production uses the fixed daemon log line. */
  parentTimingDiagnostic?: (row: Readonly<Record<string, unknown>>) => void;
  io?: {
    canonical(file: string, directory: boolean): Promise<Identity>;
    read(file: string, cap: number): Promise<Buffer>;
    pendingFD(): number;
  };
}
const PRODUCT = "open-Factory",
  TEAM = "W9YFTLP24W",
  IDENTIFIER = "app.openfactory.desktop";
const REQUIREMENT = `anchor apple generic and certificate leaf[subject.OU] = "${TEAM}" and identifier "${IDENTIFIER}"`;
const record = (v: unknown): Record<string, unknown> => {
  assert(v !== null && typeof v === "object" && !Array.isArray(v));
  return v as Record<string, unknown>;
};
const identity = (s: Stats): Identity => ({
  dev: s.dev,
  ino: s.ino,
  mode: s.mode,
  uid: s.uid,
  size: s.size,
  mtimeMs: s.mtimeMs,
  ctimeMs: s.ctimeMs,
  directory: s.isDirectory(),
});
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function production(): ParentBridgeConstruction {
  return {
    platform: process.platform,
    arch: process.arch,
    uid: process.getuid!(),
    userReadRoot: userInfo().homedir,
    spawn: (spec) =>
      spawn(spec.command, [...spec.args], {
        cwd: spec.cwd,
        env: spec.env,
        shell: false,
        detached: false,
        stdio: [...spec.stdio],
      }) as unknown as RunnerOriginal,
    importModule: (url) => import(url),
  };
}
/** One synchronous owner exists before any asynchronous filesystem/tool acquisition.
 * Only the authenticated sealed session is cached; every resolution is actual.
 * Work cancellation belongs to the runner; this proof lane keeps its original end.
 */
export function createParentRuntimeBridge(
  input: ParentBridgeInput,
  clock: ClockPorts,
  construction: ParentBridgeConstruction = production(),
) {
  input = Object.freeze({
    ...input,
    host: Object.freeze({
      ...input.host,
      packagedRuntime: input.host.packagedRuntime
        ? Object.freeze({ ...input.host.packagedRuntime })
        : null,
    }),
    owner: Object.freeze({ ...input.owner }),
  });
  const end = input.originalEnd,
    workEnd = end - 10000,
    descriptorBytes = Buffer.from(input.descriptorBytes);
  const pending = new Set<Promise<unknown>>(),
    originals: Promise<unknown>[] = [];
  const handles = new Set<Awaited<ReturnType<typeof open>>>();
  const ownership = createOwnership<RunnerOriginal>();
  let uncertain = false,
    failed = false,
    attempts = 0,
    toolAttempts = 0,
    initialization: Promise<void> | null = null,
    session: Session | null = null;
  let manifestBytes: Buffer | null = null,
    resourceDigest = "",
    bindingSha256 = "",
    buildExpectationsSha256 = "";
  let root = "",
    resources = "",
    helper = "",
    admission: Record<string, unknown> | null = null;
  let closing = false;
  let active = false,
    drain: Promise<{ joined: boolean; uncertain: boolean; pendingIO: number }> | null = null;
  type Stage =
    | "admission"
    | "roots"
    | "bootstrap"
    | "manifest"
    | "binding_bytes"
    | "binding_import"
    | "session_create"
    | "session_resolve"
    | "receipt"
    | "join"
    | "unknown";
  let diagnosticStage: Stage = "admission",
    firstFailureStage: Stage | null = null,
    firstFailureCategory: "assertion_refused" | "io_refused" | "other_refused" | null = null,
    activeOrdinal: number | null = null,
    resolveStart: number | null = null,
    joinStart: number | null = null,
    validatedAttestationSpent: number | null = null,
    validatedLedgerOrdinal: number | null = null,
    diagnosticSeq = 0,
    diagnosticDropped = 0;
  const diagnosticNumber = (value: number): number | null =>
    Number.isFinite(value) && Math.abs(value) <= 3600000 ? Math.trunc(value) : null;
  const diagnosticNow = (): number | null => {
    try {
      const value = clock.now();
      return Number.isFinite(value) && Number.isSafeInteger(Math.trunc(value)) ? value : null;
    } catch {
      return null;
    }
  };
  const failureCategory = (
    error: unknown,
  ): "assertion_refused" | "io_refused" | "other_refused" => {
    try {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "ERR_ASSERTION") return "assertion_refused";
      if (
        typeof code === "string" &&
        ["ENOENT", "EACCES", "EPERM", "EIO", "EBADF", "EMFILE", "ENFILE"].includes(code)
      )
        return "io_refused";
    } catch {
      // A hostile error getter is not an operational error.
    }
    return "other_refused";
  };
  const latchFailure = (error: unknown, stage: Stage = diagnosticStage): void => {
    if (firstFailureStage !== null) return;
    firstFailureStage = stage;
    firstFailureCategory = failureCategory(error);
  };
  const emitDiagnostic = (
    event: "resolve_start" | "resolve_returned" | "join_returned",
    ok: boolean | null,
  ): void => {
    try {
      if (diagnosticSeq >= 8) {
        diagnosticDropped = Math.min(9, diagnosticDropped + 1);
        return;
      }
      const now = diagnosticNow();
      const pendingFD = io.pendingFD();
      const pendingIO = pending.size;
      const bootstrapReturned = ownership.records.filter((item) => item.captured).length;
      const bootstrapClosed = ownership.records.filter((item) => item.closed).length;
      if (
        ![
          end,
          workEnd,
          pendingFD,
          pendingIO,
          bootstrapReturned,
          bootstrapClosed,
          toolAttempts,
        ].every((value) => Number.isSafeInteger(value) && value >= 0) ||
        (validatedAttestationSpent !== null && !Number.isSafeInteger(validatedAttestationSpent)) ||
        (validatedLedgerOrdinal !== null && !Number.isSafeInteger(validatedLedgerOrdinal))
      ) {
        diagnosticDropped = Math.min(9, diagnosticDropped + 1);
        return;
      }
      const row = Object.freeze({
        schemaVersion: 1,
        scope: "bridge",
        event,
        seq: diagnosticSeq + 1,
        ordinal: event === "join_returned" ? null : activeOrdinal,
        originalEnd: end,
        workEnd,
        elapsedMs: now === null ? null : diagnosticNumber(now - (end - 90000)),
        remainingWorkMs: now === null ? null : diagnosticNumber(workEnd - now),
        remainingEndMs: now === null ? null : diagnosticNumber(end - now),
        operationMs:
          event === "resolve_start" ||
          now === null ||
          (event === "join_returned" ? joinStart : resolveStart) === null
            ? null
            : diagnosticNumber(now - (event === "join_returned" ? joinStart! : resolveStart!)),
        facts: Object.freeze({
          ok,
          stage: diagnosticStage,
          firstFailureStage,
          firstFailureCategory,
          pendingIO,
          pendingFD,
          bootstrapReturned,
          bootstrapClosed,
          spentTotal: toolAttempts,
          validatedAttestationSpent,
          validatedLedgerOrdinal,
          failed,
          uncertain,
        }),
      });
      const line = `factory.rea.parent_timing ${JSON.stringify(row)}`;
      if (Buffer.byteLength(line, "utf8") + 1 > 640) {
        diagnosticDropped = Math.min(9, diagnosticDropped + 1);
        return;
      }
      diagnosticSeq++;
      if (construction.parentTimingDiagnostic) construction.parentTimingDiagnostic(row);
      else console.error(line);
    } catch {
      diagnosticDropped = Math.min(9, diagnosticDropped + 1);
    }
  };
  const rootIdentities = new Map<string, Identity>();
  const fence = (limit = workEnd) => assert(clock.now() < limit, "parent-runtime-deadline");
  function track<T>(original: Promise<T>): Promise<T> {
    originals.push(original);
    pending.add(original);
    void original.then(
      () => pending.delete(original),
      () => {
        pending.delete(original);
      },
    );
    return original;
  }
  async function bounded<T>(original: Promise<T>, limit = workEnd): Promise<T> {
    const retained = track(original);
    fence(limit);
    const v = await clock.wait(retained, limit);
    fence(limit);
    return v;
  }
  async function canonical(file: string, directory: boolean): Promise<Identity> {
    assert(
      path.isAbsolute(file) &&
        path.normalize(file) === file &&
        file !== "/" &&
        // eslint-disable-next-line no-control-regex -- Filesystem hints must reject C0 and DEL characters.
        !/[\x00-\x1f\x7f]/u.test(file),
    );
    let current = path.parse(file).root;
    const parts = file.slice(current.length).split(path.sep);
    for (const [index, name] of parts.entries()) {
      current = path.join(current, name);
      const s = await lstat(current);
      assert(
        !s.isSymbolicLink() &&
          (index < parts.length - 1 || directory ? s.isDirectory() : s.isFile()),
      );
      fence(end);
    }
    assert((await realpath(file)) === file);
    return identity(await lstat(file));
  }
  async function read(file: string, cap: number): Promise<Buffer> {
    await canonical(file, false);
    const before = await lstat(file);
    assert(before.isFile() && before.nlink === 1 && before.size <= cap);
    const bytes = Buffer.alloc(before.size + 1),
      fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    handles.add(fd);
    let output: Buffer | undefined;
    try {
      assert(equal(identity(before), identity(await fd.stat())));
      let count = 0;
      while (count < bytes.length) {
        fence(end);
        const row = await fd.read(bytes, count, bytes.length - count, null);
        if (!row.bytesRead) break;
        count += row.bytesRead;
      }
      assert(
        count === before.size &&
          equal(identity(before), identity(await fd.stat())) &&
          equal(identity(before), identity(await lstat(file))),
      );
      output = bytes.subarray(0, count);
    } finally {
      try {
        await fd.close();
        handles.delete(fd);
      } catch {
        uncertain = true;
        // eslint-disable-next-line no-unsafe-finally -- Unknown FD cleanup must override any earlier read result.
        throw Error("parent-runtime-close-unknown");
      }
    }
    assert(output);
    return output;
  }
  const io = construction.io ?? { canonical, read, pendingFD: () => handles.size };
  async function roots() {
    diagnosticStage = "roots";
    for (const [file, before] of rootIdentities) {
      const now = await bounded(io.canonical(file, true), end);
      assert(
        equal(
          [now.dev, now.ino, now.mode, now.uid],
          [before.dev, before.ino, before.mode, before.uid],
        ),
        "parent-root-drift",
      );
    }
  }
  function tool(spec: ToolSpec): RunnerOriginal {
    fence(end);
    assert(
      spec.command === "/usr/bin/codesign" &&
        spec.shell === false &&
        spec.detached === false &&
        toolAttempts < 40,
    );
    toolAttempts++;
    try {
      return construction.spawn(spec);
    } catch {
      uncertain = true;
      throw Error("parent-tool-acquisition-unknown");
    }
  }
  async function bootstrap() {
    diagnosticStage = "bootstrap";
    let stdoutEnded = false,
      stderrEnded = false,
      streamFailed = false;
    const bytes = { stdout: 0, stderr: 0 };
    let resolveStreams: () => void = () => {};
    const streams = new Promise<void>((resolve) => {
      resolveStreams = resolve;
    });
    track(streams);
    const ended = () => {
      if (stdoutEnded && stderrEnded) resolveStreams();
    };
    const original = launchOwned({
      ownership,
      kind: "control",
      admit: () => fence(),
      spawn: () =>
        tool({
          command: "/usr/bin/codesign",
          args: ["--verify", "--deep", "--strict", `--test-requirement==${REQUIREMENT}`, root],
          cwd: input.jobRoot,
          env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TZ: "UTC" },
          shell: false,
          detached: false,
          stdio: ["pipe", "pipe", "pipe"],
        }),
      bind: (r) => {
        for (const [name, stream] of [
          ["stdout", r.child.stdout],
          ["stderr", r.child.stderr],
        ] as const) {
          stream.on("data", (value) => {
            bytes[name] += Buffer.isBuffer(value) ? value.length : Buffer.byteLength(String(value));
            if (bytes[name] > 65536) streamFailed = true;
          });
          stream.on("error", () => {
            streamFailed = true;
            resolveStreams();
          });
          stream.on("end", () => {
            if (name === "stdout") stdoutEnded = true;
            else stderrEnded = true;
            ended();
          });
        }
      },
    });
    const inputEnded = new Promise<void>((resolve, reject) => {
      original.child.stdin.on("error", (error) => {
        streamFailed = true;
        reject(error);
      });
      (original.child.stdin.end as (callback: (error?: Error | null) => void) => unknown)((error) =>
        error ? reject(error) : resolve(),
      );
    });
    await bounded(Promise.all([track(original.done), track(streams), track(inputEnded)]));
    assert(
      original.exited &&
        original.closed &&
        original.captured &&
        !original.failed &&
        original.code === 0 &&
        original.signal === null &&
        stdoutEnded &&
        stderrEnded &&
        !streamFailed,
      "parent-bootstrap-refused",
    );
  }
  async function initialize() {
    diagnosticStage = "admission";
    assert(construction.platform === "darwin" && construction.arch === "arm64");
    assert(Number.isSafeInteger(end) && end - clock.now() <= 90000);
    fence();
    assert(
      input.host.packagedRuntime &&
        input.host.installationId === input.host.pluginId &&
        input.owner.hostId === input.host.serverId &&
        input.owner.installId === input.host.installationId,
    );
    const descriptor = parseDescriptor(descriptorBytes, clock.now());
    assert(
      descriptor.endMonotonicMs === end &&
        descriptor.workEndMonotonicMs === workEnd &&
        ["installId", "hostId", "workspaceId"].every(
          (key) => record(descriptor.owner)[key] === record(input.owner)[key],
        ),
    );
    const expected = path.join(
      input.host.home,
      "plugin-runtime",
      sha256(input.host.pluginId),
      "rea-v1",
      String(descriptor.jobId),
    );
    assert(input.jobRoot === expected);
    const location = input.host.packagedRuntime;
    resources = location.resourcesPath;
    helper = location.nodeExecPath;
    root = path.dirname(path.dirname(resources));
    assert(
      path.basename(root) === "open-Factory.app" &&
        resources === path.join(root, "Contents/Resources") &&
        helper ===
          path.join(
            root,
            "Contents/Frameworks/open-Factory Helper.app/Contents/MacOS/open-Factory Helper",
          ),
    );
    for (const file of [input.host.home, input.jobRoot, root, resources])
      rootIdentities.set(file, await bounded(io.canonical(file, true)));
    const jobIdentity = rootIdentities.get(input.jobRoot)!;
    assert(jobIdentity.uid === construction.uid && (jobIdentity.mode & 0o777) === 0o700);
    await bounded(io.canonical(construction.userReadRoot, true));
    assert(
      (await bounded(io.read(path.join(input.jobRoot, "job.json"), 16384))).equals(descriptorBytes),
    );
    await bootstrap();
    await roots();
    diagnosticStage = "manifest";
    manifestBytes = await bounded(
      io.read(path.join(resources, "rea/runtime-manifest.json"), 8388608),
    );
    resourceDigest = sha256(manifestBytes);
    assert(resourceDigest === descriptor.resourceDigest);
    const manifest = parseManifest(manifestBytes);
    const binding = path.join(resources, "rea/runtime-binding-v1/binding.mjs"),
      expectations = path.join(resources, "rea/runtime-binding-v1/build-expectations.json");
    diagnosticStage = "binding_bytes";
    const bindingBytes = await bounded(io.read(binding, 8388608)),
      buildBytes = await bounded(io.read(expectations, 65536));
    bindingSha256 = sha256(bindingBytes);
    buildExpectationsSha256 = sha256(buildBytes);
    for (const [relative, bytes] of [
      ["runtime-binding-v1/binding.mjs", bindingBytes],
      ["runtime-binding-v1/build-expectations.json", buildBytes],
    ] as const) {
      const row = manifest.inventory.find((item) => item.path === relative);
      assert(
        row && row.bytes === bytes.length && row.sha256 === sha256(bytes),
        "parent-binding-inventory",
      );
    }
    const build = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buildBytes)));
    assert(
      build.productName === PRODUCT &&
        build.teamId === TEAM &&
        build.parentBootstrapPolicy === "owned-root1-plus-parent39-v1",
    );
    await roots();
    diagnosticStage = "binding_import";
    const namespace = record(await bounded(construction.importModule(pathToFileURL(binding).href)));
    assert(
      Object.keys(namespace).sort().join(",") ===
        "bindingVersion,createParentSession,createSession" &&
        namespace.bindingVersion === "runtime-binding-v1" &&
        typeof namespace.createParentSession === "function" &&
        typeof namespace.createSession === "function",
    );
    assert(
      sha256(await bounded(io.read(binding, 8388608))) === bindingSha256 &&
        sha256(await bounded(io.read(expectations, 65536))) === buildExpectationsSha256,
    );
    admission = {
      schemaVersion: 1,
      jobRoot: input.jobRoot,
      descriptorSha256: sha256(descriptorBytes),
      jobId: descriptor.jobId,
      nonce: descriptor.nonce,
      owner: input.owner,
      resourceDigest,
      originalEnd: end,
      workEnd,
      uid: construction.uid,
      resourcesPath: resources,
      nodeExecPath: helper,
      platform: "darwin",
      arch: "arm64",
    };
    diagnosticStage = "session_create";
    const constructionOriginal = track(
      Promise.resolve(
        Reflect.apply(namespace.createParentSession, undefined, [
          Object.freeze(admission),
          Object.freeze({
            now: () => clock.now(),
            wait: <T>(promise: Promise<T>, limit: number) => clock.wait(promise, limit),
            cancelled: () => false,
            spawnOriginal: tool,
            track,
            readStable: (file: string, cap: number) => track(io.read(file, cap)),
            canonical: (file: string, directory = false) =>
              track(io.canonical(file, directory)).then(() => undefined),
            build,
            proof: { bindingSha256, buildExpectationsSha256 },
          }),
        ]),
      ),
    );
    const captured = track(
      constructionOriginal.then((raw) => {
        const value = record(raw);
        assert(
          typeof value.resolve === "function" &&
            typeof value.join === "function" &&
            typeof value.receipt === "function",
        );
        session = {
          resolve: value.resolve.bind(value) as Session["resolve"],
          join: value.join.bind(value) as Session["join"],
          receipt: value.receipt.bind(value) as Session["receipt"],
        };
      }),
    );
    void captured.catch(() => {
      uncertain = true;
      failed = true;
    });
    await bounded(captured);
  }
  function innerReceipt() {
    diagnosticStage = "receipt";
    assert(session);
    const receipt = record(session.receipt());
    assert(
      receipt.jobId === admission?.jobId &&
        receipt.nonce === admission?.nonce &&
        receipt.originalEnd === end &&
        receipt.resourceDigest === resourceDigest &&
        receipt.bindingSha256 === bindingSha256 &&
        receipt.buildExpectationsSha256 === buildExpectationsSha256,
    );
    assert(equal(receipt.owner, input.owner));
    const ledger = record(receipt.attestation);
    assert(
      ledger.lane === "parent" &&
        Number.isSafeInteger(ledger.spent) &&
        Number(ledger.spent) <= 39 &&
        toolAttempts === Number(ledger.spent) + 1,
    );
    validatedAttestationSpent = Number(ledger.spent);
    validatedLedgerOrdinal = activeOrdinal;
    return receipt;
  }
  async function resolve(): Promise<VerifiedRuntime> {
    const limit = attempts === 3 ? end : workEnd;
    if (!initialization) {
      initialization = track(initialize());
      void initialization.catch(() => {
        failed = true;
      });
    }
    await bounded(initialization, limit);
    assert(session && manifestBytes);
    await roots();
    diagnosticStage = "session_resolve";
    const description = await bounded(
      session.resolve({
        resourcesPath: resources,
        nodeExecPath: helper,
        platform: "darwin",
        arch: "arm64",
      }),
      limit,
    );
    assert(
      description.resourceDigest === resourceDigest &&
        description.version === "6.5.0" &&
        description.adapterVersion === "owned-static-v1",
    );
    await roots();
    innerReceipt();
    return Object.freeze({
      manifestBytes: Buffer.from(manifestBytes),
      resourceDigest,
      resourcesRoot: resources,
      frameworksRoot: path.join(root, "Contents/Frameworks"),
      userReadRoot: construction.userReadRoot,
    });
  }
  return Object.freeze({
    resolveVerifiedRuntime(): AdmissionEnvelope<VerifiedRuntime | null> {
      const completion = track(
        Promise.resolve().then(async () => {
          assert(!closing && !failed && !active && attempts < 3);
          attempts++;
          active = true;
          activeOrdinal = attempts;
          diagnosticStage = "admission";
          resolveStart = diagnosticNow();
          emitDiagnostic("resolve_start", null);
          try {
            const value = await resolve();
            emitDiagnostic("resolve_returned", true);
            return value;
          } catch (error) {
            latchFailure(error);
            failed = true;
            emitDiagnostic("resolve_returned", false);
            throw error;
          } finally {
            active = false;
            activeOrdinal = null;
          }
        }),
      );
      void completion.catch(() => undefined);
      return Object.freeze({ originalEnd: end, completion });
    },
    async join(requestedEnd: number) {
      closing = true;
      const limit = Math.min(end, requestedEnd);
      joinStart = diagnosticNow();
      if (!drain) {
        drain = (async () => {
          let joinedSession: Session | null = null;
          try {
            for (;;) {
              fence(limit);
              const batch = [
                ...pending,
                ...ownership.records.filter((row) => !row.closed).map((row) => row.done),
              ];
              if (batch.length) {
                await clock.wait(Promise.allSettled(batch), limit);
                fence(limit);
                continue;
              }
              assert(!active, "parent-active-without-original");
              if (session && joinedSession !== session) {
                diagnosticStage = "join";
                const inner = await bounded(session.join(limit), limit);
                assert(inner.joined && !inner.uncertain && inner.pendingIO === 0);
                innerReceipt();
                joinedSession = session;
                continue;
              }
              assert(pending.size === 0 && !active && io.pendingFD() === 0);
              assert(ownership.records.every((row) => row.captured && row.exited && row.closed));
              return { joined: !uncertain, uncertain, pendingIO: 0 };
            }
          } catch (error) {
            latchFailure(error, "join");
            uncertain = true;
            return { joined: false, uncertain: true, pendingIO: pending.size };
          }
        })();
        originals.push(drain);
        void drain.catch(() => undefined);
      }
      try {
        fence(limit);
        const result = await clock.wait(drain, limit);
        fence(limit);
        diagnosticStage = "join";
        emitDiagnostic("join_returned", result.joined && !result.uncertain);
        return result;
      } catch (error) {
        diagnosticStage = "join";
        latchFailure(error);
        emitDiagnostic("join_returned", false);
        throw error;
      }
    },
    receipt() {
      return Object.freeze({
        policy: "owned-root1-plus-parent39-v1",
        originalEnd: end,
        resourceDigest,
        bindingSha256,
        buildExpectationsSha256,
        owner: input.owner,
        bootstrap: ownership.records.map((r) => ({
          returned: r.captured,
          exited: r.exited,
          closed: r.closed,
          code: r.code,
          signal: r.signal,
          failed: r.failed,
        })),
        inner: session ? innerReceipt() : null,
        spentTotal: toolAttempts,
        attempts,
        failed,
        uncertain,
        pendingIO: pending.size,
        pendingFD: io.pendingFD(),
      });
    },
  });
}
