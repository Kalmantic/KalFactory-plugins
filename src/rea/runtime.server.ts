import assert from "node:assert/strict";
import path from "node:path";
import { createHash } from "node:crypto";
import { parseManifest, type Manifest } from "./runner-runtime/protocol.server.mjs";
export const sha256 = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");
/** Trusted construction ports retain every pre-return IO original. A throw is
 * acquisition-unknown; only a returned settled envelope can prove joined IO.
 * The deadline comes from durable admission, never a caller DTO or fresh timer. */
export interface AdmissionEnvelope<T> {
  readonly originalEnd: number;
  readonly completion: Promise<T>;
  readonly signal?: AbortSignal;
}
export interface ClockPorts {
  now(): number;
  wait<T>(promise: Promise<T>, end: number): Promise<T>;
}
export interface VerifiedRuntime {
  readonly manifestBytes: Buffer;
  readonly resourceDigest: string;
  readonly resourcesRoot: string;
  readonly frameworksRoot: string;
  readonly userReadRoot: string;
}
export interface RuntimeData extends VerifiedRuntime {
  readonly manifest: Manifest;
  readonly runtimeRoot: string;
  readonly helper: string;
  readonly entry: string;
}
declare const runtimeBrand: unique symbol;
export interface RuntimeHandle {
  readonly [runtimeBrand]: true;
}
export type RuntimeResolution =
  | { ok: true; runtime: RuntimeHandle }
  | {
      ok: false;
      code: "runtime_unavailable" | "runtime_invalid" | "runtime_deadline";
      retryAllowed: false;
    };
/** Track actual promises rather than just the deadline views. No rejection is
 * left unobserved; a timed-out original stays pending and owns quarantine. */
export class UncertainIO extends Error {}
export class Operations {
  readonly pending = new Set<Promise<unknown>>();
  uncertain = false;
  afterYield: (() => void) | undefined;
  invoke<T>(ports: ClockPorts, end: number, call: () => Promise<T>): Promise<T> {
    assert(ports.now() < end);
    this.afterYield?.();
    try {
      return this.track(call());
    } catch (error) {
      this.uncertain = true;
      throw error;
    }
  }
  track<T>(promise: Promise<T>): Promise<T> {
    this.pending.add(promise);
    void promise.then(
      () => this.pending.delete(promise),
      (error) => {
        if (error instanceof UncertainIO) this.uncertain = true;
        this.pending.delete(promise);
      },
    );
    return promise;
  }
  async bounded<T>(ports: ClockPorts, promise: Promise<T>, end: number): Promise<T> {
    const original = this.track(promise);
    assert(ports.now() < end);
    const result = await ports.wait(original, end);
    assert(ports.now() < end);
    this.afterYield?.();
    return result;
  }
}
export function validEnd(end: number, now: number): boolean {
  return (
    Number.isSafeInteger(end) &&
    Number.isSafeInteger(now) &&
    now >= 0 &&
    end > now &&
    end - now <= 90000
  );
}
function canonical(value: string): void {
  assert(
    path.isAbsolute(value) &&
      path.normalize(value) === value &&
      value !== "/" &&
      !Array.from(value).some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ),
  );
}
function freezeData(value: unknown): void {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeData(child);
    Object.freeze(value);
  }
}
export function createRuntimeAuthority(
  ports: ClockPorts & { resolveVerifiedRuntime(): AdmissionEnvelope<VerifiedRuntime | null> },
) {
  const brands = new WeakMap<object, RuntimeData>();
  const originals: Operations[] = [];
  return {
    async resolveRuntime(): Promise<RuntimeResolution> {
      const io = new Operations();
      originals.push(io);
      let end = 0;
      try {
        const envelope = ports.resolveVerifiedRuntime();
        end = envelope.originalEnd;
        const completion = io.track(envelope.completion);
        assert(validEnd(end, ports.now()));
        const value = await io.bounded(ports, completion, end);
        envelope.signal?.throwIfAborted();
        if (!value) return { ok: false, code: "runtime_unavailable", retryAllowed: false };
        const manifestBytes = Buffer.from(value.manifestBytes);
        assert(sha256(manifestBytes) === value.resourceDigest);
        const manifest = parseManifest(manifestBytes);
        freezeData(manifest);
        for (const item of [value.resourcesRoot, value.frameworksRoot, value.userReadRoot])
          canonical(item);
        const contents = path.dirname(value.resourcesRoot);
        assert(
          path.basename(value.resourcesRoot) === "Resources" &&
            path.basename(contents) === "Contents" &&
            path.dirname(contents).endsWith(".app"),
        );
        assert(value.frameworksRoot === path.join(contents, "Frameworks"));
        const appName = path.basename(path.dirname(contents), ".app");
        const helper = path.join(
          value.frameworksRoot,
          `${appName} Helper.app/Contents/MacOS/${appName} Helper`,
        );
        assert(manifest.helper.relativePath === path.relative(contents, helper));
        const runtimeRoot = path.join(value.resourcesRoot, "rea"),
          entry = path.join(runtimeRoot, "runner-v1/entry.mjs");
        const handle = Object.freeze({}) as RuntimeHandle;
        brands.set(
          handle,
          Object.freeze({ ...value, manifestBytes, manifest, runtimeRoot, entry, helper }),
        );
        return { ok: true, runtime: handle };
      } catch {
        let expired = false;
        try {
          expired = end > 0 && ports.now() >= end;
        } catch {}
        return {
          ok: false,
          code: expired ? "runtime_deadline" : "runtime_invalid",
          retryAllowed: false,
        };
      }
    },
    async verify(data: RuntimeData, io: Operations, end: number): Promise<void> {
      let envelope: AdmissionEnvelope<VerifiedRuntime | null>;
      assert(ports.now() < end);
      io.afterYield?.();
      try {
        envelope = ports.resolveVerifiedRuntime();
      } catch (error) {
        io.uncertain = true;
        throw error;
      }
      const original = io.track(envelope.completion);
      assert(validEnd(envelope.originalEnd, ports.now()));
      const value = await io.bounded(ports, original, Math.min(end, envelope.originalEnd));
      envelope.signal?.throwIfAborted();
      assert(
        value &&
          value.resourceDigest === data.resourceDigest &&
          value.manifestBytes.equals(data.manifestBytes) &&
          value.resourcesRoot === data.resourcesRoot &&
          value.frameworksRoot === data.frameworksRoot &&
          value.userReadRoot === data.userReadRoot,
      );
    },
    lookup(value: unknown): RuntimeData | null {
      return value !== null && typeof value === "object" ? (brands.get(value) ?? null) : null;
    },
  };
}
