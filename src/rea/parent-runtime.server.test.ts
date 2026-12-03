import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { test, expect } from "vitest";
import { createParentRuntimeBridge, type ParentBridgeConstruction } from "./parent-runtime.server";
import { inventoryDigest } from "./runner-runtime/protocol.server.mjs";
import { fixture } from "./runner-test-fixtures.server";
import { sha256 } from "./runtime.server";
import type { RunnerOriginal } from "./runner.server";
function setup(
  options: {
    bootstrapCode?: number;
    manualBootstrap?: boolean;
    inventoryFault?: "missing" | "size" | "hash";
    wrongProof?: "jobId" | "nonce";
    malformedSession?: boolean;
    rejectConstruction?: boolean;
    lateJoinIO?: boolean;
    diagnostics?: boolean;
    lateReadError?: "EIO" | "ERR_ASSERTION";
    joinError?: boolean;
    throwingDiagnostic?: boolean;
    invalidPendingFD?: boolean;
  } = {},
) {
  const base = fixture(),
    root = "/Applications/open-Factory.app",
    resources = root + "/Contents/Resources";
  const host = {
    serverId: "actual-server",
    home: "/owned-daemon",
    pluginId: "software-factory",
    installationId: "software-factory",
    packagedRuntime: {
      resourcesPath: resources,
      nodeExecPath:
        root + "/Contents/Frameworks/open-Factory Helper.app/Contents/MacOS/open-Factory Helper",
    },
  };
  const owner = { installId: host.pluginId, hostId: host.serverId, workspaceId: "owned-workspace" };
  const buildBytes = Buffer.from(
    JSON.stringify({
      productName: "open-Factory",
      teamId: "W9YFTLP24W",
      parentBootstrapPolicy: "owned-root1-plus-parent39-v1",
    }),
  );
  const bindingBytes = Buffer.from("inert sealed fixture bytes");
  base.manifest.inventory.push(
    {
      path: "runtime-binding-v1/binding.mjs",
      bytes: bindingBytes.length,
      sha256: sha256(bindingBytes),
    },
    {
      path: "runtime-binding-v1/build-expectations.json",
      bytes: buildBytes.length,
      sha256: sha256(buildBytes),
    },
  );
  if (options.inventoryFault) {
    const row = base.manifest.inventory.find(
      (row) => row.path === "runtime-binding-v1/binding.mjs",
    )!;
    if (options.inventoryFault === "missing")
      base.manifest.inventory = base.manifest.inventory.filter((item) => item !== row);
    else if (options.inventoryFault === "size") row.bytes++;
    else row.sha256 = "a".repeat(64);
  }
  base.manifest.inventory.sort((a, b) => (a.path < b.path ? -1 : 1));
  base.manifest.inventorySha256 = inventoryDigest(base.manifest.inventory);
  const manifestBytes = Buffer.from(JSON.stringify(base.manifest));
  const descriptor = { ...base.descriptor, owner, resourceDigest: sha256(manifestBytes) };
  const jobRoot = path.join(
    host.home,
    "plugin-runtime",
    sha256(host.pluginId),
    "rea-v1",
    descriptor.jobId,
  );
  const descriptorBytes = Buffer.from(JSON.stringify(descriptor));
  let releaseJoin: () => void = () => {};
  let now = 1000,
    imports = 0,
    constructed = 0,
    resolutions = 0,
    spent = 0;
  const commands: unknown[] = [],
    children: ReturnType<typeof child>[] = [];
  const diagnosticRows: Readonly<Record<string, unknown>>[] = [];
  let diagnosticCalls = 0;
  function child(code = 0, manual = false) {
    const value = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const close = () => {
      value.stdout.end();
      value.stderr.end();
      value.emit("exit", code, null);
      value.emit("close", code, null);
    };
    if (!manual) queueMicrotask(close);
    return { value: value as unknown as RunnerOriginal, close };
  }
  const construction: ParentBridgeConstruction = {
    uid: 501,
    platform: "darwin",
    arch: "arm64",
    userReadRoot: "/real-os-home",
    ...(options.diagnostics || options.throwingDiagnostic
      ? {
          parentTimingDiagnostic: (row: Readonly<Record<string, unknown>>) => {
            diagnosticCalls++;
            diagnosticRows.push(row);
            if (options.throwingDiagnostic) throw Error("private diagnostic sink");
          },
        }
      : {}),
    spawn(spec) {
      commands.push(spec);
      expect(spec.command).toBe("/usr/bin/codesign");
      const c = child(
        commands.length === 1 ? (options.bootstrapCode ?? 0) : 0,
        commands.length === 1 && options.manualBootstrap,
      );
      children.push(c);
      return c.value;
    },
    io: {
      pendingFD: () => (options.invalidPendingFD ? Number.NaN : 0),
      canonical: async (file, directory) => ({
        dev: 1,
        ino: 1,
        mode: file === jobRoot ? 0o40700 : directory ? 0o40755 : 0o100644,
        uid: 501,
        size: 1,
        mtimeMs: 1,
        ctimeMs: 1,
        directory,
      }),
      read: async (file) => {
        if (options.lateReadError && file.endsWith("runtime-manifest.json")) {
          await Promise.resolve();
          now = 82000;
          throw Object.assign(Error("private source detail"), { code: options.lateReadError });
        }
        return file.endsWith("job.json")
          ? descriptorBytes
          : file.endsWith("runtime-manifest.json")
            ? manifestBytes
            : file.endsWith("build-expectations.json")
              ? buildBytes
              : bindingBytes;
      },
    },
    async importModule() {
      imports++;
      return {
        bindingVersion: "runtime-binding-v1",
        createSession() {
          throw Error("must-not-call-child");
        },
        createParentSession(admission: Record<string, unknown>, ports: Record<string, unknown>) {
          constructed++;
          if (options.rejectConstruction) return Promise.reject(Error("construction-refused"));
          if (options.malformedSession) return {};
          expect(admission.originalEnd).toBe(91000);
          expect(Object.isFrozen(admission)).toBe(true);
          const spawn = ports.spawnOriginal as ParentBridgeConstruction["spawn"];
          return {
            async resolve() {
              resolutions++;
              for (let i = 0; i < 13; i++) {
                const c = spawn({
                  command: "/usr/bin/codesign",
                  args: ["--verify", "fixed"],
                  cwd: jobRoot,
                  env: {},
                  shell: false,
                  detached: false,
                  stdio: ["pipe", "pipe", "pipe"],
                });
                c.stdout.on("data", () => undefined);
                c.stderr.on("data", () => undefined);
                await new Promise<void>((resolve) => c.once("close", () => resolve()));
                spent++;
              }
              return {
                resourceDigest: descriptor.resourceDigest,
                version: "6.5.0",
                adapterVersion: "owned-static-v1",
              };
            },
            async join() {
              if (options.joinError) throw Object.assign(Error("private join"), { code: "EIO" });
              if (options.lateJoinIO) {
                const pending = new Promise<void>((resolve) => {
                  releaseJoin = resolve;
                });
                (ports.track as (value: Promise<void>) => Promise<void>)(pending);
              }
              return {
                joined: true,
                uncertain: false,
                pendingIO: 0,
                attestation: { lane: "parent", spent },
              };
            },
            receipt() {
              return {
                jobId: options.wrongProof === "jobId" ? "wrong" : descriptor.jobId,
                nonce: options.wrongProof === "nonce" ? "wrong" : descriptor.nonce,
                originalEnd: 91000,
                owner,
                resourceDigest: descriptor.resourceDigest,
                bindingSha256: sha256(bindingBytes),
                buildExpectationsSha256: sha256(buildBytes),
                attestation: { lane: "parent", spent },
              };
            },
          };
        },
      };
    },
  };
  const bridge = createParentRuntimeBridge(
    { host, owner, jobRoot, descriptorBytes, originalEnd: 91000 },
    { now: () => now, wait: async (original) => original },
    construction,
  );
  return {
    bridge,
    commands,
    diagnosticRows,
    diagnosticCalls: () => diagnosticCalls,
    children,
    setNow: (value: number) => {
      now = value;
    },
    imports: () => imports,
    constructed: () => constructed,
    resolutions: () => resolutions,
    releaseJoin: () => releaseJoin(),
  };
}
test("parent timing new: actual three resolves and join keep ordinal and original ends", async () => {
  const f = setup({ diagnostics: true });
  for (let ordinal = 1; ordinal <= 3; ordinal++) {
    if (ordinal === 3) f.setNow(82000);
    await f.bridge.resolveVerifiedRuntime().completion;
  }
  await f.bridge.join(91000);
  expect(f.commands).toHaveLength(40);
  expect(f.diagnosticRows.map((row) => [row.event, row.ordinal])).toEqual([
    ["resolve_start", 1],
    ["resolve_returned", 1],
    ["resolve_start", 2],
    ["resolve_returned", 2],
    ["resolve_start", 3],
    ["resolve_returned", 3],
    ["join_returned", null],
  ]);
  expect(f.diagnosticRows.every((row) => row.originalEnd === 91000 && row.workEnd === 81000)).toBe(
    true,
  );
  expect((f.diagnosticRows[5].facts as Record<string, unknown>).validatedAttestationSpent).toBe(39);
});

