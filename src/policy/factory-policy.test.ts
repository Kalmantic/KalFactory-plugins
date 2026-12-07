import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  ArchitectureContractSchema,
  type ArchitectureContractV1,
  type FactoryClaimV1,
  type ReceiptPresence,
} from "../contracts.shared";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import { formTeam } from "../formation/form-team.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import {
  authorizeAcceptedPlan,
  authorizeAssurance,
  authorizeClaimProvenance,
  authorizeDelivery,
  authorizeIntent,
  authorizeLimits,
  authorizeParallelWriteScope,
  authorizeStationAuthority,
  parseEngineFact,
  statusAfterEngineCompletion,
} from "./factory-policy.shared";

const BINDINGS = [
  { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
];

function presentReceipts(overrides: Partial<ReceiptPresence> = {}): ReceiptPresence {
  return {
    approach: true,
    intent: true,
    experience: true,
    technical: true,
    runnable: true,
    dependency: true,
    knowledge: true,
    integrity: true,
    ...overrides,
  };
}

function architecture(overrides: Partial<ArchitectureContractV1> = {}): ArchitectureContractV1 {
  return {
    revision: 1,
    intentDigest: "sha256:intent",
    modules: [
      {
        id: "web",
        responsibility: "ui",
        writeScopes: ["src/web"],
        dependsOn: [],
        interfaces: ["WebApi"],
        acceptanceChecks: ["web.test.ts"],
      },
      {
        id: "api",
        responsibility: "api",
        writeScopes: ["src/api"],
        dependsOn: [],
        interfaces: ["Api"],
        acceptanceChecks: ["api.test.ts"],
      },
    ],
    sharedContracts: [
      {
        id: "protocol",
        schemaOrPath: "src/shared/protocol.ts",
        consumers: ["web", "api"],
        contractTests: ["protocol.test.ts"],
      },
    ],
    integrationOrder: ["web", "api"],
    integrationChecks: ["e2e.test.ts"],
    ...overrides,
  };
}

describe("factory policy", () => {
  test("accepted software-application plans pass the composite gate", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    expect(
      authorizeAcceptedPlan({ pack: pack.pack, assembly, plan: formed.plan, architecture: null }),
    ).toEqual({
      ok: true,
    });
    expect(authorizeStationAuthority(pack.pack, formed.plan)).toEqual({ ok: true });
  });

  test("authority mismatch is rejected", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    const broken = {
      ...formed.plan,
      stations: formed.plan.stations.map((station) =>
        station.role === "implementation" ? { ...station, authority: "read" as const } : station,
      ),
    };
    expect(authorizeStationAuthority(pack.pack, broken).ok).toBe(false);
  });

  test("plan revision over the assembly limit is rejected", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    assembly.limits.maxPlanRevisions = 4;
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    expect(
      authorizeLimits(assembly, { ...formed.plan, revision: assembly.limits.maxPlanRevisions + 1 })
        .ok,
    ).toBe(false);
  });

  test("independent_required rejects a single-path plan", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    expect(
      authorizeAssurance(
        {
          ...assembly,
          assurance: { mode: "independent_required", allowSinglePathFallback: false },
        },
        { ...formed.plan, resolvedAssurance: "single_path" },
      ).ok,
    ).toBe(false);
  });

  test("parallel writers require integration, architecture, and non-overlapping scopes", () => {
    const writers = {
      revision: 1,
      resolvedAssurance: "independent" as const,
      stations: [
        {
          stationId: "station_frontend",
          role: "frontend",
          skillId: "implementation",
          authority: "write" as const,
          provider: "codex/gpt-5.4" as const,
          independenceClass: "openai-codex",
          providerPin: "preferred" as const,
          parallelizable: true,
          reviewsOutput: null,
        },
        {
          stationId: "station_backend",
          role: "backend",
          skillId: "implementation",
          authority: "write" as const,
          provider: "claude/opus" as const,
          independenceClass: "anthropic-claude",
          providerPin: "preferred" as const,
          parallelizable: true,
          reviewsOutput: null,
        },
      ],
    };
    expect(authorizeParallelWriteScope({ plan: writers, architecture: null }).ok).toBe(false);
    const withIntegration = {
      ...writers,
      stations: [
        ...writers.stations,
        {
          stationId: "station_integration",
          role: "integration",
          skillId: "integration",
          authority: "write" as const,
          provider: "codex/gpt-5.4" as const,
          independenceClass: "openai-codex",
          providerPin: "preferred" as const,
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    };
    expect(
      authorizeParallelWriteScope({ plan: withIntegration, architecture: architecture() }),
    ).toEqual({ ok: true });
    expect(
      authorizeParallelWriteScope({
        plan: withIntegration,
        architecture: architecture({
          modules: [
            {
              id: "web",
              responsibility: "ui",
              writeScopes: ["src"],
              dependsOn: [],
              interfaces: ["WebApi"],
              acceptanceChecks: ["web.test.ts"],
            },
            {
              id: "api",
              responsibility: "api",
              writeScopes: ["src/api"],
              dependsOn: [],
              interfaces: ["Api"],
              acceptanceChecks: ["api.test.ts"],
            },
          ],
        }),
      }).ok,
    ).toBe(false);
    expect(
      authorizeParallelWriteScope({
        plan: withIntegration,
        architecture: architecture({
          modules: [
            {
              id: "backend",
              responsibility: "HTTP process, static hosting for GET /, and /health",
              writeScopes: ["src", "server.mjs", "package.json"],
              dependsOn: [],
              interfaces: ["GET /", "GET /health"],
              acceptanceChecks: ["GET /health returns 200"],
            },
            {
              id: "frontend",
              responsibility: "Usable product page at GET /",
              writeScopes: ["public", "tests"],
              dependsOn: ["backend"],
              interfaces: ["GET /"],
              acceptanceChecks: ["tests/ holds the spec files"],
            },
          ],
          sharedContracts: [],
          integrationOrder: ["backend", "frontend"],
          integrationChecks: ["GET /health", "GET /"],
        }),
      }),
    ).toEqual({ ok: true });
    expect(
      authorizeParallelWriteScope({
        plan: withIntegration,
        architecture: architecture({
          modules: [
            {
              id: "backend",
              responsibility: "HTTP process, static hosting for GET /, and /health",
              writeScopes: ["src", "server.mjs", "package.json"],
              dependsOn: [],
              interfaces: ["GET /", "GET /health"],
              acceptanceChecks: ["GET /health returns 200"],
            },
            {
              id: "frontend",
              responsibility: "Usable product page at GET /",
              writeScopes: ["public", "tests"],
              dependsOn: ["backend"],
              interfaces: ["GET /"],
              acceptanceChecks: ["tests/ holds the spec files"],
            },
          ],
          sharedContracts: [
            "Verification seam: backend owns npm run verify; frontend owns the runner.",
          ],
          integrationOrder: ["backend", "frontend"],
          integrationChecks: ["GET /health", "GET /"],
        }),
      }),
    ).toEqual({ ok: true });
    expect(
      ArchitectureContractSchema.parse({
        revision: 2,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "backend",
            responsibility: "HTTP process",
            writeScopes: ["src", "server.mjs", "package.json"],
            dependsOn: [],
            interfaces: ["GET /"],
            acceptanceChecks: ["GET /health"],
          },
          {
            id: "frontend",
            responsibility: "UI",
            writeScopes: ["public", "tests"],
            dependsOn: ["backend"],
            interfaces: ["GET /"],
            acceptanceChecks: ["tests/ holds the spec files"],
          },
        ],
        sharedContracts: ["Static document seam: backend serves public/."],
        integrationOrder: ["backend", "frontend"],
        integrationChecks: ["GET /"],
      }).sharedContracts,
    ).toEqual(["Static document seam: backend serves public/."]);
    expect(
      authorizeParallelWriteScope({
        plan: withIntegration,
        architecture: architecture({
          modules: [
            {
              id: "backend",
              responsibility: "HTTP process",
              writeScopes: ["src", "server.mjs"],
              dependsOn: [],
              interfaces: ["GET /", "GET /health"],
              acceptanceChecks: ["GET /health"],
            },
            {
              id: "frontend",
              responsibility: "UI",
              writeScopes: ["public", "tests", "package.json"],
              dependsOn: ["backend"],
              interfaces: ["GET /"],
              acceptanceChecks: ["tests/ holds the spec files"],
            },
          ],
          sharedContracts: [],
          integrationOrder: ["backend", "frontend"],
          integrationChecks: ["GET /health"],
        }),
      }).ok,
    ).toBe(false);
    expect(
      authorizeParallelWriteScope({
        plan: withIntegration,
        architecture: architecture({
          modules: [
            {
              id: "backend",
              responsibility: "HTTP process",
              writeScopes: ["src"],
              dependsOn: [],
              interfaces: ["GET /health"],
              acceptanceChecks: ["GET /health"],
            },
            {
              id: "frontend",
              responsibility: "UI",
              writeScopes: ["public"],
              dependsOn: [],
              interfaces: ["GET /"],
              acceptanceChecks: ["heading"],
            },
          ],
          sharedContracts: [],
          integrationOrder: ["backend", "frontend"],
          integrationChecks: ["GET /health"],
        }),
      }).ok,
    ).toBe(false);
    expect(
      authorizeParallelWriteScope({
        plan: withIntegration,
        architecture: architecture({
          modules: [
            {
              id: "backend",
              responsibility: "HTTP process",
              writeScopes: ["src", "server.mjs", "package.json"],
              dependsOn: [],
              interfaces: ["GET /health"],
              acceptanceChecks: ["GET /health"],
            },
            {
              id: "frontend",
              responsibility: "UI",
              writeScopes: ["public"],
              dependsOn: [],
              interfaces: ["GET /"],
              acceptanceChecks: ["tests/ holds the spec files"],
            },
          ],
          sharedContracts: [],
          integrationOrder: ["backend", "frontend"],
          integrationChecks: ["GET /health"],
        }),
      }).ok,
    ).toBe(false);
  });

  test("intent and receipts cannot be skipped for delivery", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    expect(authorizeIntent(pack.pack, presentReceipts({ intent: false })).ok).toBe(false);
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts: presentReceipts({ intent: false }),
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

  test("greenfield delivery without a real product look is failure", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const runnable = {
      startCommand: ["node", "server.mjs"],
      cwd: "/tmp/app",
      crashed: false,
      ready: true,
      exitCode: 0,
      signal: null,
      httpStatus: 200,
      primaryPath: "/",
    };
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts: presentReceipts({}),
        runnable,
        proposedLabel: "verified",
        productLook: "failed",
      }),
    ).toMatchObject({ ok: false, code: "product_look_failed" });
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts: presentReceipts({}),
        runnable,
        proposedLabel: "verified",
        productLook: "verified",
      }),
    ).toEqual({ ok: true });
  });

  test("engine completion cannot write a Factory success status", () => {
    expect(parseEngineFact("verified").ok).toBe(false);
    expect(
      statusAfterEngineCompletion(["accepted", "queued", "started", "completed", "checkpointed"]),
    ).toBe("running");
    expect(() => statusAfterEngineCompletion(["completed", "verified"])).toThrow(
      /Workflow engines cannot assert "verified"/,
    );
    const claim: FactoryClaimV1 = {
      id: "claim_1",
      kind: "control_judgment",
      sourceId: "engine:native.v1",
      statement: "verified",
      evidenceRefs: [],
    };
    expect(authorizeClaimProvenance(claim).ok).toBe(false);
    expect(
      authorizeClaimProvenance({
        ...claim,
        kind: "observed_fact",
        statement: "station_discovery completed",
      }),
    ).toEqual({ ok: true });
  });

  test("an extra prototype checking seat is rejected", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    const checking = formed.plan.stations.find((station) => station.role === "checking");
    const designIndex = formed.plan.stations.findIndex((station) => station.role === "design");
    if (!checking || designIndex < 0) {
      throw new Error("expected design and checking stations");
    }
    const extra = {
      ...checking,
      stationId: "station_prototype_checking",
    };
    const illegal = {
      ...formed.plan,
      stations: [
        ...formed.plan.stations.slice(0, designIndex + 1),
        extra,
        ...formed.plan.stations.slice(designIndex + 1),
      ],
    };
    const denied = authorizeAcceptedPlan({
      pack: pack.pack,
      assembly,
      plan: illegal,
      architecture: null,
    });
    expect(denied).toEqual({
      ok: false,
      code: "duplicate_role",
      message: "Plan includes duplicate pack roles",
    });
  });

  test("a reviewer parked before its author is still an authorized pack plan", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const formed = formTeam({ pack: pack.pack, assembly, bindings: BINDINGS });
    const stations = [...formed.plan.stations];
    const checkingIndex = stations.findIndex((station) => station.role === "checking");
    const checking = stations[checkingIndex];
    if (!checking || checkingIndex < 0) {
      throw new Error("expected checking station");
    }
    stations.splice(checkingIndex, 1);
    const designIndex = stations.findIndex((station) => station.role === "design");
    if (designIndex < 0) {
      throw new Error("expected design station");
    }
    stations.splice(designIndex + 1, 0, checking);
    expect(
      authorizeAcceptedPlan({
        pack: pack.pack,
        assembly,
        plan: { ...formed.plan, stations },
        architecture: null,
      }),
    ).toEqual({ ok: true });
  });

  test("pull-request delivery requires experience but not knowledge", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    expect(pack.pack.completion.requiredReceipts.includes("knowledge")).toBe(false);
    expect(pack.pack.completion.requiredReceipts.includes("experience")).toBe(true);
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts: presentReceipts({ knowledge: false, experience: false }),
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
      }),
    ).toMatchObject({ ok: false, code: "missing_receipt" });
    expect(
      authorizeDelivery({
        pack: pack.pack,
        receipts: presentReceipts({ knowledge: false, experience: true }),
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
      }),
    ).toEqual({ ok: true });
  });

  test("architecture reviewer skill accepts prose sharedContracts seams", async () => {
    const skill = await readFile(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../packs/software-application.v1/skills/architecture-reviewer.md",
      ),
      "utf8",
    );
    expect(skill).toContain("Do not bounce solely because the array contains sentences");
    expect(skill).not.toContain("the contract schema rejects them");
  });
});
