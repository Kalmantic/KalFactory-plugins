import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createFactoryTemplateStore } from "./store.server";
import { BUILTIN_FACTORY_TEMPLATES } from "./catalog.shared";
import { templateInboxRoot } from "./inbox.server";
import { validateFactoryTemplate } from "./validate.shared";

async function storeWithInbox() {
  const home = await mkdtemp(path.join(os.tmpdir(), "factory-inbox-"));
  const root = path.join(home, "templates");
  const inbox = templateInboxRoot(root);
  await mkdir(inbox, { recursive: true });
  return { store: createFactoryTemplateStore(root), inbox };
}

describe("the template inbox", () => {
  test("imports a team an agent wrote, filling in the bookkeeping", async () => {
    const { store, inbox } = await storeWithInbox();
    const base = BUILTIN_FACTORY_TEMPLATES[0]!;
    const { id: _id, revision: _revision, origin: _origin, layout: _layout, ...team } = base;
    await writeFile(
      path.join(inbox, "my-team.json"),
      JSON.stringify({ ...team, name: "My review team" }),
    );

    const listed = await store.list();

    expect(listed.some((template) => template.name === "My review team")).toBe(true);
    expect(await readdir(path.join(inbox, "imported"))).toHaveLength(1);
    expect((await readdir(inbox)).filter((file) => file.endsWith(".json"))).toEqual([]);
  });

  test("keeps what an uploaded team was based on, so it is checked against its own pack", async () => {
    const { store, inbox } = await storeWithInbox();
    const base = BUILTIN_FACTORY_TEMPLATES.find(
      (template) => template.id === "pull-request-template.v1",
    )!;
    const { id: _id, revision: _revision, layout: _layout, ...team } = base;
    await writeFile(
      path.join(inbox, "pr-team.json"),
      JSON.stringify({
        ...team,
        name: "My PR team",
        origin: { kind: "user", basedOn: "pull-request-template.v1" },
      }),
    );

    const imported = (await store.list()).find((template) => template.name === "My PR team");

    expect(imported?.origin).toEqual({ kind: "user", basedOn: "pull-request-template.v1" });
    expect(validateFactoryTemplate(imported!).valid).toBe(true);
  });

  test("a file that does not fit becomes a problem that says why", async () => {
    const { store, inbox } = await storeWithInbox();
    await writeFile(
      path.join(inbox, "broken.json"),
      JSON.stringify({ name: "Broken", stations: "nope" }),
    );

    const problems = await store.problems();

    const problem = problems.find((entry) => entry.displayName?.includes("broken.json"));
    expect(problem?.health).toBe("incompatible");
    expect(problem?.message).toContain("stations");
  });
});