test("parent timing new: actual bootstrap refusal stays first failure through join", async () => {
  const f = setup({ diagnostics: true, bootstrapCode: 1 });
  const original = f.bridge.resolveVerifiedRuntime().completion;
  await expect(original).rejects.toThrow();
  await f.bridge.join(91000);
  const refusal = f.diagnosticRows.find((row) => row.event === "resolve_returned");
  if (!refusal) throw Error("missing diagnostic refusal");
  expect((refusal.facts as Record<string, unknown>).firstFailureStage).toBe("bootstrap");
  expect((refusal.facts as Record<string, unknown>).firstFailureCategory).toBe("assertion_refused");
  const joined = f.diagnosticRows.at(-1);
  if (!joined) throw Error("missing join diagnostic");
  expect(joined.event).toBe("join_returned");
  expect((joined.facts as Record<string, unknown>).firstFailureStage).toBe("bootstrap");
  expect(f.commands).toHaveLength(1);
});

test.each([
  ["EIO", "io_refused"],
  ["ERR_ASSERTION", "assertion_refused"],
] as const)(
  "parent timing new: late observation preserves original %s category %s",
  async (code, category) => {
    const f = setup({ diagnostics: true, lateReadError: code });
    await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toMatchObject({ code });
    const refusal = f.diagnosticRows.find((row) => row.event === "resolve_returned");
    if (!refusal) throw Error("missing diagnostic refusal");
    expect(refusal.remainingWorkMs).toBe(-1000);
    expect((refusal.facts as Record<string, unknown>).firstFailureStage).toBe("manifest");
    expect((refusal.facts as Record<string, unknown>).firstFailureCategory).toBe(category);
  },
);

