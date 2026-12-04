import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { revertUnauthorizedRepoWrites } from "../execution/revert-read-writes.server";
import { persistStationRoleChecklist } from "./station-checklist.server";
import {
  hasSubstantiveContentOutsideChecklist,
  stationChecklistPages,
} from "./station-checklist.shared";

const execFileAsync = promisify(execFile);

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("stationChecklistPages", () => {
  test("distinguishes managed checklist scaffolding from substantive page content", () => {
    expect(
      hasSubstantiveContentOutsideChecklist(
        "# Design\n\n## Checklist\n\n- [ ] Primary journey, states, and visual direction\n",
      ),
    ).toBe(false);
    expect(
      hasSubstantiveContentOutsideChecklist(
        "# Design\n\n<!-- seeded -->\n\n```\n```\n\n## Checklist\n\n- [x] Primary journey\n",
      ),
    ).toBe(false);
    expect(
      hasSubstantiveContentOutsideChecklist(
        "# Design\n\n## Progress\n\n- [ ] Primary journey, states, and visual direction\n- [x] Acceptance a host can see without reading source\n",
      ),
    ).toBe(false);
    expect(
      hasSubstantiveContentOutsideChecklist(
        "# Design\n\n- [ ] Primary journey, states, and visual direction\n- [x] Acceptance a host can see without reading source\n",
      ),
    ).toBe(false);
    expect(
      hasSubstantiveContentOutsideChecklist(
        "# Design\n\nThe current save journey remains primary.\n\n## Checklist\n\n- [x] Primary journey, states, and visual direction\n",
      ),
    ).toBe(true);
  });

  test("maps Discovery to the two visible docs pages", () => {
    expect(stationChecklistPages({ role: "discovery" }).map((page) => page.relative)).toEqual([
      "docs/requirements.md",
      "docs/test-cases.md",
    ]);
  });

  test("lets Plan own the slice list and Check own its evidence predicates", () => {
    const plan = stationChecklistPages({
      role: "approach",
      outcomes: [{ id: "save-clip", statement: "Fans save a clip." }],
    });
    expect(plan[0]?.items).toContain("Slice save-clip: Fans save a clip.");
    expect(
      stationChecklistPages({ role: "checking", outcomes: [{ id: "save-clip" }] })[0]?.items,
    ).toEqual(["Pass or fail save-clip against the named tests and visible evidence"]);
    expect(stationChecklistPages({ role: "research" })).toEqual([]);
  });
});

