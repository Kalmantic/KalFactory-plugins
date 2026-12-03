import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { resolveOpenKalsHome } from "../plugin-root.server";
import {
  HostBrowserReceiptSchema,
  HostBrowserRequestSchema,
  hostBrowserRequestDigest,
  type HostBrowserReceiptV1,
  type HostBrowserRequestV1,
} from "./host-browser-verification.shared";
import { inspectPng } from "./png-evidence.server";

const MAX_JSON_BYTES = 512 * 1024;
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

export interface HostBrowserEvidenceIdentity {
  repoRoot: string;
  cwd?: string;
  factoryId: string;
  stationId: string;
  captureDigest: string;
  requestDigest: string;
  provenanceDigest?: string;
}

const StoredEvidenceFileSchema = z
  .object({
    path: z.string().min(1),
    bytes: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const HostBrowserEvidenceEnvelopeV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    storeKey: z.string().regex(/^[a-f0-9]{64}$/),
    request: StoredEvidenceFileSchema,
    receipt: StoredEvidenceFileSchema,
    screenshots: z.array(
      StoredEvidenceFileSchema.extend({
        scenarioId: z.string().min(1).max(80),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      }).strict(),
    ),
  })
  .strict();

export type HostBrowserEvidenceEnvelopeV1 = z.output<typeof HostBrowserEvidenceEnvelopeV1Schema>;

type StoredEvidenceFile = z.output<typeof StoredEvidenceFileSchema>;

export interface HostBrowserScreenshotInput {
  scenarioId: string;
  width: number;
  height: number;
  png: Buffer;
}

export interface HostBrowserReceiptDraft {
  value: Omit<HostBrowserReceiptV1, "scenarios"> & {
    scenarios: Array<Omit<HostBrowserReceiptV1["scenarios"][number], "screenshot">>;
  };
  screenshots: HostBrowserScreenshotInput[];
}

export interface StoredHostBrowserEvidence {
  receipt: HostBrowserReceiptV1;
  evidence: HostBrowserEvidenceEnvelopeV1;
}

export interface HostBrowserEvidenceStore {
  persist(input: {
    identity: HostBrowserEvidenceIdentity;
    request: HostBrowserRequestV1;
    draft: HostBrowserReceiptDraft;
  }): Promise<StoredHostBrowserEvidence>;
  load(identity: HostBrowserEvidenceIdentity): Promise<StoredHostBrowserEvidence | null>;
  validate(
    evidence: HostBrowserEvidenceEnvelopeV1,
    expectedReceipt?: HostBrowserReceiptV1,
  ): Promise<boolean>;
}