test("parent timing review: swallowed join error retains its actual first category", async () => {
  const f = setup({ diagnostics: true, joinError: true });
  await f.bridge.resolveVerifiedRuntime().completion;
  expect(await f.bridge.join(91000)).toMatchObject({ joined: false, uncertain: true });
  const row = f.diagnosticRows.find((value) => value.event === "join_returned");
  if (!row) throw Error("missing join diagnostic");
  expect((row.facts as Record<string, unknown>).firstFailureStage).toBe("join");
  expect((row.facts as Record<string, unknown>).firstFailureCategory).toBe("io_refused");
});

test("parent timing review: start duration is null and invalid FD fact omits a row", async () => {
  const normal = setup({ diagnostics: true });
  await normal.bridge.resolveVerifiedRuntime().completion;
  expect(normal.diagnosticRows[0].event).toBe("resolve_start");
  expect(normal.diagnosticRows[0].operationMs).toBeNull();
  const invalid = setup({ diagnostics: true, invalidPendingFD: true });
  await invalid.bridge.resolveVerifiedRuntime().completion;
  expect(invalid.diagnosticRows).toHaveLength(0);
});

test("parent timing review: throwing sink cannot bypass eight-row emission cap", async () => {
  const f = setup({ throwingDiagnostic: true });
  for (let ordinal = 1; ordinal <= 3; ordinal++) {
    if (ordinal === 3) f.setNow(82000);
    await f.bridge.resolveVerifiedRuntime().completion;
  }
  for (let count = 0; count < 3; count++) await f.bridge.join(91000);
  expect(f.diagnosticCalls()).toBe(8);
  expect(f.commands).toHaveLength(40);
});

