import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  stationArtifactPostcondition,
  persistStationContract,
  idleStationContract,
  readStationContract,
  seedStationContracts,
} from "./persist-station-contract.server";
import { ExperienceReceiptV1Schema, stationContractOutputSchema } from "./station-contracts.shared";
import { ensureBriefHasExactConstraints } from "../intake/brief-provenance.shared";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("persist station contract", () => {
  test("gates Discovery on the byte-exact reviewed constraint span in a safe requirements file", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-artifact-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    const exact = "Preserve Cadence. Redesign is out of scope. Persist after reload.";
    const goal = ensureBriefHasExactConstraints(
      "# Factory brief\n\n## Constraints and source material\n\nKeep the product.",
      exact,
    );

    expect(stationArtifactPostcondition("discovery", cwd, goal)).toContain("docs/requirements.md");
    await writeFile(
      path.join(cwd, "docs", "requirements.md"),
      "# Requirements\n\nKeep the brand and persist after refresh.\n",
    );
    expect(stationArtifactPostcondition("discovery", cwd, goal)).toContain(exact);
    await writeFile(path.join(cwd, "docs", "requirements.md"), `# Requirements\n\n${exact}\n`);
    expect(stationArtifactPostcondition("discovery", cwd, goal)).toBeNull();
    expect(
      stationArtifactPostcondition(
        "discovery",
        cwd,
        "# Factory brief\n\n## Constraints and source material\n\nOrdinary constraints.",
      ),
    ).toBeNull();
  });

  test("rejects direct and parent symlinks for exact-constraint requirements", async () => {
    const exact = "Preserve Cadence.";
    const goal = ensureBriefHasExactConstraints(
      "# Factory brief\n\n## Constraints and source material\n\nKeep the product.",
      exact,
    );
    for (const kind of ["file", "parent"] as const) {
      const cwd = await mkdtemp(path.join(tmpdir(), `factory-discovery-${kind}-symlink-`));
      const outside = await mkdtemp(path.join(tmpdir(), `factory-discovery-${kind}-target-`));
      directories.push(cwd, outside);
      await writeFile(path.join(outside, "requirements.md"), `# Requirements\n\n${exact}\n`);
      if (kind === "file") {
        await mkdir(path.join(cwd, "docs"), { recursive: true });
        await symlink(
          path.join(outside, "requirements.md"),
          path.join(cwd, "docs", "requirements.md"),
        );
      } else {
        await symlink(outside, path.join(cwd, "docs"));
      }

      expect(stationArtifactPostcondition("discovery", cwd, goal), kind).toContain(
        "docs/requirements.md",
      );
    }
  });

  test("fails closed when the reviewed exact-constraints block is malformed", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-malformed-goal-"));
    directories.push(cwd);
    const malformed =
      "# Factory brief\n\n## Constraints and source material\n\n<!-- factory:exact-constraints:start -->\n### Exact constraints (changed)\n\nPreserve Cadence.\n<!-- factory:exact-constraints:end -->";

    expect(stationArtifactPostcondition("discovery", cwd, malformed)).toBe(
      "Discovery cannot verify exact constraints because the reviewed Factory brief contains an invalid managed exact-constraints block.",
    );
  });
  test("keeps the Design receipt strict and requires substantive content outside Checklist", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-persist-experience-"));
    directories.push(cwd);
    const receipt = { primaryJourney: "Save a clip", exercised: true };

    expect(ExperienceReceiptV1Schema.parse(receipt)).toEqual(receipt);
    expect(() => ExperienceReceiptV1Schema.parse({ ...receipt, notes: "extra" })).toThrow();
    expect(stationContractOutputSchema("design")).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["primaryJourney", "exercised"],
      properties: {
        primaryJourney: { type: "string" },
        exercised: { type: "boolean" },
      },
    });
    expect(
      await persistStationContract({ role: "design", cwd, rawText: JSON.stringify(receipt) }),
    ).toBe(".openfactory/experience-receipt.v1.json");
    expect(idleStationContract("design", cwd)).toEqual({ kind: "missing" });

    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await writeFile(path.join(cwd, "docs", "design.md"), "");
    expect(idleStationContract("design", cwd)).toEqual({ kind: "missing" });
    await writeFile(
      path.join(cwd, "docs", "design.md"),
      "# Design\n\n## Checklist\n\n- [x] Primary journey, states, and visual direction\n",
    );
    expect(idleStationContract("design", cwd)).toEqual({ kind: "missing" });
    await writeFile(
      path.join(cwd, "docs", "design.md"),
      "# Design\n\nThe existing save flow remains the primary journey.\n\n## Checklist\n\n- [x] Primary journey, states, and visual direction\n",
    );
    expect(idleStationContract("design", cwd)).toMatchObject({ kind: "ready" });
  });

  test("does not persist a malformed Design experience receipt", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-persist-bad-experience-"));
    directories.push(cwd);

    await expect(
      persistStationContract({
        role: "design",
        cwd,
        rawText: JSON.stringify({ primaryJourney: "Save a clip", exercised: "yes" }),
      }),
    ).resolves.toBeNull();
    expect(readStationContract("design", cwd)).toBeNull();
  });

  test("rejects symlinked Design files even when their targets are valid", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-design-file-symlink-"));
    const outside = await mkdtemp(path.join(tmpdir(), "factory-design-file-target-"));
    directories.push(cwd, outside);
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(path.join(outside, "design.md"), "# Design\n\nA real journey.\n");
    await writeFile(
      path.join(outside, "receipt.json"),
      '{"primaryJourney":"Save","exercised":true}\n',
    );
    await symlink(path.join(outside, "design.md"), path.join(cwd, "docs", "design.md"));
    await symlink(
      path.join(outside, "receipt.json"),
      path.join(cwd, ".openfactory", "experience-receipt.v1.json"),
    );

    expect(idleStationContract("design", cwd)).toEqual({ kind: "missing" });
  });

  test("rejects Design artifacts below symlinked protected-root parents", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-design-parent-symlink-"));
    const outside = await mkdtemp(path.join(tmpdir(), "factory-design-parent-target-"));
    directories.push(cwd, outside);
    await mkdir(path.join(outside, "docs"), { recursive: true });
    await mkdir(path.join(outside, ".openfactory"), { recursive: true });
    await writeFile(path.join(outside, "docs", "design.md"), "# Design\n\nA real journey.\n");
    await writeFile(
      path.join(outside, ".openfactory", "experience-receipt.v1.json"),
      '{"primaryJourney":"Save","exercised":true}\n',
    );
    await symlink(path.join(outside, "docs"), path.join(cwd, "docs"));
    await symlink(path.join(outside, ".openfactory"), path.join(cwd, ".openfactory"));

    expect(idleStationContract("design", cwd)).toEqual({ kind: "missing" });
  });

  test("requires the Design receipt to be at least as fresh as the current intent", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-design-freshness-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    const intent = path.join(cwd, ".openfactory", "intent-contract.v1.json");
    const receipt = path.join(cwd, ".openfactory", "experience-receipt.v1.json");
    await writeFile(
      intent,
      '{"revision":1,"originalGoal":"Current goal","outcomes":[{"id":"save","statement":"Save","observableEvidence":"Saved"}]}\n',
    );
    await writeFile(receipt, '{"primaryJourney":"Save","exercised":true}\n');
    await writeFile(path.join(cwd, "docs", "design.md"), "# Design\n\nKeep the save journey.\n");
    await utimes(receipt, new Date("2026-09-02T02:39:46Z"), new Date("2026-09-02T02:39:46Z"));
    await utimes(intent, new Date("2026-09-02T02:41:35Z"), new Date("2026-09-02T02:41:35Z"));

    expect(idleStationContract("design", cwd)).toEqual({ kind: "missing" });
    await rm(intent);
    expect(idleStationContract("design", cwd)).toMatchObject({ kind: "ready" });
    await writeFile(
      intent,
      '{"revision":1,"originalGoal":"Current goal","outcomes":[{"id":"save","statement":"Save","observableEvidence":"Saved"}]}\n',
    );
    await utimes(intent, new Date("2026-09-02T02:41:35Z"), new Date("2026-09-02T02:41:35Z"));
    await utimes(receipt, new Date("2026-09-02T02:50:00Z"), new Date("2026-09-02T02:50:00Z"));
    expect(idleStationContract("design", cwd)).toMatchObject({ kind: "ready" });
  });

  test("writes Shape JSON to the architecture contract path when the agent did not", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-persist-"));
    directories.push(cwd);
    const relative = await persistStationContract({
      role: "architecture",
      cwd,
      rawText: JSON.stringify({
        revision: 1,
        intentDigest: "sha256:goal",
        modules: [{ id: "app", responsibility: "http" }],
        sharedContracts: [],
        integrationOrder: ["app"],
        integrationChecks: ["GET /health"],
      }),
    });
    expect(relative).toBe(".openfactory/architecture-contract.v1.json");
    expect(
      await readFile(path.join(cwd, ".openfactory", "architecture-contract.v1.json"), "utf8"),
    ).toContain('"intentDigest": "sha256:goal"');
  });

  test("does not overwrite an agent-written contract or persist review JSON", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-persist-keep-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      '{"revision":1,"originalGoal":"keep","outcomes":[{"id":"keep","statement":"Keep it","observableEvidence":"It remains"}]}\n',
    );
    expect(
      await persistStationContract({
        role: "discovery",
        cwd,
        rawText: JSON.stringify({
          revision: 2,
          originalGoal: "other",
          outcomes: [{ id: "other", statement: "Change it", observableEvidence: "It changes" }],
        }),
      }),
    ).toBe(".openfactory/intent-contract.v1.json");
    expect(await readFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), "utf8")).toBe(
      '{"revision":1,"originalGoal":"keep","outcomes":[{"id":"keep","statement":"Keep it","observableEvidence":"It remains"}]}\n',
    );
    expect(
      await persistStationContract({
        role: "architecture",
        cwd,
        rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      }),
    ).toBeNull();
    await expect(
      readFile(path.join(cwd, ".openfactory", "architecture-contract.v1.json")),
    ).rejects.toThrow();
    expect(readStationContract("discovery", cwd)).toContain('"revision":1');
    expect(readStationContract("architecture", cwd)).toBeNull();
  });

  test("rejects and replaces a QA-shaped discovery file without canonical outcomes", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-persist-intent-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    const file = path.join(cwd, ".openfactory", "intent-contract.v1.json");
    await writeFile(file, '{"revision":1,"test_cases":[{"id":"save"}]}\n');

    expect(readStationContract("discovery", cwd)).toBeNull();
    expect(idleStationContract("discovery", cwd)).toEqual({ kind: "missing" });
    expect(
      await persistStationContract({
        role: "discovery",
        cwd,
        rawText: JSON.stringify({
          revision: 2,
          originalGoal: "Save the item",
          outcomes: [
            {
              id: "save",
              statement: "Save the item",
              observableEvidence: "The saved item remains visible",
            },
          ],
        }),
      }),
    ).toBe(".openfactory/intent-contract.v1.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      revision: 2,
      outcomes: [{ id: "save" }],
    });
  });

  test("reads and persists checker bounce JSON for review seats", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-persist-review-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    const bounce = JSON.stringify({
      verdict: "bounce",
      blocking: [{ host: "Codex", reason: "missing transcript path" }],
    });
    await writeFile(path.join(cwd, ".openfactory", "approach-review.v1.json"), `${bounce}\n`);
    expect(readStationContract("approachReview", cwd)).toContain('"verdict":"bounce"');
    expect(
      await persistStationContract({
        role: "architectureReview",
        cwd,
        rawText: bounce,
      }),
    ).toBe(".openfactory/architecture-review.v1.json");
    expect(
      await readFile(path.join(cwd, ".openfactory", "architecture-review.v1.json"), "utf8"),
    ).toContain('"verdict": "bounce"');
    expect(
      await persistStationContract({
        role: "approachReview",
        cwd,
        rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      }),
    ).toBe(".openfactory/approach-review.v1.json");
    expect(await readFile(path.join(cwd, ".openfactory", "approach-review.v1.json"), "utf8")).toBe(
      `${bounce}\n`,
    );
  });

  test("seeds missing contracts into a writer worktree", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-seed-from-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "factory-seed-to-"));
    directories.push(repo, worktree);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      '{"revision":1}\n',
    );
    await seedStationContracts(repo, worktree);
    expect(
      await readFile(path.join(worktree, ".openfactory", "architecture-contract.v1.json"), "utf8"),
    ).toBe('{"revision":1}\n');
  });

  test("does not seed a legacy PR QA report as the discovery intent contract", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-seed-legacy-intent-from-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "factory-seed-legacy-intent-to-"));
    directories.push(repo, worktree);
    const source = path.join(repo, ".openfactory", "intent-contract.v1.json");
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(
      source,
      JSON.stringify({
        station: "factory-builder",
        goal: "https://github.com/acme/example/pull/1",
        status: "complete",
        intent: "Restore addition in the counter fixture.",
        test_cases: [{ id: "api-sum", result: "pass" }],
      }),
    );

    await seedStationContracts(repo, worktree);

    await expect(
      readFile(path.join(worktree, ".openfactory", "intent-contract.v1.json"), "utf8"),
    ).rejects.toThrow();
    expect(await readFile(source, "utf8")).toContain('"factory-builder"');
  });

  test("seeds a canonical discovery contract byte-for-byte", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-seed-intent-from-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "factory-seed-intent-to-"));
    directories.push(repo, worktree);
    const source = path.join(repo, ".openfactory", "intent-contract.v1.json");
    const contract = `${JSON.stringify(
      {
        revision: 1,
        originalGoal: "Restore counter addition.",
        outcomes: [
          {
            id: "sum",
            statement: "Calculate a sum.",
            observableEvidence: "3 + 4 renders Sum: 7.",
          },
        ],
      },
      null,
      2,
    )}\n`;
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, contract);

    await seedStationContracts(repo, worktree);

    await expect(
      readFile(path.join(worktree, ".openfactory", "intent-contract.v1.json"), "utf8"),
    ).resolves.toBe(contract);
  });

  test("idle Shape JSON is stale when a bounce review is newer", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-idle-stale-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    const approach = path.join(cwd, ".openfactory", "approach.v1.json");
    const review = path.join(cwd, ".openfactory", "approach-review.v1.json");
    await writeFile(approach, `${JSON.stringify({ revision_number: 1 })}\n`);
    await writeFile(
      review,
      `${JSON.stringify({ verdict: "bounce", blocking: [{ why: "keep-pin not falsifiable" }] })}\n`,
    );
    await utimes(approach, new Date("2026-09-02T02:39:46Z"), new Date("2026-09-02T02:39:46Z"));
    await utimes(review, new Date("2026-09-02T02:41:35Z"), new Date("2026-09-02T02:41:35Z"));
    expect(idleStationContract("approach", cwd)).toEqual({ kind: "stale" });
    expect(idleStationContract("approachReview", cwd).kind).toBe("ready");
    await writeFile(approach, `${JSON.stringify({ revision_number: 2 })}\n`);
    await utimes(approach, new Date("2026-09-02T02:50:00Z"), new Date("2026-09-02T02:50:00Z"));
    expect(idleStationContract("approach", cwd).kind).toBe("ready");
    expect(idleStationContract("approachReview", cwd)).toEqual({ kind: "stale" });
    expect(
      await persistStationContract({
        role: "approachReview",
        cwd,
        rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      }),
    ).toBe(".openfactory/approach-review.v1.json");
    expect(await readFile(review, "utf8")).toContain('"verdict": "accept"');
  });

  test("seeds owned wiki pages into a writer worktree", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-seed-wiki-from-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "factory-seed-wiki-to-"));
    directories.push(repo, worktree);
    await mkdir(path.join(repo, "openwiki"), { recursive: true });
    await writeFile(
      path.join(repo, "openwiki", "requirements.md"),
      "# Requirements\nSave a clip.\n",
    );
    await writeFile(path.join(repo, "openwiki", "test-cases.md"), "# Test cases\n## save-clip\n");
    await seedStationContracts(repo, worktree);
    expect(await readFile(path.join(worktree, "openwiki", "requirements.md"), "utf8")).toContain(
      "Save a clip",
    );
    expect(await readFile(path.join(worktree, "openwiki", "test-cases.md"), "utf8")).toContain(
      "## save-clip",
    );
  });
});
