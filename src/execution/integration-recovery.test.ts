import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import {
  matchesCapturedIntegrationInputs,
  sameIntegrationInputs,
  validateIntegrationCapture,
  type IntegrationInputs,
  readIntegrationWorkspace,
  writeIntegrationWorkspace,
} from "./integration-recovery.server";
import { createGitArtifactStore } from "./git-artifact.server";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-integration-recovery-"));
  roots.push(repoRoot);
  await initEmptyGitDirectory(repoRoot);
  const artifacts = await createGitArtifactStore({ repoRoot });
  return { repoRoot, artifacts };
}

async function captureSource(
  artifacts: Awaited<ReturnType<typeof createGitArtifactStore>>,
  factoryId: string,
  stationId: string,
  file: string,
) {
  const opened = await artifacts.openGenerationWorktree({
    factoryId,
    generationId: stationId,
  });
  await mkdir(path.dirname(path.join(opened.cwd, file)), { recursive: true });
  await writeFile(path.join(opened.cwd, file), `${stationId}\n`);
  const capture = await artifacts.capture({
    cwd: opened.cwd,
    revision: `${stationId}-1`,
    factoryId,
  });
  return { ...capture, stationId };
}

describe("integration capture recovery", () => {
  test("accepts an owned exact station capture and rejects foreign refs, stations, and trees", async () => {
    const { repoRoot, artifacts } = await fixture();
    const owned = await captureSource(
      artifacts,
      "factory-owned",
      "station_implementation_frontend",
      "src/frontend.ts",
    );
    const refs = await artifacts.listCaptures("factory-owned");
    await expect(
      validateIntegrationCapture({
        repoRoot,
        stationId: owned.stationId,
        capture: owned,
        refs,
      }),
    ).resolves.toEqual({ commit: owned.commit, digest: owned.digest });

    const foreign = await captureSource(
      artifacts,
      "factory-foreign",
      owned.stationId,
      "src/foreign.ts",
    );
    await expect(
      validateIntegrationCapture({
        repoRoot,
        stationId: owned.stationId,
        capture: owned,
        refs: await artifacts.listCaptures("factory-foreign"),
      }),
    ).resolves.toBeNull();
    expect(foreign.commit).not.toBe(owned.commit);

    await expect(
      validateIntegrationCapture({
        repoRoot,
        stationId: "station_implementation_backend",
        capture: owned,
        refs,
      }),
    ).resolves.toBeNull();
    await expect(
      validateIntegrationCapture({
        repoRoot,
        stationId: owned.stationId,
        capture: owned,
        refs: [],
      }),
    ).resolves.toBeNull();
    await expect(
      validateIntegrationCapture({
        repoRoot,
        stationId: owned.stationId,
        capture: owned,
        refs: [
          {
            revision: "station_implementation_frontend-1",
            commit: "e".repeat(40),
          },
        ],
      }),
    ).resolves.toBeNull();
    await expect(
      validateIntegrationCapture({
        repoRoot,
        stationId: owned.stationId,
        capture: { commit: owned.commit, digest: "f".repeat(40) },
        refs,
      }),
    ).resolves.toBeNull();
    await artifacts.disposeFactory("factory-owned");
  });

  test("requires a complete marker and never falls back from an invalid present marker", async () => {
    const { repoRoot, artifacts } = await fixture();
    const source = await captureSource(
      artifacts,
      "factory-marker",
      "station_implementation",
      "server.mjs",
    );
    const inputs: IntegrationInputs = {
      version: 1,
      factoryId: "factory-marker",
      stationId: "station_integration",
      sources: [{ stationId: source.stationId, commit: source.commit, digest: source.digest }],
    };
    const opened = await artifacts.openGenerationWorktree({
      factoryId: "factory-marker",
      generationId: "station_integration",
      base: source.commit,
    });
    await writeFile(
      path.join(opened.cwd, ".gitignore"),
      ".openfactory/integration-inputs.v1.json\n",
    );
    await mkdir(path.join(opened.cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(opened.cwd, ".openfactory", "integration-inputs.v1.json"),
      JSON.stringify(inputs),
    );
    const integration = await artifacts.capture({
      cwd: opened.cwd,
      revision: "station_integration-1",
      factoryId: "factory-marker",
    });
    await expect(
      matchesCapturedIntegrationInputs({ repoRoot, capture: integration, inputs }),
    ).resolves.toBe(true);

    const invalidInputs = { ...inputs, stationId: "station_other" };
    await expect(
      matchesCapturedIntegrationInputs({ repoRoot, capture: integration, inputs: invalidInputs }),
    ).resolves.toBe(false);

    const malformedWorktree = await artifacts.openGenerationWorktree({
      factoryId: "factory-marker",
      generationId: "station_integration",
      base: integration.commit,
    });
    await writeFile(
      path.join(malformedWorktree.cwd, ".openfactory", "module-captures.json"),
      JSON.stringify({
        [source.stationId]: { commit: source.commit, digest: source.digest },
      }),
    );
    await writeFile(
      path.join(malformedWorktree.cwd, ".openfactory", "integration-inputs.v1.json"),
      '{"version":1,"sources":',
    );
    const malformed = await artifacts.capture({
      cwd: malformedWorktree.cwd,
      revision: "station_integration-2",
      factoryId: "factory-marker",
    });
    await expect(
      matchesCapturedIntegrationInputs({ repoRoot, capture: malformed, inputs }),
    ).resolves.toBe(false);
    await expect(
      matchesCapturedIntegrationInputs({ repoRoot, capture: source, inputs }),
    ).resolves.toBe(false);
    expect(sameIntegrationInputs(inputs, { ...inputs, factoryId: "factory-other" })).toBe(false);
    await artifacts.disposeFactory("factory-marker");
  });

  test("accepts legacy generic metadata and named sources only in architecture order", async () => {
    const { repoRoot, artifacts } = await fixture();
    const generic = await captureSource(
      artifacts,
      "factory-legacy",
      "station_implementation",
      "server.mjs",
    );
    const frontend = await captureSource(
      artifacts,
      "factory-legacy",
      "station_implementation_frontend",
      "src/frontend.ts",
    );
    const backend = await captureSource(
      artifacts,
      "factory-legacy",
      "station_implementation_backend",
      "src/backend.ts",
    );
    const opened = await artifacts.openGenerationWorktree({
      factoryId: "factory-legacy",
      generationId: "station_integration",
    });
    await mkdir(path.join(opened.cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(opened.cwd, ".openfactory", "module-captures.json"),
      JSON.stringify({
        [frontend.stationId]: { commit: frontend.commit, digest: frontend.digest },
        [backend.stationId]: { commit: backend.commit, digest: backend.digest },
      }),
    );
    await writeFile(
      path.join(opened.cwd, ".openfactory", "architecture-contract.v1.json"),
      JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["src"],
            dependsOn: [],
            interfaces: ["ui"],
            acceptanceChecks: ["ui"],
          },
          {
            id: "backend",
            responsibility: "api",
            writeScopes: ["src"],
            dependsOn: [],
            interfaces: ["api"],
            acceptanceChecks: ["api"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend", "backend"],
        integrationChecks: ["e2e"],
      }),
    );
    const legacy = await artifacts.capture({
      cwd: opened.cwd,
      revision: "station_integration-1",
      factoryId: "factory-legacy",
    });
    const refs = await artifacts.listCaptures("factory-legacy");
    const named: IntegrationInputs = {
      version: 1,
      factoryId: "factory-legacy",
      stationId: "station_integration",
      sources: [frontend, backend].map(({ stationId, commit, digest }) => ({
        stationId,
        commit,
        digest,
      })),
    };
    await expect(
      matchesCapturedIntegrationInputs({ repoRoot, capture: legacy, inputs: named }),
    ).resolves.toBe(true);
    await expect(
      matchesCapturedIntegrationInputs({
        repoRoot,
        capture: legacy,
        inputs: { ...named, sources: [...named.sources].reverse() },
      }),
    ).resolves.toBe(false);
    const genericInputs: IntegrationInputs = {
      version: 1,
      factoryId: "factory-legacy",
      stationId: "station_integration_generic",
      sources: [{ stationId: generic.stationId, commit: generic.commit, digest: generic.digest }],
    };
    const genericOpened = await artifacts.openGenerationWorktree({
      factoryId: "factory-legacy",
      generationId: "station_integration_generic",
      base: generic.commit,
    });
    await mkdir(path.join(genericOpened.cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(genericOpened.cwd, ".openfactory", "module-captures.json"),
      JSON.stringify({
        [generic.stationId]: { commit: generic.commit, digest: generic.digest },
      }),
    );
    const genericLegacy = await artifacts.capture({
      cwd: genericOpened.cwd,
      revision: "station_integration_generic-1",
      factoryId: "factory-legacy",
    });
    await expect(
      matchesCapturedIntegrationInputs({ repoRoot, capture: genericLegacy, inputs: genericInputs }),
    ).resolves.toBe(true);
    expect(refs.length).toBeGreaterThanOrEqual(4);
    await artifacts.disposeFactory("factory-legacy");
  });
});

test.each([false, true])(
  "records the original Integration comparison independently of later output (reuse=%s)",
  async (reusable) => {
    const f = await fixture();
    const inputs = {
      version: 1 as const,
      factoryId: "factory_1",
      stationId: "station_integration",
      sources: [
        { stationId: "station_implementation", commit: "a".repeat(40), digest: "b".repeat(40) },
      ],
    };
    const record = {
      version: 1 as const,
      inputs,
      baseline: { commit: "c".repeat(40), digest: "d".repeat(40) },
      reusable,
    };
    expect(await readIntegrationWorkspace(f.repoRoot)).toBeNull();
    await writeIntegrationWorkspace(f.repoRoot, record);
    await writeFile(path.join(f.repoRoot, "server.mjs"), "Later Integration output");
    expect(await readIntegrationWorkspace(f.repoRoot)).toEqual(record);
    await writeFile(
      path.join(f.repoRoot, ".openfactory/integration-workspace.v1.json"),
      '{"version":',
    );
    expect(await readIntegrationWorkspace(f.repoRoot)).toBeNull();
  },
);