test("parent timing final review: early drain fence attributes failure to join", async () => {
  const f = setup({ diagnostics: true });
  await f.bridge.resolveVerifiedRuntime().completion;
  f.setNow(91000);
  await expect(f.bridge.join(91000)).rejects.toThrow("parent-runtime-deadline");
  const row = f.diagnosticRows.find((value) => value.event === "join_returned");
  if (!row) throw Error("missing early join refusal");
  expect((row.facts as Record<string, unknown>).firstFailureStage).toBe("join");
  expect((row.facts as Record<string, unknown>).firstFailureCategory).toBe("assertion_refused");
});
test("one bootstrap authenticates before import; three actual parent resolutions retain composite40", async () => {
  const f = setup();
  expect(f.commands).toHaveLength(0);
  for (let i = 0; i < 3; i++) {
    if (i === 2) f.setNow(82000);
    const result = await f.bridge.resolveVerifiedRuntime().completion;
    expect(result?.userReadRoot).toBe("/real-os-home");
  }
  expect(f.imports()).toBe(1);
  expect(f.constructed()).toBe(1);
  expect(f.resolutions()).toBe(3);
  expect(f.commands).toHaveLength(40);
  expect((await f.bridge.join(91000)).joined).toBe(true);
  expect(f.bridge.receipt().spentTotal).toBe(40);
  await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toThrow();
  expect(f.commands).toHaveLength(40);
});
test("failed actual bootstrap prevents sealed import without retry", async () => {
  const f = setup({ bootstrapCode: 1 });
  await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toThrow();
  expect(f.imports()).toBe(0);
  expect(f.commands).toHaveLength(1);
  await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toThrow();
  expect(f.commands).toHaveLength(1);
});
test("pending bootstrap original is retained and cannot import until real close and drains", async () => {
  const f = setup({ manualBootstrap: true });
  const envelope = f.bridge.resolveVerifiedRuntime();
  void envelope.completion.catch(() => undefined);
  for (let i = 0; i < 100 && f.children.length === 0; i++) await Promise.resolve();
  expect(f.children).toHaveLength(1);
  expect(f.imports()).toBe(0);
  expect(f.bridge.receipt().bootstrap[0].closed).toBe(false);
  f.children[0].close();
  await envelope.completion;
  expect(f.imports()).toBe(1);
  expect((await f.bridge.join(91000)).joined).toBe(true);
});

test("actual binding bytes must match both canonical manifest inventory rows before import", async () => {
  for (const inventoryFault of ["missing", "size", "hash"] as const) {
    const f = setup({ inventoryFault });
    await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toThrow();
    expect(f.imports()).toBe(0);
  }
});
test("inner proof job and nonce are bound before accepting runtime", async () => {
  for (const wrongProof of ["jobId", "nonce"] as const) {
    const f = setup({ wrongProof });
    await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toThrow();
  }
});
test("malformed or rejected construction remains sticky uncertain after originals settle", async () => {
  for (const options of [{ malformedSession: true }, { rejectConstruction: true }]) {
    const f = setup(options);
    await expect(f.bridge.resolveVerifiedRuntime().completion).rejects.toThrow();
    const joined = await f.bridge.join(91000);
    expect(joined.joined).toBe(false);
    expect(joined.uncertain).toBe(true);
  }
});
test("join drains newly registered epochs and never succeeds with pending IO", async () => {
  const f = setup({ lateJoinIO: true });
  await f.bridge.resolveVerifiedRuntime().completion;
  let settled = false;
  const joined = f.bridge.join(91000);
  void joined.then(() => {
    settled = true;
  });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(settled).toBe(false);
  expect(f.bridge.receipt().pendingIO).toBeGreaterThan(0);
  f.releaseJoin();
  const result = await joined;
  expect(result.joined).toBe(true);
  expect(result.pendingIO).toBe(0);
});

test("bootstrap requirement is literal source, retains strict Apple Team and identifier", async () => {
  const f = setup();
  await f.bridge.resolveVerifiedRuntime().completion;
  expect(f.commands[0]).toMatchObject({
    command: "/usr/bin/codesign",
    args: [
      "--verify",
      "--deep",
      "--strict",
      '--test-requirement==anchor apple generic and certificate leaf[subject.OU] = "W9YFTLP24W" and identifier "app.openfactory.desktop"',
      "/Applications/open-Factory.app",
    ],
  });
  expect((await f.bridge.join(91000)).joined).toBe(true);
});
