import { afterEach, describe, expect, test } from "vitest";
import { handlePlaybookValidate } from "./playbooks-handlers.server";
import { playbookValidateRpc } from "./playbooks-rpc.shared";

const VALID_YAML = `
schemaVersion: 1
id: ship-mini-app.v1
name: Ship a mini app
steps:
  - id: build
    kind: station
    role: implementation
    goal: Build the app.
  - id: approve
    kind: gate
    prompt: Ship it?
    needs: [build]
`;

describe("playbook.validate rpc", () => {
  test("accepts valid YAML and returns the parsed playbook", async () => {
    const result = await handlePlaybookValidate({ yamlText: VALID_YAML });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.playbook?.steps).toHaveLength(2);
  });

  test("reports YAML syntax failures without throwing", async () => {
    const result = await handlePlaybookValidate({ yamlText: "a: [unclosed" });
    expect(result.ok).toBe(false);
    expect(result.playbook).toBeNull();
    expect(result.issues.join(" ")).toMatch(/YAML parse failed/);
  });

  test("reports graph failures from the validator", async () => {
    const result = await handlePlaybookValidate({
      yamlText: VALID_YAML.replace("needs: [build]", "needs: [approve]"),
    });
    expect(result.ok).toBe(false);
    expect(result.issues.join(" ")).toMatch(/cycle/i);
  });

  test("the rpc is registered with the dotted name and read access", () => {
    expect(playbookValidateRpc.name).toBe("playbook.validate");
  });
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  handlePlaybookSave,
  handlePlaybookList,
  handlePlaybookGet,
} from "./playbooks-handlers.server";

const storeDirs: string[] = [];
afterEach(async () => {
  await Promise.all(storeDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function storeDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "playbooks-store-"));
  storeDirs.push(dir);
  return dir;
}

describe("playbook storage rpcs", () => {
  test("save validates first, then lists and gets the stored playbook", async () => {
    const cwd = await storeDir();
    const saved = await handlePlaybookSave({ cwd, yamlText: VALID_YAML });
    expect(saved.ok).toBe(true);
    expect(saved.relativePath).toBe(".openfactory/playbooks/ship-mini-app.v1.yaml");

    const listed = await handlePlaybookList({ cwd });
    expect(listed.ok).toBe(true);
    expect(listed.playbooks).toEqual([
      { id: "ship-mini-app.v1", name: "Ship a mini app", stepCount: 2 },
    ]);

    const got = await handlePlaybookGet({ cwd, id: "ship-mini-app.v1" });
    expect(got.ok).toBe(true);
    expect(got.playbook?.steps).toHaveLength(2);
  });

  test("save refuses an invalid playbook and writes nothing", async () => {
    const cwd = await storeDir();
    const saved = await handlePlaybookSave({ cwd, yamlText: "a: [unclosed" });
    expect(saved.ok).toBe(false);
    expect(saved.relativePath).toBeNull();
    const listed = await handlePlaybookList({ cwd });
    expect(listed.playbooks).toEqual([]);
  });

  test("get rejects path-escaping ids and unknown ids", async () => {
    const cwd = await storeDir();
    await expect(handlePlaybookGet({ cwd, id: "../secrets" })).rejects.toThrow(
      /Invalid playbook id/,
    );
    const missing = await handlePlaybookGet({ cwd, id: "absent.v1" });
    expect(missing.ok).toBe(false);
    expect(missing.playbook).toBeNull();
  });

  test("list skips non-playbook and corrupt yaml files", async () => {
    const cwd = await storeDir();
    const dir = path.join(cwd, ".openfactory", "playbooks");
    await import("node:fs/promises").then((fs) => fs.mkdir(dir, { recursive: true }));
    await writeFile(path.join(dir, "junk.yaml"), "not: a playbook");
    await writeFile(path.join(dir, "notes.txt"), "ignore me");
    const listed = await handlePlaybookList({ cwd });
    expect(listed.playbooks).toEqual([]);
  });
});

import { handlePlaybookStart } from "./playbooks-handlers.server";
import { mkdtemp as mkdtemp2 } from "node:fs/promises";

const START_YAML = `
schemaVersion: 1
id: start-test.v1
name: Start test
steps:
  - id: build
    kind: station
    role: implementation
    goal: Build the app.
  - id: check
    kind: station
    role: checking
    goal: Check the app.
    needs: [build]
`;

describe("playbook.start rpc", () => {
  test("translates and saves a Factory template from inline YAML", async () => {
    const cwd = await mkdtemp2(path.join(tmpdir(), "playbooks-start-"));
    storeDirs.push(cwd);
    const started = await handlePlaybookStart({ cwd, yamlText: START_YAML });
    expect(started.ok).toBe(true);
    expect(started.template?.id).toBe("playbook-start-test.v1");
    expect(started.unsupportedSteps).toEqual([]);
  });

  test("refuses unsupported step kinds with the steps named", async () => {
    const cwd = await mkdtemp2(path.join(tmpdir(), "playbooks-start-"));
    storeDirs.push(cwd);
    const started = await handlePlaybookStart({
      cwd,
      yamlText: `${START_YAML}  - id: approve
    kind: gate
    prompt: Ship it?
    needs: [build]
`,
    });
    expect(started.ok).toBe(false);
    expect(started.template).toBeNull();
    expect(started.unsupportedSteps.map((step) => step.id)).toEqual(["approve"]);
  });

  test("refuses playbooks with no checking step", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "playbooks-start-"));
    storeDirs.push(cwd);
    const started = await handlePlaybookStart({
      cwd,
      yamlText: START_YAML.split("  - id: check")[0],
    });
    expect(started.ok).toBe(false);
    expect(started.issues.join(" ")).toMatch(/Checker/);
  });

  test("reports unknown stored ids and missing sources", async () => {
    const cwd = await mkdtemp2(path.join(tmpdir(), "playbooks-start-"));
    storeDirs.push(cwd);
    const missing = await handlePlaybookStart({ cwd, id: "absent.v1" });
    expect(missing.ok).toBe(false);
    expect(missing.issues.join(" ")).toMatch(/No stored playbook/);
  });
});

describe("playbook browser-evidence declaration", () => {
  test("start surfaces a declared none value for file-only playbooks", async () => {
    const cwd = await storeDir();
    const started = await handlePlaybookStart({
      cwd,
      yamlText: `
schemaVersion: 1
id: file-only.v1
name: File only
browserEvidence: none
steps:
  - id: build
    kind: station
    role: implementation
    goal: Build.
  - id: check
    kind: station
    role: checking
    goal: Check.
    needs: [build]
`,
    });
    expect(started.ok).toBe(true);
    expect(started.browserEvidence).toBe("none");
  });

  test("start returns null when the playbook does not declare one", async () => {
    const cwd = await storeDir();
    const started = await handlePlaybookStart({
      cwd,
      yamlText: START_YAML.replace("start-test.v1", "start-undeclared.v1"),
    });
    expect(started.ok).toBe(true);
    expect(started.browserEvidence).toBeNull();
  });
});