describe("persistStationRoleChecklist", () => {
  test("Discovery seeds visible checklists and does not write hidden markdown", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-discovery-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), '{"keep":true}\n');

    await persistStationRoleChecklist({ cwd, role: "discovery", stationId: "station_discovery" });

    const requirements = await readFile(path.join(cwd, "docs", "requirements.md"), "utf8");
    const tests = await readFile(path.join(cwd, "docs", "test-cases.md"), "utf8");
    expect(requirements).toContain("# Requirements");
    expect(requirements).toContain("## Checklist");
    expect(requirements).toContain("- [ ] Name audience, jobs, constraints, and outcomes");
    expect(tests).toContain("# Test cases");
    expect(tests).toContain("Each Then names a workspace-relative tests/ file");
    expect(await readFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), "utf8")).toBe(
      '{"keep":true}\n',
    );
    await expect(readFile(path.join(cwd, ".openfactory", "checklist.md"))).rejects.toThrow();
  });

  test("keeps existing ticks and restores Checklist after an overwrite", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-keep-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await writeFile(
      path.join(cwd, "docs", "requirements.md"),
      [
        "# Requirements",
        "",
        "## Audience",
        "Fans.",
        "",
        "## Checklist",
        "",
        "- [x] Name audience, jobs, constraints, and outcomes for the Factory goal",
        "",
      ].join("\n"),
    );

    await persistStationRoleChecklist({ cwd, role: "discovery" });
    const first = await readFile(path.join(cwd, "docs", "requirements.md"), "utf8");
    expect(first).toContain("## Audience");
    expect(first).toContain(
      "- [x] Name audience, jobs, constraints, and outcomes for the Factory goal",
    );
    expect(first).toContain("- [ ] Keep attached start-file jobs if they already exist");

    await writeFile(
      path.join(cwd, "docs", "requirements.md"),
      "# Requirements\n\n## Jobs\nSave a clip.\n",
    );
    await persistStationRoleChecklist({ cwd, role: "discovery" });
    const restored = await readFile(path.join(cwd, "docs", "requirements.md"), "utf8");
    expect(restored).toContain("## Jobs");
    expect(restored).toContain("Save a clip.");
    expect(restored).toContain("## Checklist");
    expect(restored).toContain("- [ ] Name audience, jobs, constraints, and outcomes");
  });

  test.each([
    "Audience: space-fan visitors confirm an invitation. No external research is claimed.\n",
    "Audience: space-fan visitors confirm an invitation. No external research is claimed.\n\n## Visual direction\nA deliberate starfield and accessible primary action.\n",
    "### Context\nSpace-fan visitors confirm an invitation.\n",
  ])("preserves authored content outside the leading checkbox list: %s", async (prose) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-prose-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"));
    await writeFile(
      path.join(cwd, "docs/design.md"),
      "# Design\n\n## Checklist\n\n- [x] Primary journey, states, and visual direction\n\n" + prose,
    );
    await persistStationRoleChecklist({
      cwd,
      role: "implementation",
      packId: "app-maker-checker.v1",
    });
    const first = await readFile(path.join(cwd, "docs/design.md"), "utf8");
    expect(first).toContain(prose);
    expect(first).toContain("- [x] Primary journey, states, and visual direction");
    expect(first).toContain("- [ ] Acceptance a host can see without reading source");
    expect(hasSubstantiveContentOutsideChecklist(first)).toBe(true);
    await persistStationRoleChecklist({
      cwd,
      role: "implementation",
      packId: "app-maker-checker.v1",
    });
    expect(await readFile(path.join(cwd, "docs/design.md"), "utf8")).toBe(first);
  });

  test("Plan seeds one slice per outcome; Implementation does not replace those rows", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-plan-"));
    directories.push(cwd);
    await persistStationRoleChecklist({
      cwd,
      role: "approach",
      outcomes: [{ id: "save-clip", statement: "Fans save a clip." }],
    });
    await persistStationRoleChecklist({
      cwd,
      role: "implementation",
      outcomes: [{ id: "save-clip", statement: "Fans save a clip." }],
    });
    const plan = await readFile(path.join(cwd, "docs", "plan.md"), "utf8");
    expect(plan).toContain("Slice save-clip: Fans save a clip.");
    expect(plan).toContain("Build slice save-clip (app + tests/)");
  });

  test("Check reviews plan checklist as input instead of copying Maker build predicates", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-check-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    const plan = "# Project plan\n\n## Checklist\n\n- [ ] Build slice working_app (app + tests/)\n";
    await writeFile(path.join(cwd, "docs", "plan.md"), plan);
    await persistStationRoleChecklist({ cwd, role: "checking" });
    const verification = await readFile(path.join(cwd, "docs", "verification.md"), "utf8");
    expect(verification).toBe(
      "# Verification summary\n\n## Checklist\n\n- [ ] Pass or fail the plan.md checklist against the named tests and visible evidence\n",
    );
    expect(verification).not.toContain("Build slice");
    expect(await readFile(path.join(cwd, "docs", "plan.md"), "utf8")).toBe(plan);
  });

  test.each(["checking", "approachReview", "architectureReview"])(
    "%s seeds independent pass-or-fail predicates per outcome without changing the plan",
    async (role) => {
      const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-review-"));
      directories.push(cwd);
      await mkdir(path.join(cwd, "docs"));
      const plan =
        "# Project plan\n\nMaker narrative.\n\n## Checklist\n\n- [x] Build slice working_app (app + tests/)\n- [ ] Build slice reload_state (app + tests/)\n";
      await writeFile(path.join(cwd, "docs", "plan.md"), plan);

      await persistStationRoleChecklist({
        cwd,
        role,
        outcomes: [{ id: "working_app" }, { id: "reload_state" }],
      });

      expect(await readFile(path.join(cwd, "docs", "verification.md"), "utf8")).toBe(
        "# Verification summary\n\n## Checklist\n\n- [ ] Pass or fail working_app against the named tests and visible evidence\n- [ ] Pass or fail reload_state against the named tests and visible evidence\n",
      );
      expect(await readFile(path.join(cwd, "docs", "plan.md"), "utf8")).toBe(plan);
    },
  );

  test("Review preserves existing author narrative, unknown rows, and ticks without migrating them", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-author-review-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"));
    const plan = "# Project plan\n\n## Checklist\n\n- [ ] Build slice working_app (app + tests/)\n";
    await writeFile(path.join(cwd, "docs", "plan.md"), plan);
    await writeFile(
      path.join(cwd, "docs", "verification.md"),
      "# Author review\n\nThe independent evidence is retained.\n\n## Checklist\n\n- [x] Author-specific evidence recorded\n- [x] Build slice prior_author_goal (app + tests/)\n- [ ] Manual audit still pending\n\n## Evidence\nKeep this receipt link.\n",
    );

    await persistStationRoleChecklist({ cwd, role: "checking", outcomes: [{ id: "working_app" }] });
    const first = await readFile(path.join(cwd, "docs", "verification.md"), "utf8");
    expect(first).toBe(
      "# Author review\n\nThe independent evidence is retained.\n\n## Checklist\n\n- [x] Author-specific evidence recorded\n- [x] Build slice prior_author_goal (app + tests/)\n- [ ] Manual audit still pending\n- [ ] Pass or fail working_app against the named tests and visible evidence\n\n## Evidence\nKeep this receipt link.\n",
    );
    await persistStationRoleChecklist({ cwd, role: "checking", outcomes: [{ id: "working_app" }] });
    expect(await readFile(path.join(cwd, "docs", "verification.md"), "utf8")).toBe(first);
    expect(await readFile(path.join(cwd, "docs", "plan.md"), "utf8")).toBe(plan);
  });

  test("Documentation records delivered behavior while preserving existing review evidence", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-documentation-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"));
    const plan = "# Project plan\n\n## Checklist\n\n- [ ] Build slice working_app (app + tests/)\n";
    await writeFile(path.join(cwd, "docs", "plan.md"), plan);
    await writeFile(
      path.join(cwd, "docs", "verification.md"),
      "# Verification summary\n\nThe failed review remains recorded.\n\n## Checklist\n\n- [x] Review evidence recorded\n- [ ] Release remains blocked\n",
    );

    await persistStationRoleChecklist({
      cwd,
      role: "documentation",
      outcomes: [{ id: "working_app" }],
    });

    expect(await readFile(path.join(cwd, "docs", "verification.md"), "utf8")).toBe(
      "# Verification summary\n\nThe failed review remains recorded.\n\n## Checklist\n\n- [x] Review evidence recorded\n- [ ] Release remains blocked\n- [ ] Record delivered product, operation, and verified behavior\n",
    );
    expect(await readFile(path.join(cwd, "docs", "plan.md"), "utf8")).toBe(plan);
  });

  test("survives read-station revert and does not keep leaked app files", async () => {
    const repo = await initRepo();
    await persistStationRoleChecklist({ cwd: repo, role: "discovery" });
    await writeFile(path.join(repo, "server.py"), "print('leaked')\n");
    await revertUnauthorizedRepoWrites(repo);
    expect(await readFile(path.join(repo, "docs", "requirements.md"), "utf8")).toContain(
      "## Checklist",
    );
    expect(await readFile(path.join(repo, "docs", "test-cases.md"), "utf8")).toContain(
      "## Checklist",
    );
    expect(await readFile(path.join(repo, "server.py"), "utf8")).toBe("print('ok')\n");
  });
});

async function initRepo(): Promise<string> {
  const repo = await mkdtemp(path.join(tmpdir(), "factory-checklist-revert-"));
  directories.push(repo);
  await execFileAsync("git", ["init"], { cwd: repo });
  await execFileAsync("git", ["config", "user.email", "factory@test.local"], { cwd: repo });
  await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd: repo });
  await writeFile(path.join(repo, "server.py"), "print('ok')\n");
  await execFileAsync("git", ["add", "server.py"], { cwd: repo });
  await execFileAsync("git", ["commit", "-m", "base"], { cwd: repo });
  return repo;
}
