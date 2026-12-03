import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { softwareApplicationPreset } from "./assemblies/presets.shared";
import { FactoryCommandSchema } from "./contracts.shared";
import { formTeam } from "./formation/form-team.shared";
import type { PackDigest } from "./ids.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "./harness/provider-capabilities.server";
import { bundledPackRoot, exportPack, importPack, loadPackFromDir } from "./packs/pack-io.server";
import { FactoryPackSchema } from "./packs/pack.shared";
import {
  authorizeDelivery,
  authorizePlan,
  assertCommandRevision,
  parseDeliveryLabel,
  parseEngineFact,
} from "./policy/factory-policy.shared";
import { parseStructuredResult, parseStationResult } from "./policy/structured-result.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";
import greenfieldRun from "./fixtures/greenfield-run.json";
import prRun from "./fixtures/pr-run.json";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

const BINDINGS = [
  { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
];

function presetInput(packDigest: PackDigest) {
  return {
    packDigest,
    defaultMakerProvider: "codex/gpt-5.4" as const,
    documentationProvider: "codex/gpt-5.4" as const,
    providerPool: ["codex/gpt-5.4", "claude/opus"] as ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  };
}

describe("contracts", () => {
  test("fixtures parse", () => {
    expect(FactorySnapshotSchema.parse(greenfieldRun).factoryId).toBe("factory_greenfield01");
    expect(FactorySnapshotSchema.parse(prRun).mode).toBe("pull_request");
  });

  test("unknown pack fields fail", () => {
    expect(() =>
      FactoryPackSchema.parse({
        schemaVersion: 1,
        id: "software-application.v1",
        modes: ["greenfield_product"],
        roles: { discovery: { skill: "product-discovery", authority: "read" } },
        gates: [],
        completion: {
          primaryOutcome: "working_application",
          allowNonCriticalGaps: true,
          requiredReceipts: ["runnable"],
        },
        resolvedProviderClasses: { claude: "anthropic-claude" },
      }),
    ).toThrow();
  });

  test("illegal success labels fail", () => {
    expect(parseDeliveryLabel("success").ok).toBe(false);
    expect(parseDeliveryLabel("complete").ok).toBe(false);
    expect(parseEngineFact("success").ok).toBe(false);
    expect(parseDeliveryLabel("verified").ok).toBe(true);
    expect(parseEngineFact("completed").ok).toBe(true);
  });

  test("stale revisions fail", () => {
    expect(
      FactoryCommandSchema.parse({
        id: "cmd_interrupt",
        expectedRevision: 1,
        kind: "interrupt",
      }).kind,
    ).toBe("interrupt");
    const command = FactoryCommandSchema.parse({
      id: "cmd_1",
      expectedRevision: 1,
      kind: "steer",
    });
    expect(assertCommandRevision(2, command).ok).toBe(false);
    expect(assertCommandRevision(1, command).ok).toBe(true);
  });

  test("structured results reject fences and unknown fields", () => {
    const schema = z.object({ ok: z.boolean() }).strict();
    expect(() => parseStructuredResult('```json\n{"ok":true}\n```', schema)).toThrow();
    expect(() => parseStructuredResult('{"ok":true,"extra":1}', schema)).toThrow();
    expect(parseStructuredResult('{"ok":true}', schema)).toEqual({ ok: true });
    expect(parseStationResult('```json\n{"ok":true}\n```', schema)).toEqual({ ok: true });
  });
});

describe("packs", () => {
  test("bundled packs parse and export/import preserves digest", async () => {
    const app = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const pr = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    expect(app.pack.id).toBe("software-application.v1");
    expect(pr.pack.id).toBe("pull-request.v1");
    const dest = await tempDir("factory-pack-export-");
    const exported = await exportPack(app.root, path.join(dest, "copy"));
    expect(exported.digest).toBe(app.digest);
    const imported = await importPack(exported.root, path.join(dest, "import"), app.digest);
    expect(imported.digest).toBe(app.digest);
  });

  test("pack tampering changes the digest and import rejects the pin", async () => {
    const app = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const dest = await tempDir("factory-pack-tamper-");
    const exported = await exportPack(app.root, path.join(dest, "copy"));
    await writeFile(path.join(exported.root, "skills", "implementation.md"), "tampered\n");
    await expect(importPack(exported.root, path.join(dest, "import"), app.digest)).rejects.toThrow(
      /digest mismatch/,
    );
  });
});

describe("formation", () => {
  test("human, system, and hybrid modes produce policy-valid plans", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset(presetInput(pack.digest));
    const system = formTeam({
      pack: pack.pack,
      assembly: { ...assembly, formation: { mode: "system", pinnedStations: [] } },
      bindings: BINDINGS,
    });
    expect(authorizePlan(pack.pack, assembly, system.plan)).toEqual({ ok: true });
    expect(system.plan.resolvedAssurance).toBe("independent");

    const hybrid = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    expect(authorizePlan(pack.pack, assembly, hybrid.plan)).toEqual({ ok: true });

    const human = formTeam({
      pack: pack.pack,
      assembly: {
        ...assembly,
        formation: {
          mode: "human",
          pinnedStations: Object.keys(pack.pack.roles).map((role) => ({ role })),
        },
      },
      bindings: BINDINGS,
    });
    expect(human.gaps).toEqual([]);
    expect(authorizePlan(pack.pack, assembly, human.plan)).toEqual({ ok: true });
  });

  test("same-class independent review is rejected", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset(presetInput(pack.digest));
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    const broken = {
      ...formed.plan,
      resolvedAssurance: "independent" as const,
      stations: formed.plan.stations.map((station) => ({
        ...station,
        independenceClass: "anthropic-claude",
      })),
    };
    expect(authorizePlan(pack.pack, assembly, broken).ok).toBe(false);
  });
});

describe("delivery", () => {
  test("greenfield delivery without a crash-free start is failure", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const receipts = {
      approach: true,
      intent: true,
      experience: true,
      technical: true,
      runnable: true,
      dependency: true,
      knowledge: true,
      integrity: true,
    };
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts,
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/app",
          crashed: true,
          ready: false,
          exitCode: 1,
          signal: null,
          httpStatus: null,
          primaryPath: "/",
        },
        proposedLabel: "verified",
        productLook: "verified",
      }).ok,
    ).toBe(false);
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts,
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/app",
          crashed: false,
          ready: true,
          exitCode: 0,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
        proposedLabel: "verified",
        productLook: "verified",
      }),
    ).toEqual({ ok: true });
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts,
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/app",
          crashed: false,
          ready: true,
          exitCode: 0,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
        proposedLabel: "verified",
        productLook: "failed",
      }).ok,
    ).toBe(false);
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts,
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/app",
          crashed: false,
          ready: true,
          exitCode: 0,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
        proposedLabel: "verified",
      }).ok,
    ).toBe(false);
  });
});

describe("client boundary", () => {
  test("client modules do not import server modules", async () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const files: string[] = [];
    async function walk(dir: string) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
          continue;
        }
        if (entry.name.endsWith(".client.tsx") || entry.name.endsWith(".client.ts")) {
          files.push(full);
        }
      }
    }
    await walk(root);
    for (const file of files) {
      const source = await readFile(file, "utf8");
      expect(source.includes(".server")).toBe(false);
    }
  });
});
