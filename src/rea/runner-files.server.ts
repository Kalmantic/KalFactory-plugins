import assert from "node:assert/strict";
import path from "node:path";
import { constants, type Stats } from "node:fs";
import { lstat, realpath, readdir, open } from "node:fs/promises";
import { z } from "zod";
import {
  parseDescriptor,
  parseReceipt,
  snapshotFileListDigest,
} from "./runner-runtime/protocol.server.mjs";
import {
  Operations,
  UncertainIO,
  sha256,
  validEnd,
  type AdmissionEnvelope,
  type ClockPorts,
  type RuntimeData,
} from "./runtime.server";
import { projectEvidence } from "./projection.shared";
import { type ReaReport, ReaReportSchema } from "./contracts.shared";
/** Each IO promise settles only after its original resources join. Unclosed FD
 * rejection must use UncertainIO; a synchronous throw is always unknown.
 * Cancellation fences apply after this bounded transaction settles, not between
 * every internal FD await. An already-started read still owns its FD until join. */
export interface ReadFiles {
  read(file: string, cap: number, end: number, readonly?: boolean): Promise<Buffer | null>;
  directory(directory: string, end: number, readonly?: boolean): Promise<void>;
  list(directory: string, end: number): Promise<readonly string[]>;
}
function sameStat(a: Stats, b: Stats): void {
  for (const key of ["dev", "ino", "uid", "mode", "nlink", "size", "mtimeMs", "ctimeMs"] as const)
    assert(a[key] === b[key]);
}
/** Explicitly composed local IO port; no caller-selected paths are accepted by
 * the adapter. Every read closes its original FD before this promise settles. */
export function createStableReadFiles(ports: ClockPorts & { uid: number }): ReadFiles {
  const retainedHandles: Awaited<ReturnType<typeof open>>[] = [];
  async function canonicalDirectory(file: string, end: number): Promise<Stats> {
    assert(
      ports.now() < end && path.isAbsolute(file) && path.normalize(file) === file && file !== "/",
    );
    let current = path.parse(file).root;
    for (const component of file.slice(current.length).split(path.sep)) {
      current = path.join(current, component);
      const s = await lstat(current);
      assert(!s.isSymbolicLink() && s.isDirectory());
      assert(ports.now() < end);
    }
    assert((await realpath(file)) === file);
    const s = await lstat(file);
    assert(s.uid === ports.uid && (s.mode & 0o022) === 0);
    assert(ports.now() < end);
    return s;
  }
  async function directory(file: string, end: number, readonly = false): Promise<void> {
    const s = await canonicalDirectory(file, end);
    assert(readonly ? (s.mode & 0o222) === 0 : (s.mode & 0o077) === 0);
  }
  return {
    directory,
    async list(file, end) {
      await directory(file, end, true);
      const names = await readdir(file);
      assert(names.length <= 512 && ports.now() < end);
      return names;
    },
    async read(file, cap, end, readonly = false) {
      await canonicalDirectory(path.dirname(file), end);
      let before: Stats;
      try {
        before = await lstat(file);
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          assert(ports.now() < end);
          return null;
        }
        throw error;
      }
      assert(
        before.isFile() &&
          before.uid === ports.uid &&
          before.nlink === 1 &&
          (readonly ? (before.mode & 0o222) === 0 : (before.mode & 0o077) === 0) &&
          before.size <= cap,
      );
      if (readonly) assert((before.mode & 0o222) === 0);
      const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      retainedHandles.push(fd);
      let value: Buffer | undefined;
      let operationFailed = false;
      let operationError: unknown;
      try {
        sameStat(before, await fd.stat());
        const bytes = Buffer.alloc(cap + 1);
        let count = 0;
        for (;;) {
          assert(ports.now() < end);
          const result = await fd.read(bytes, count, Math.min(65536, bytes.length - count), null);
          if (!result.bytesRead) break;
          count += result.bytesRead;
          assert(count <= cap);
        }
        sameStat(before, await fd.stat());
        sameStat(before, await lstat(file));
        assert(count === before.size && ports.now() < end);
        value = bytes.subarray(0, count);
      } catch (error) {
        operationFailed = true;
        operationError = error;
      }
      try {
        await fd.close();
        retainedHandles.splice(retainedHandles.indexOf(fd), 1);
      } catch {
        throw new UncertainIO();
      }
      if (operationFailed) throw operationError;
      assert(value && ports.now() < end);
      return value;
    },
  };
}
const Owner = z
  .object({
    installId: z.string().min(1).max(128),
    hostId: z.string().min(1).max(128),
    workspaceId: z.string().min(1).max(128),
  })
  .strict();