export function createFileHostBrowserEvidenceStore(
  options: {
    root?: string;
    stateRoot?: string;
    env?: NodeJS.ProcessEnv;
    homedir?: string;
  } = {},
): HostBrowserEvidenceStore {
  const stateRoot = path.resolve(
    options.stateRoot ??
      (options.root
        ? options.root
        : resolveOpenKalsHome({ env: options.env, homedir: options.homedir ?? os.homedir() })),
  );
  const root = path.resolve(options.root ?? path.join(stateRoot, "factory-host-evidence", "v1"));

  return {
    async persist(input) {
      const location = await locationFor(stateRoot, root, input.identity, true);
      const request = HostBrowserRequestSchema.parse(input.request);
      if (hostBrowserRequestDigest(request) !== input.identity.requestDigest) {
        throw new Error("Host browser request does not match its evidence identity.");
      }
      const requestBytes = jsonBytes(request);
      const screenshots = new Map<string, HostBrowserScreenshotInput>();
      for (const screenshot of input.draft.screenshots) {
        if (screenshots.has(screenshot.scenarioId)) {
          throw new Error("Host browser evidence contains duplicate scenario screenshots.");
        }
        if (
          screenshot.png.length > MAX_SCREENSHOT_BYTES ||
          !inspectPng(screenshot.png, screenshot.width, screenshot.height).ok
        ) {
          throw new Error("Host browser screenshot failed full PNG validation.");
        }
        screenshots.set(screenshot.scenarioId, screenshot);
      }
      const storedScreenshots: HostBrowserEvidenceEnvelopeV1["screenshots"] = [];
      const scenarios = input.draft.value.scenarios.map((scenario) => {
        const screenshot = screenshots.get(scenario.id);
        if (!screenshot) return { ...scenario, screenshot: null };
        const screenshotPath = path.join(
          location.directory,
          `${sha256(Buffer.from(scenario.id)).slice(0, 24)}.png`,
        );
        storedScreenshots.push({
          scenarioId: scenario.id,
          path: screenshotPath,
          width: screenshot.width,
          height: screenshot.height,
          bytes: screenshot.png.length,
          sha256: sha256(screenshot.png),
        });
        return {
          ...scenario,
          screenshot: {
            path: screenshotPath,
            width: screenshot.width,
            height: screenshot.height,
            bytes: screenshot.png.length,
            sha256: sha256(screenshot.png),
          },
        };
      });
      if (screenshots.size !== storedScreenshots.length) {
        throw new Error("Host browser evidence contains an unknown scenario screenshot.");
      }
      const receipt = HostBrowserReceiptSchema.parse({ ...input.draft.value, scenarios });
      if (!receiptMatchesIdentity(receipt, input.identity)) {
        throw new Error("Host browser receipt does not match its evidence identity or provenance.");
      }
      if (!receiptMatchesRequest(receipt, request)) {
        throw new Error("Host browser receipt does not match its approved request.");
      }
      const receiptBytes = jsonBytes(receipt);
      if (requestBytes.length > MAX_JSON_BYTES || receiptBytes.length > MAX_JSON_BYTES) {
        throw new Error("Host browser evidence metadata is too large.");
      }
      await atomicWrite(location.requestPath, requestBytes);
      for (const screenshot of storedScreenshots) {
        await atomicWrite(screenshot.path, screenshots.get(screenshot.scenarioId)!.png);
      }
      await atomicWrite(location.receiptPath, receiptBytes);
      return {
        receipt,
        evidence: {
          schemaVersion: 1,
          storeKey: location.storeKey,
          request: evidenceFile(location.requestPath, requestBytes),
          receipt: evidenceFile(location.receiptPath, receiptBytes),
          screenshots: storedScreenshots,
        },
      };
    },

    async load(identity) {
      try {
        const location = await locationFor(stateRoot, root, identity, false);
        const requestBytes = await readBounded(location.requestPath, MAX_JSON_BYTES);
        const receiptBytes = await readBounded(location.receiptPath, MAX_JSON_BYTES);
        const request = HostBrowserRequestSchema.safeParse(
          JSON.parse(requestBytes.toString("utf8")),
        );
        const receipt = HostBrowserReceiptSchema.safeParse(
          JSON.parse(receiptBytes.toString("utf8")),
        );
        if (
          !request.success ||
          !receipt.success ||
          hostBrowserRequestDigest(request.data) !== identity.requestDigest ||
          !receiptMatchesIdentity(receipt.data, identity)
        ) {
          return null;
        }
        const screenshots = await screenshotEnvelope(location, receipt.data);
        if (!screenshots) return null;
        const evidence = {
          schemaVersion: 1 as const,
          storeKey: location.storeKey,
          request: evidenceFile(location.requestPath, requestBytes),
          receipt: evidenceFile(location.receiptPath, receiptBytes),
          screenshots,
        };
        return (await validateEnvelope(root, evidence, receipt.data))
          ? { receipt: receipt.data, evidence }
          : null;
      } catch {
        return null;
      }
    },

    async validate(evidence, expectedReceipt) {
      try {
        const receiptBytes = await readBounded(evidence.receipt.path, MAX_JSON_BYTES);
        if (!matchesFile(receiptBytes, evidence.receipt)) return false;
        const receipt = HostBrowserReceiptSchema.safeParse(
          JSON.parse(receiptBytes.toString("utf8")),
        );
        return (
          receipt.success &&
          (!expectedReceipt || isDeepStrictEqual(receipt.data, expectedReceipt)) &&
          (await validateEnvelope(root, evidence, receipt.data))
        );
      } catch {
        return false;
      }
    },
  };
}

