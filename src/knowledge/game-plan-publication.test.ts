import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  bindGamePlanToFactory,
  publishApprovedGamePlan,
  readFactoryGamePlan,
  readBoundedText,
} from "./game-plan-publication.server";
import { GamePlanPublicationSchema } from "./game-plan-publication.shared";
import { loadFactoryKnowledge } from "../projections/factory-knowledge.server";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import { FactoryPlanSchema } from "../contracts.shared";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import { RolePromptConfigurationSchema } from "../role-prompts/contracts.shared";
import { createFactoryService } from "../factory-service.server";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { proposeInitialPlan } from "../governor/adaptive-governor.server";

const roots: string[] = [];
const intakeId = `intake_${"a".repeat(24)}`;
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), "factory-game-plan-"));
  roots.push(root);
  return root;
}
function snapshot(factoryId = "factory_gameplan"): FactorySnapshot {
  return {
    factoryId,
    revision: 1,
    goal: "Approved goal",
    status: "running",
    plane: "watch",
    mode: "greenfield_product",
    deliveryLabel: null,
    error: null,
    pendingDecision: null,
    activeStationId: null,
    steerTarget: null,
    watch: { routing: { decidedTeam: [], why: "fixture", ran: [] }, tasks: [], spans: [] },
  };
}