export type OwnerIdentity = z.infer<typeof Owner>;
export interface VerifiedIntent {
  readonly jobRoot: string;
  readonly descriptorBytes: Buffer;
  readonly owner: OwnerIdentity;
  readonly source: ReaReport["source"];
  readonly consent: true;
}
interface Descriptor {
  jobId: string;
  nonce: string;
  owner: OwnerIdentity;
  snapshot: { fileListDigest: string; files: number; totalBytes: number };
  resourceDigest: string;
  endMonotonicMs: number;
  workEndMonotonicMs: number;
}
export interface IntentData {
  readonly jobRoot: string;
  readonly descriptorBytes: Buffer;
  readonly descriptor: Descriptor;
  readonly source: ReaReport["source"];
  readonly signal?: AbortSignal;
  readonly rows: readonly { path: string; bytes: number; sha256: string }[];
  readonly io: Operations;
  consumed: boolean;
}
declare const intentBrand: unique symbol;
export interface JobIntent {
  readonly [intentBrand]: true;
}
export type IntentResolution =
  | { ok: true; intent: JobIntent }
  | {
      ok: false;
      code: "intent_invalid" | "intent_unavailable" | "intent_cancelled" | "intent_deadline";
      acquisition: "none" | "joined";
      retryAllowed: false;
    }
  | {
      ok: false;
      code: "intent_cleanup_incomplete";
      acquisition: "unknown";
      quarantined: true;
      retryAllowed: false;
    };