async function locationFor(
  stateRoot: string,
  root: string,
  identity: HostBrowserEvidenceIdentity,
  create: boolean,
): Promise<{
  storeKey: string;
  directory: string;
  requestPath: string;
  receiptPath: string;
}> {
  assertDigest(identity.captureDigest, 40, 64);
  assertDigest(identity.requestDigest, 64, 64);
  if (identity.provenanceDigest) assertDigest(identity.provenanceDigest, 64, 64);
  if (!identity.factoryId || !identity.stationId)
    throw new Error("Evidence identity is incomplete.");
  const repoInput = path.resolve(identity.repoRoot);
  const cwdInput = path.resolve(identity.cwd ?? identity.repoRoot);
  if (isWithin(repoInput, root) || isWithin(cwdInput, root)) {
    throw new Error("Host evidence root cannot be inside an agent or project working directory.");
  }
  const [repoRoot, cwd] = await Promise.all([
    realpath(identity.repoRoot),
    realpath(identity.cwd ?? identity.repoRoot),
  ]);
  if (isWithin(repoRoot, root) || isWithin(cwd, root)) {
    throw new Error("Host evidence root cannot be inside an agent or project working directory.");
  }
  if (create) {
    await ensureStateDirectory(stateRoot, root);
  } else {
    await assertStateDirectory(stateRoot, root);
  }
  const rootReal = await realpath(root);
  if (isWithin(repoRoot, rootReal) || isWithin(cwd, rootReal)) {
    throw new Error("Host evidence root cannot be inside an agent or project working directory.");
  }
  const components = [
    repoRoot,
    identity.factoryId,
    identity.stationId,
    identity.captureDigest,
    identity.requestDigest,
  ];
  if (identity.provenanceDigest) components.push(identity.provenanceDigest);
  const storeKey = sha256(Buffer.from(components.join("\0")));
  const directory = path.join(rootReal, storeKey);
  if (create) await ensureChildDirectory(rootReal, directory);
  else await assertChildDirectory(rootReal, directory);
  return {
    storeKey,
    directory,
    requestPath: path.join(directory, "request.v1.json"),
    receiptPath: path.join(directory, "receipt.v1.json"),
  };
}

async function validateEnvelope(
  root: string,
  evidence: HostBrowserEvidenceEnvelopeV1,
  receipt: HostBrowserReceiptV1,
): Promise<boolean> {
  if (evidence.schemaVersion !== 1 || !/^[a-f0-9]{64}$/.test(evidence.storeKey)) return false;
  const directory = path.join(await realpath(root), evidence.storeKey);
  await assertChildDirectory(await realpath(root), directory);
  if (
    evidence.request.path !== path.join(directory, "request.v1.json") ||
    evidence.receipt.path !== path.join(directory, "receipt.v1.json")
  ) {
    return false;
  }
  const requestBytes = await readBounded(evidence.request.path, MAX_JSON_BYTES);
  if (!matchesFile(requestBytes, evidence.request)) return false;
  const request = HostBrowserRequestSchema.safeParse(JSON.parse(requestBytes.toString("utf8")));
  if (
    !request.success ||
    hostBrowserRequestDigest(request.data) !== receipt.requestDigest ||
    !receiptMatchesRequest(receipt, request.data)
  )
    return false;
  if (evidence.screenshots.length !== receipt.scenarios.filter((item) => item.screenshot).length) {
    return false;
  }
  const scenarioIds = new Set<string>();
  for (const screenshot of evidence.screenshots) {
    if (scenarioIds.has(screenshot.scenarioId)) return false;
    scenarioIds.add(screenshot.scenarioId);
    const expectedPath = path.join(
      directory,
      `${sha256(Buffer.from(screenshot.scenarioId)).slice(0, 24)}.png`,
    );
    if (screenshot.path !== expectedPath) return false;
    const scenario = receipt.scenarios.find((item) => item.id === screenshot.scenarioId);
    if (!scenario?.screenshot || scenario.screenshot.path !== screenshot.path) return false;
    if (
      scenario.screenshot.width !== screenshot.width ||
      scenario.screenshot.height !== screenshot.height ||
      scenario.screenshot.bytes !== screenshot.bytes ||
      scenario.screenshot.sha256 !== screenshot.sha256
    ) {
      return false;
    }
    const bytes = await readBounded(screenshot.path, MAX_SCREENSHOT_BYTES);
    if (
      !matchesFile(bytes, screenshot) ||
      !inspectPng(bytes, screenshot.width, screenshot.height).ok
    ) {
      return false;
    }
  }
  return true;
}

async function screenshotEnvelope(
  location: { directory: string },
  receipt: HostBrowserReceiptV1,
): Promise<HostBrowserEvidenceEnvelopeV1["screenshots"] | null> {
  const screenshots: HostBrowserEvidenceEnvelopeV1["screenshots"] = [];
  for (const scenario of receipt.scenarios) {
    if (!scenario.screenshot) continue;
    const expected = path.join(
      location.directory,
      `${sha256(Buffer.from(scenario.id)).slice(0, 24)}.png`,
    );
    if (scenario.screenshot.path !== expected) return null;
    const bytes = await readBounded(expected, MAX_SCREENSHOT_BYTES);
    screenshots.push({
      scenarioId: scenario.id,
      path: expected,
      width: scenario.screenshot.width,
      height: scenario.screenshot.height,
      bytes: bytes.length,
      sha256: sha256(bytes),
    });
  }
  return screenshots;
}