describe("approved Game Plan publication", () => {
  test.each([true, false])(
    "new run source comes only from the trusted commissioning seam (approved=%s)",
    async (approved) => {
      const cwd = await project();
      await promisify(execFile)("git", ["init"], { cwd });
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
      const bindings = [
        { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
        { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
      ];
      const publication = await publishApprovedGamePlan({
        cwd,
        intakeId,
        briefText: "Full approved goal",
      });
      const formed = proposeInitialPlan({
        pack: pack.pack,
        assembly,
        bindings,
        goal: "Full approved goal",
      });
      const planOverride = {
        ...formed,
        gamePlanSource: { ...publication, documentPath: "docs/forged.md" },
      };
      const service = createFactoryService({
        cwd,
        gitCommonDir: path.join(cwd, ".git"),
        holderId: "game-plan-domain",
      });
      const started = await service.start({
        cwd,
        goal: "Full approved goal",
        packId: "software-application.v1",
        assembly,
        bindings,
        planOverride,
        ...(approved ? { gamePlanSource: publication } : {}),
      });
      const ledger = await service.ledger(started.factoryId);
      expect(ledger.plan?.gamePlanSource).toEqual(approved ? publication : undefined);
      expect(ledger.plan?.stations).toEqual(formed.stations);
      expect(ledger.goal).toBe("Full approved goal");
    },
  );
  test.each(["PR", "New Build"])(
    "%s records the full approved brief, idempotently binds its run, and preserves later Wiki edits",
    async (kind) => {
      const cwd = await project();
      const brief = `\n# Game Plan\n\n${kind} full outcome, evidence, assumptions, acceptance criteria.\n\n`;
      const publication = await publishApprovedGamePlan({ cwd, intakeId, briefText: brief });
      expect(publication.documentPath).toBe("docs/brief.md");
      expect(publication.approvedBriefDigest).toBe(
        createHash("sha256").update(brief).digest("hex"),
      );
      expect(await readFile(path.join(cwd, publication.documentPath), "utf8")).toBe(brief);
      await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication });
      await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication });
      expect(await readFactoryGamePlan(cwd, "factory_gameplan")).toEqual({
        path: "docs/brief.md",
        body: brief,
      });
      await writeFile(
        path.join(cwd, publication.documentPath),
        "# Wiki edit\n\nRecorded, not a new approval.\n",
      );
      expect(await publishApprovedGamePlan({ cwd, intakeId, briefText: brief })).toEqual(
        publication,
      );
      const knowledge = await loadFactoryKnowledge(cwd, snapshot());
      expect(knowledge.wiki.find((section) => section.id === "gamePlan")).toMatchObject({
        title: "Game Plan",
        status: "ready",
        blocks: [{ path: publication.documentPath, body: expect.stringContaining("Wiki edit") }],
      });
      expect(await readFactoryGamePlan(cwd, "factory_other")).toBeNull();
      await expect(
        publishApprovedGamePlan({ cwd, intakeId, briefText: "Different approved brief" }),
      ).rejects.toThrow("different approved brief");
    },
  );
  test("author documents and occupied fallback paths are never overwritten", async () => {
    const cwd = await project();
    await mkdir(path.join(cwd, "docs"));
    const fallback = `docs/factory-game-plan-${intakeId}.md`;
    await writeFile(path.join(cwd, "docs/brief.md"), "Author brief");
    await writeFile(path.join(cwd, fallback), "Another author document");
    const publication = await publishApprovedGamePlan({
      cwd,
      intakeId,
      briefText: "Full approved Factory brief",
    });
    expect(publication.documentPath).toBe(`docs/factory-game-plan-${intakeId}-2.md`);
    await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication });
    const knowledge = await loadFactoryKnowledge(cwd, snapshot());
    expect(knowledge.wiki.find((section) => section.id === "gamePlan")?.blocks[0]?.path).toBe(
      publication.documentPath,
    );
    expect(
      knowledge.wiki.find((section) => section.id === "docs")?.blocks.map((block) => block.path),
    ).toEqual(["docs/brief.md", fallback]);
    expect(await readFile(path.join(cwd, "docs/brief.md"), "utf8")).toBe("Author brief");
    expect(await readFile(path.join(cwd, fallback), "utf8")).toBe("Another author document");
  });
  test("a valid Wiki edit above the publication size limit retains its Game Plan identity without new approval", async () => {
    const cwd = await project();
    const brief = "# Game Plan\nFull approved source.\n";
    const publication = await publishApprovedGamePlan({ cwd, intakeId, briefText: brief });
    await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication });
    const edited = "# User-edited Game Plan\n" + "e".repeat(600 * 1024);
    await writeFile(path.join(cwd, publication.documentPath), edited);
    expect(await publishApprovedGamePlan({ cwd, intakeId, briefText: brief })).toEqual(publication);
    const knowledge = await loadFactoryKnowledge(cwd, snapshot());
    expect(knowledge.wiki.find((section) => section.id === "gamePlan")?.blocks).toEqual([
      { heading: "Game Plan", path: publication.documentPath, body: edited },
    ]);
    expect(knowledge.wiki.find((section) => section.id === "docs")).toBeUndefined();
    expect(knowledge.wiki.find((section) => section.id === "gamePlan")?.status).toBe("ready");
    expect(publication.approvedBriefDigest).toBe(createHash("sha256").update(brief).digest("hex"));
    expect(publication.approvedBriefDigest).not.toBe(
      createHash("sha256").update(edited).digest("hex"),
    );
  });
  test("legacy author brief stays Supporting without an approved run receipt", async () => {
    const cwd = await project();
    await mkdir(path.join(cwd, "docs"));
    await writeFile(path.join(cwd, "docs/brief.md"), "Author brief");
    const knowledge = await loadFactoryKnowledge(cwd, snapshot());
    expect(knowledge.wiki.find((section) => section.id === "gamePlan")?.status).toBe("missing");
    expect(knowledge.wiki.find((section) => section.id === "docs")?.blocks[0]?.body).toBe(
      "Author brief",
    );
  });
  test("an unreadable author brief is preserved while the approved brief gets its own path", async () => {
    const cwd = await project();
    await mkdir(path.join(cwd, "docs"));
    const bytes = Buffer.from([0xff, 0xfe]);
    await writeFile(path.join(cwd, "docs/brief.md"), bytes);
    const publication = await publishApprovedGamePlan({
      cwd,
      intakeId,
      briefText: "Approved full brief",
    });
    expect(publication.documentPath).toBe(`docs/factory-game-plan-${intakeId}.md`);
    expect(await readFile(path.join(cwd, "docs/brief.md"))).toEqual(bytes);
  });
  test("rejects symlink directories, document substitution, escaping and arbitrary receipt paths", async () => {
    const cwd = await project();
    const outside = await project();
    await symlink(outside, path.join(cwd, "docs"));
    await expect(publishApprovedGamePlan({ cwd, intakeId, briefText: "Approved" })).rejects.toThrow(
      "unsafe directory",
    );
    await rm(path.join(cwd, "docs"));
    const publication = await publishApprovedGamePlan({ cwd, intakeId, briefText: "Approved" });
    await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication });
    await rm(path.join(cwd, publication.documentPath));
    await writeFile(path.join(outside, "private.md"), "Must not appear");
    await symlink(path.join(outside, "private.md"), path.join(cwd, publication.documentPath));
    expect(await readFactoryGamePlan(cwd, "factory_gameplan")).toBeNull();
    for (const documentPath of [
      "../private.md",
      "docs/arbitrary.md",
      `docs/factory-game-plan-intake_${"c".repeat(24)}.md`,
    ]) {
      const forged = { ...publication, documentPath };
      await writeFile(
        path.join(cwd, `.openfactory/intake/${intakeId}/game-plan-publication.v1.json`),
        JSON.stringify(forged),
      );
      await writeFile(
        path.join(cwd, ".openfactory/game-plans/factory_gameplan.json"),
        JSON.stringify({ ...forged, factoryId: "factory_gameplan" }),
      );
      expect(await readFactoryGamePlan(cwd, "factory_gameplan")).toBeNull();
    }
  });
  test("rejects wrong run identity and an unrecorded publication binding", async () => {
    const cwd = await project();
    const publication = GamePlanPublicationSchema.parse({
      schemaVersion: 1,
      intakeId,
      approvedBriefDigest: "b".repeat(64),
      documentPath: "docs/brief.md",
    });
    await expect(
      bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication }),
    ).rejects.toThrow("unrecorded");
    const recorded = await publishApprovedGamePlan({ cwd, intakeId, briefText: "Approved" });
    await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication: recorded });
    await writeFile(
      path.join(cwd, ".openfactory/game-plans/factory_gameplan.json"),
      JSON.stringify({ ...recorded, factoryId: "factory_other" }),
    );
    expect(await readFactoryGamePlan(cwd, "factory_gameplan")).toBeNull();
  });
  test("keeps more than sixteen Supporting pages and full-path duplicates", async () => {
    const cwd = await project();
    await mkdir(path.join(cwd, "docs"));
    await mkdir(path.join(cwd, "openwiki"));
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        writeFile(path.join(cwd, "docs", `source-${index}.md`), `# Source ${index}`),
      ),
    );
    await writeFile(path.join(cwd, "openwiki/source-0.md"), "# Another source");
    const knowledge = await loadFactoryKnowledge(cwd, null);
    const pages = knowledge.wiki.find((section) => section.id === "docs")?.blocks;
    expect(pages).toHaveLength(21);
    expect(pages?.map((page) => page.path)).toContain("openwiki/source-0.md");
    expect(knowledge.documentNotice).toBeUndefined();
  });
  test("bounds page count and per-page bytes, with an explicit overflow notice", async () => {
    const cwd = await project();
    await mkdir(path.join(cwd, "docs"));
    await Promise.all(
      Array.from({ length: 130 }, (_, index) =>
        writeFile(
          path.join(cwd, "docs", `small-${index.toString().padStart(3, "0")}.md`),
          "Recorded page",
        ),
      ),
    );
    await writeFile(path.join(cwd, "docs/oversized.md"), "x".repeat(1024 * 1024 + 1));
    const knowledge = await loadFactoryKnowledge(cwd, null);
    // The oversized candidate counts toward the 128 bounded read attempts.
    expect(knowledge.wiki.find((section) => section.id === "docs")?.blocks).toHaveLength(127);
    expect(knowledge.documentNotice).toContain("128 pages");
  });
  test("Game Plan reads first within the total byte budget", async () => {
    const cwd = await project();
    const publication = await publishApprovedGamePlan({
      cwd,
      intakeId,
      briefText: "g".repeat(512 * 1024),
    });
    await bindGamePlanToFactory({ cwd, factoryId: "factory_gameplan", publication });
    await writeFile(path.join(cwd, "docs/a.md"), "a".repeat(1024 * 1024));
    await writeFile(path.join(cwd, "docs/b.md"), "b".repeat(1024 * 1024));
    const knowledge = await loadFactoryKnowledge(cwd, snapshot());
    expect(
      knowledge.wiki.find((section) => section.id === "gamePlan")?.blocks[0]?.body,
    ).toHaveLength(512 * 1024);
    expect(
      knowledge.wiki.find((section) => section.id === "docs")?.blocks.map((block) => block.path),
    ).toEqual(["docs/a.md"]);
    expect(knowledge.documentNotice).toContain("2 MB total");
  });
  test("special files do not block, and invalid UTF-8 and empty-page attempts cannot bypass the read budget", async () => {
    const cwd = await project();
    await mkdir(path.join(cwd, "docs"));
    if (process.platform !== "win32") {
      await promisify(execFile)("mkfifo", [path.join(cwd, "docs/fifo.md")], { timeout: 2000 });
      expect(await readBoundedText(cwd, "docs/fifo.md", 1024)).toBeNull();
    }
    await writeFile(path.join(cwd, "docs/invalid.md"), Buffer.from([0xff, 0xff]));
    await expect(readBoundedText(cwd, "docs/invalid.md", 2)).rejects.toThrow();
    await Promise.all(
      Array.from({ length: 130 }, (_, index) =>
        writeFile(path.join(cwd, "docs", `empty-${index.toString().padStart(3, "0")}.md`), ""),
      ),
    );
    await writeFile(path.join(cwd, "docs/zzz.md"), "Beyond attempts");
    const knowledge = await loadFactoryKnowledge(cwd, null);
    expect(knowledge.wiki.find((section) => section.id === "docs")).toBeUndefined();
    expect(knowledge.documentNotice).toContain("reading limit");
  }, 5000);
  test("new defaults fit configurable roles; legacy plans remain unchanged with optional commissioning metadata", () => {
    expect(() =>
      RolePromptConfigurationSchema.parse(defaultRolePromptConfiguration()),
    ).not.toThrow();
    const legacy = {
      revision: 0,
      resolvedAssurance: "independent",
      stations: [
        {
          stationId: "station_build",
          role: "implementation",
          skillId: "implementation.v1",
          instructions: "Frozen task",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
          authority: "write",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    };
    // Use the actual existing assignment shape rather than requiring new source metadata.
    const parsed = FactoryPlanSchema.safeParse(legacy);
    if (!parsed.success) throw new Error(parsed.error.message);
    expect(parsed.data).toEqual(legacy);
    const publication = {
      schemaVersion: 1,
      intakeId,
      approvedBriefDigest: "b".repeat(64),
      documentPath: "docs/brief.md",
    };
    expect(
      FactoryPlanSchema.parse({ ...legacy, gamePlanSource: publication }).gamePlanSource,
    ).toEqual(publication);
  });
});