export interface IntentPorts extends ClockPorts {
  readFiles: ReadFiles;
  verifyAdmittedIntent(value: unknown): AdmissionEnvelope<VerifiedIntent | null>;
}
const freeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
export function decodeJSON(bytes: Buffer, cap: number): unknown {
  assert(bytes.length > 0 && bytes.length <= cap);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  assert(text.charCodeAt(0) !== 0xfeff);
  const stack: { keys: Set<string>; object: boolean }[] = [];
  let containers = 0,
    keys = 0;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"') {
      const start = i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i++] === '"') break;
      }
      let next = i;
      while (next < text.length && /\s/u.test(text[next])) next++;
      if (text[next] === ":") {
        assert(i - start <= 1026 && ++keys <= 200000);
        const current = stack.at(-1);
        assert(current?.object);
        const key = JSON.parse(text.slice(start, i)) as string;
        assert(!current.keys.has(key));
        current.keys.add(key);
      }
      continue;
    }
    if (c === "{" || c === "[") {
      assert(stack.length < 32 && ++containers <= 100000);
      stack.push({ keys: new Set(), object: c === "{" });
    }
    if (c === "}" || c === "]") assert(stack.pop());
    i++;
  }
  assert(stack.length === 0);
  return JSON.parse(text);
}
function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
const rowsSchema = z
  .array(
    z
      .object({
        path: z.string(),
        bytes: z.number().int().nonnegative().max(2097152),
        sha256: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .strict(),
  )
  .max(256);
export function createIntentAuthority(ports: IntentPorts) {
  const brands = new WeakMap<object, IntentData>();
  const retained: Operations[] = [];
  let quarantined = false;
  async function read(
    data: IntentData,
    name: string,
    cap: number,
    end: number,
    readonly = false,
  ): Promise<Buffer | null> {
    return data.io.bounded(
      ports,
      data.io.invoke(ports, end, () =>
        ports.readFiles.read(`${data.jobRoot}/${name}`, cap, end, readonly),
      ),
      end,
    );
  }
  async function verifySnapshot(data: IntentData, end: number): Promise<void> {
    await data.io.bounded(
      ports,
      data.io.invoke(ports, end, () => ports.readFiles.directory(data.jobRoot, end)),
      end,
    );
    const source = await read(data, "job.json", 16384, end);
    assert(source && source.equals(data.descriptorBytes));
    const manifest = await read(data, "snapshot-manifest.json", 524288, end, true);
    assert(manifest);
    const rows = rowsSchema.parse(decodeJSON(manifest, 524288));
    const digest = snapshotFileListDigest(rows);
    assert(
      digest === data.descriptor.snapshot.fileListDigest &&
        sha256(manifest) === digest &&
        JSON.stringify(rows) === JSON.stringify(data.rows),
    );
    await data.io.bounded(
      ports,
      data.io.invoke(ports, end, () =>
        ports.readFiles.directory(`${data.jobRoot}/snapshot`, end, true),
      ),
      end,
    );
    const files = new Set(rows.map((row) => row.path));
    const dirs = new Set<string>();
    for (const row of rows)
      for (let dir = path.posix.dirname(row.path); dir !== "."; dir = path.posix.dirname(dir))
        dirs.add(dir);
    let entries = 0;
    async function walk(relative: string): Promise<void> {
      const full = `${data.jobRoot}/snapshot${relative ? `/${relative}` : ""}`;
      for (const name of await data.io.bounded(
        ports,
        data.io.invoke(ports, end, () => ports.readFiles.list(full, end)),
        end,
      )) {
        assert(
          ++entries <= 512 &&
            name !== "." &&
            name !== ".." &&
            !name.includes("/") &&
            !name.includes("\\"),
        );
        const next = relative ? `${relative}/${name}` : name;
        if (dirs.has(next)) {
          await data.io.bounded(
            ports,
            data.io.invoke(ports, end, () =>
              ports.readFiles.directory(`${data.jobRoot}/snapshot/${next}`, end, true),
            ),
            end,
          );
          await walk(next);
        } else assert(files.delete(next));
      }
    }
    await walk("");
    assert(files.size === 0);
    for (const row of rows) {
      const bytes = await read(data, `snapshot/${row.path}`, 2097152, end, true);
      assert(bytes && bytes.length === row.bytes && sha256(bytes) === row.sha256);
    }
  }
  return {
    async prepareIntent(value: unknown): Promise<IntentResolution> {
      if (quarantined)
        return {
          ok: false,
          code: "intent_cleanup_incomplete",
          acquisition: "unknown",
          quarantined: true,
          retryAllowed: false,
        };
      const io = new Operations();
      retained.push(io);
      let end = 0;
      let signal: AbortSignal | undefined;
      let acquired = false;
      try {
        const envelope = ports.verifyAdmittedIntent(value);
        end = envelope.originalEnd;
        signal = envelope.signal;
        const completion = io.track(envelope.completion);
        io.afterYield = () => signal?.throwIfAborted();
        acquired = true;
        assert(validEnd(end, ports.now()));
        const input = await io.bounded(ports, completion, end - 10000);
        signal?.throwIfAborted();
        if (!input)
          return {
            ok: false,
            code: "intent_unavailable",
            acquisition: "joined",
            retryAllowed: false,
          };
        assert(
          input.consent === true &&
            path.isAbsolute(input.jobRoot) &&
            path.normalize(input.jobRoot) === input.jobRoot &&
            input.jobRoot !== "/",
        );
        const descriptorBytes = Buffer.from(input.descriptorBytes);
        const descriptor = parseDescriptor(descriptorBytes, ports.now()) as unknown as Descriptor;
        assert(
          descriptor.endMonotonicMs === end &&
            JSON.stringify(Owner.parse(descriptor.owner)) ===
              JSON.stringify(Owner.parse(input.owner)),
        );
        const source = ReaReportSchema.shape.source.parse(input.source);
        assert(
          source.workspaceId === descriptor.owner.workspaceId &&
            source.snapshotDigest === descriptor.snapshot.fileListDigest &&
            source.fileCount === descriptor.snapshot.files &&
            source.bytes === descriptor.snapshot.totalBytes,
        );
        const raw = await io.bounded(
          ports,
          io.invoke(ports, end - 10000, () =>
            ports.readFiles.read(
              `${input.jobRoot}/snapshot-manifest.json`,
              524288,
              end - 10000,
              true,
            ),
          ),
          end - 10000,
        );
        assert(raw);
        signal?.throwIfAborted();
        const rows = rowsSchema.parse(decodeJSON(raw, 524288));
        assert(
          rows.length === descriptor.snapshot.files &&
            rows.reduce((sum, row) => sum + row.bytes, 0) === descriptor.snapshot.totalBytes,
        );
        const data: IntentData = {
          jobRoot: input.jobRoot,
          descriptorBytes,
          descriptor: freeze(descriptor),
          source: freeze(source),
          signal,
          rows: freeze(rows),
          io,
          consumed: false,
        };
        await verifySnapshot(data, end - 10000);
        signal?.throwIfAborted();
        const handle = Object.freeze({}) as JobIntent;
        brands.set(handle, data);
        return { ok: true, intent: handle };
      } catch {
        if (!acquired || io.pending.size || io.uncertain) {
          quarantined = true;
          return {
            ok: false,
            code: "intent_cleanup_incomplete",
            acquisition: "unknown",
            quarantined: true,
            retryAllowed: false,
          };
        }
        let expired = false;
        try {
          expired = end > 0 && ports.now() >= end - 10000;
        } catch {}
        return {
          ok: false,
          code: signal?.aborted
            ? "intent_cancelled"
            : expired
              ? "intent_deadline"
              : "intent_invalid",
          acquisition: "joined",
          retryAllowed: false,
        };
      }
    },
    hasQuarantine: (): boolean => quarantined,
    lookup(value: unknown): IntentData | null {
      return value !== null && typeof value === "object" ? (brands.get(value) ?? null) : null;
    },
    verifySnapshot,
    async requireNativeAbsent(data: IntentData, end: number): Promise<void> {
      for (const name of ["observer", "group-observer"])
        assert((await read(data, name, 16777216, end)) === null);
    },
    async verifyNative(data: IntentData, runtime: RuntimeData, end: number): Promise<void> {
      for (const [index, name] of ["observer", "group-observer"].entries()) {
        const bytes = await read(data, name, 16777216, end, true);
        assert(bytes && sha256(bytes) === runtime.manifest.native[index].signedSha256);
      }
    },
    read,
  };
}
const Count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Counts = z
  .object({
    parsedFiles: Count,
    visitedAstNodes: Count,
    parseFailures: Count,
    semanticNodes: Count,
    mainHandlers: Count,
  })
  .strict();
const SafeReport = z
  .object({
    schemaVersion: z.literal(1),
    state: z.enum(["ready", "partial", "error", "cancelled", "cleanup_incomplete"]),
    code: z.enum([
      "none",
      "invalid_request",
      "cancelled",
      "deadline",
      "resource_mismatch",
      "analysis_failed",
      "cleanup_incomplete",
      "evidence_invalid",
    ]),
    counts: Counts.nullable(),
  })
  .strict();
export interface ValidatedArtifacts {
  readonly childResult: "ready" | "partial" | "error" | "cancelled";
  readonly childCode:
    | "none"
    | "invalid_request"
    | "cancelled"
    | "deadline"
    | "resource_mismatch"
    | "analysis_failed"
    | "evidence_invalid";
  readonly descriptor: Readonly<Descriptor>;
  readonly receipt: Readonly<Record<string, unknown>>;
  readonly summary: Readonly<Record<string, unknown>>;
  readonly report: Readonly<z.infer<typeof SafeReport>>;
  readonly evidencePresence: "absent" | "evidence.json" | "partial-evidence.json";
  readonly projection: ReaReport | null;
  readonly semanticNodesIndependentlyChecked: boolean;
  readonly original: {
    readonly closed: true;
    readonly exited: true;
    readonly code: 0;
    readonly signal: null;
    readonly stdoutEnded: true;
    readonly stderrEnded: true;
    readonly stdoutBytes: number;
    readonly stdoutSha256: string;
    readonly stderrBytes: number;
    readonly stderrSha256: string;
  };
}
export class ChildCleanupIncomplete extends Error {}
export async function validateArtifacts(
  authority: ReturnType<typeof createIntentAuthority>,
  data: IntentData,
  summaryBytes: Buffer,
  original: Omit<ValidatedArtifacts["original"], "code"> & { readonly code: number | null },
  end: number,
): Promise<ValidatedArtifacts> {
  const summary = record(decodeJSON(summaryBytes, 8192));
  assert(
    JSON.stringify(Object.keys(summary).sort()) ===
      JSON.stringify(["jobId", "kind", "receiptSha256", "result", "schemaVersion"]),
  );
  assert(
    summary.schemaVersion === 1 &&
      summary.kind === "static-directory-summary-v1" &&
      summary.jobId === data.descriptor.jobId,
  );
  const bytes = await authority.read(data, "receipt.json", 196608, end);
  assert(bytes && sha256(bytes) === summary.receiptSha256);
  const receipt = parseReceipt(bytes, data.descriptor as unknown as Record<string, unknown>);
  assert(receipt.result === summary.result);
  const result = receipt.result;
  if (result === "cleanup_incomplete") throw new ChildCleanupIncomplete();
  assert(original.code === 0);
  const failure = record(receipt.failure);
  const phase = failure.phase,
    code = failure.code;
  if (result === "ready" || result === "partial") assert(phase === "complete" && code === "none");
  else if (result === "cancelled") {
    assert(code === "cancelled");
    if (phase === "startup") {
      // Startup cancellation follows authenticated context proof but acquires no analysis originals.
      assert(Object.values(record(receipt.originals)).every((value) => value === 0));
      assert(Array.isArray(receipt.nativeFacts) && receipt.nativeFacts.length === 0);
      const evidence = record(receipt.evidence);
      assert(evidence.bytes === 0 && evidence.sha256 === sha256(Buffer.alloc(0)));
    } else assert(phase === "analysis");
  } else
    assert(
      result === "error" &&
        ((phase === "resource" && code === "resource_mismatch") ||
          (phase === "input" && code === "invalid_request") ||
          (phase === "analysis" &&
            ["analysis_failed", "evidence_invalid", "deadline", "cancelled"].includes(
              String(code),
            ))),
    );
  const reportBytes = await authority.read(data, "report.json", 65536, end);
  const reportHash = record(receipt.report);
  assert(
    reportBytes &&
      reportBytes.length === reportHash.bytes &&
      sha256(reportBytes) === reportHash.sha256,
  );
  const report = SafeReport.parse(decodeJSON(reportBytes, 65536));
  assert(report.state === result && report.code === code);
  const evidenceHash = record(receipt.evidence);
  const evidence = await authority.read(data, "evidence.json", 2097152, end),
    partial = await authority.read(data, "partial-evidence.json", 2097152, end);
  let projection: ReaReport | null = null;
  let evidencePresence: ValidatedArtifacts["evidencePresence"] = "absent";
  let semanticNodesIndependentlyChecked = false;
  if (evidenceHash.bytes === 0) {
    assert(
      evidence === null &&
        partial === null &&
        evidenceHash.sha256 === sha256("") &&
        report.counts === null,
    );
    assert(result !== "ready" && result !== "partial");
  } else {
    assert(Boolean(evidence) !== Boolean(partial));
    const raw = evidence ?? partial;
    assert(raw && raw.length === evidenceHash.bytes && sha256(raw) === evidenceHash.sha256);
    evidencePresence = evidence ? "evidence.json" : "partial-evidence.json";
    const value = record(decodeJSON(raw, 2097152));
    assert(
      value.operation === "analyze_javascript_application" &&
        value.predicate_type === "rea.javascript-application-analysis",
    );
    const subject = record(value.subject),
      normalized = record(value.normalized_result),
      digest = record(subject.digest);
    const input = `${data.jobRoot}/snapshot`;
    assert(
      subject.local_path === input &&
        subject.format === "directory" &&
        normalized.input_path === input &&
        normalized.format === "directory" &&
        digest.sha256 === normalized.root_artifact_sha256 &&
        /^[a-f0-9]{64}$/u.test(String(digest.sha256)),
    );
    const expected = {
      format: "directory",
      integrity_policy: "fail",
      max_heap_mb: 1024,
      analysis_timeout_ms: 300000,
      max_semantic_nodes: 1000,
      max_semantic_nodes_per_file: 1000,
    };
    const parameters = record(value.parameters);
    assert(Object.keys(parameters).length === Object.keys(expected).length);
    for (const [key, item] of Object.entries(expected)) assert(parameters[key] === item);
    const counts = report.counts;
    assert(counts);
    const statistics = record(normalized.statistics),
      ipc = record(record(normalized.summary).ipc);
    assert(
      counts.parsedFiles === statistics.parsed_javascript_files &&
        counts.visitedAstNodes === statistics.visited_ast_nodes &&
        counts.parseFailures === statistics.parse_failures &&
        counts.mainHandlers === ipc.main_handlers,
    );
    const semantic = record(normalized.semantic_graph);
    if (semantic.nodes !== undefined) {
      assert(
        Array.isArray(semantic.nodes) &&
          semantic.nodes.length <= 1000 &&
          semantic.nodes.every(
            (node) => node !== null && typeof node === "object" && !Array.isArray(node),
          ),
      );
      assert(counts.semanticNodes === semantic.nodes.length);
      semanticNodesIndependentlyChecked = true;
    }
    if (result === "ready") assert(counts.parseFailures === 0);
    if (result === "partial") assert(counts.parseFailures > 0);
    projection = projectEvidence(value, {
      jobId: data.descriptor.jobId,
      source: data.source,
      inputPath: input,
      rawOutputSha256: String(evidenceHash.sha256),
      cleanupComplete: true,
    });
    if (result === "partial") projection.state = "partial";
  }
  return freeze({
    childResult: result as ValidatedArtifacts["childResult"],
    childCode: code as ValidatedArtifacts["childCode"],
    descriptor: data.descriptor,
    receipt,
    summary,
    report,
    evidencePresence,
    projection,
    semanticNodesIndependentlyChecked,
    original: { ...original, code: 0 },
  });
}