async function ensureStateDirectory(stateRoot: string, root: string): Promise<void> {
  const segments = stateChildSegments(stateRoot, root);
  await ensureAbsoluteDirectory(stateRoot);
  const stateReal = await realpath(stateRoot);
  let current = stateReal;
  for (const segment of segments) {
    current = path.join(current, segment);
    await ensureChildDirectory(path.dirname(current), current);
  }
}

async function assertStateDirectory(stateRoot: string, root: string): Promise<void> {
  const segments = stateChildSegments(stateRoot, root);
  await assertRegularDirectory(stateRoot);
  const stateReal = await realpath(stateRoot);
  let current = stateReal;
  for (const segment of segments) {
    current = path.join(current, segment);
    await assertChildDirectory(path.dirname(current), current);
  }
}

function stateChildSegments(stateRoot: string, root: string): string[] {
  const relative = path.relative(path.resolve(stateRoot), path.resolve(root));
  if (relative === "") return [];
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Host evidence root is outside openKals state.");
  }
  return relative.split(path.sep).filter(Boolean);
}

async function ensureAbsoluteDirectory(directory: string): Promise<void> {
  try {
    await assertRegularDirectory(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await assertRegularDirectory(directory);
  }
}

async function ensureChildDirectory(parent: string, directory: string): Promise<void> {
  const parentReal = await realpath(parent);
  if (!isWithin(parentReal, directory)) throw new Error("Unsafe host evidence directory.");
  try {
    await assertRegularDirectory(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(directory, { mode: 0o700 });
    await assertRegularDirectory(directory);
  }
}

async function assertChildDirectory(parent: string, directory: string): Promise<void> {
  await assertRegularDirectory(parent);
  await assertRegularDirectory(directory);
  const [parentReal, directoryReal] = await Promise.all([realpath(parent), realpath(directory)]);
  if (!isWithin(parentReal, directoryReal)) throw new Error("Unsafe host evidence directory.");
}

async function assertRegularDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error("Host evidence state contains a symlink or non-directory path.");
  }
}

async function atomicWrite(target: string, bytes: Buffer): Promise<void> {
  await assertRegularDirectory(path.dirname(target));
  await assertSafeFileTarget(target);
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomUUID()}.tmp`,
  );
  let committed = false;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
    committed = true;
  } finally {
    if (!committed) await unlink(temporary).catch(() => undefined);
  }
}

async function assertSafeFileTarget(target: string): Promise<void> {
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error("Host evidence file target is a symlink or non-file path.");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function readBounded(file: string, maxBytes: number): Promise<Buffer> {
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) {
    throw new Error("Host evidence file is unsafe or too large.");
  }
  return await readFile(file);
}

function receiptMatchesIdentity(
  receipt: HostBrowserReceiptV1,
  identity: HostBrowserEvidenceIdentity,
): boolean {
  return (
    receipt.factoryId === identity.factoryId &&
    receipt.stationId === identity.stationId &&
    receipt.captureDigest === identity.captureDigest &&
    receipt.requestDigest === identity.requestDigest &&
    receipt.appBaseline?.docs.provenanceDigest === identity.provenanceDigest
  );
}

function receiptMatchesRequest(
  receipt: HostBrowserReceiptV1,
  request: HostBrowserRequestV1,
): boolean {
  if (receipt.status === "passed" && receipt.scenarios.length !== request.scenarios.length) {
    return false;
  }
  if (receipt.scenarios.length > request.scenarios.length) return false;
  return receipt.scenarios.every((scenario, index) => {
    const requested = request.scenarios[index];
    if (!requested) return false;
    const viewport =
      requested.viewport === "wide" ? { width: 1280, height: 800 } : { width: 390, height: 844 };
    return (
      scenario.id === requested.id &&
      scenario.outcomeId === requested.outcomeId &&
      scenario.viewport.width === viewport.width &&
      scenario.viewport.height === viewport.height
    );
  });
}

function evidenceFile(file: string, bytes: Buffer): StoredEvidenceFile {
  return { path: file, bytes: bytes.length, sha256: sha256(bytes) };
}

function matchesFile(bytes: Buffer, expected: StoredEvidenceFile): boolean {
  return bytes.length === expected.bytes && sha256(bytes) === expected.sha256;
}

function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertDigest(value: string, min: number, max: number): void {
  if (!new RegExp(`^[a-f0-9]{${min},${max}}$`).test(value)) {
    throw new Error("Host evidence digest is invalid.");
  }
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}
