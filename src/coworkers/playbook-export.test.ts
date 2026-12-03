import { describe, expect, test } from "vitest";
import { CoworkerConfigurationSchema } from "./contracts.shared";
import { coworkerToPlaybook } from "./playbook-export.shared";
import { validatePlaybookV1 } from "../playbooks.shared";

const COWORKER = {
  id: "coworker_pm",
  name: "Dan Shipper",
  role: "pm",
  description: "Turn a brief into a clear project plan.",
  instructions: "Write a project plan grounded in the brief.",
  checklist: [
    { id: "chk_1", text: "Cover scope and risks.", required: true },
    { id: "chk_2", text: "List open questions.", required: false },
  ],
  deliverables: [
    {
      id: "del_1",
      title: "Project plan",
      filename: "plan.md",
      format: "markdown" as const,
      required: true,
    },
  ],
  references: [{ assetId: "asset_1", kind: "reference" }],
  saveFolder: "/Users/example/Projects",
  model: "claude/claude-haiku-4-5",
  group: "Product",
  tags: ["plan"],
  icon: "clipboard",
};

describe("coworker playbook export", () => {
  test("exports a coworker as a schema-valid two-step playbook", () => {
    const coworker = CoworkerConfigurationSchema.parse(COWORKER);
    const playbook = coworkerToPlaybook(coworker);
    expect(playbook.schemaVersion).toBe(1);
    expect(playbook.id).toBe("coworker-coworker-pm");
    expect(playbook.name).toBe("Dan Shipper");
    expect(playbook.steps).toHaveLength(2);
    const work = playbook.steps[0];
    expect(work).toMatchObject({ id: "work", kind: "station", role: "implementation" });
    if (work?.kind === "station") {
      expect(work.goal).toContain("Write a project plan grounded in the brief.");
      expect(work.goal).toContain("Required step 1: Cover scope and risks.");
      expect(work.goal).toContain("markdown: Project plan (plan.md)");
      expect(work.model).toBe("claude/claude-haiku-4-5");
    }
    const check = playbook.steps[1];
    expect(check).toMatchObject({ id: "check-work", kind: "station", role: "checking" });
    expect(playbook.steps[1]?.needs).toContain("work");
    // The exported playbook revalidates cleanly on its own.
    expect(validatePlaybookV1(playbook)).toMatchObject({ ok: true });
  });

  test("exports a coworker without model, checklist or deliverables", () => {
    const coworker = CoworkerConfigurationSchema.parse({
      ...COWORKER,
      id: "minimal",
      model: null,
      checklist: [],
      deliverables: [],
      references: [],
    });
    const playbook = coworkerToPlaybook(coworker);
    const work = playbook.steps[0];
    if (work?.kind === "station") {
      expect(work.model).toBeUndefined();
      expect(work.goal).not.toContain("## Checklist");
      expect(work.goal).not.toContain("## Deliverables");
    }
    expect(validatePlaybookV1(playbook)).toMatchObject({ ok: true });
  });
});

import { CoworkerStore } from "./store.server";
import { createCoworkerLibraryHandlers } from "./handlers.server";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

const storeDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    storeDirs
      .splice(0)
      .map((dir) =>
        import("node:fs/promises").then((fs) => fs.rm(dir, { recursive: true, force: true })),
      ),
  );
});

describe("coworker export rpc", () => {
  test("exports a saved coworker through the library handler", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "coworker-export-"));
    storeDirs.push(root);
    const store = new CoworkerStore(root);
    const saved = await store.save({
      expectedRevision: 0,
      // A draft without id creates a new coworker; the store assigns one.
      coworker: { ...COWORKER, id: undefined, model: null, references: [] },
    });
    const createdId = saved.coworkers.at(-1)!.id;
    const handlers = createCoworkerLibraryHandlers(store);
    const exported = await handlers.exportPlaybook({ id: createdId });
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.playbook.steps).toHaveLength(2);
    }
    const missing = await handlers.exportPlaybook({ id: "absent" });
    expect(missing.ok).toBe(false);
  });
});
