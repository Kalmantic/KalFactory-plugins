import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { factoryRoot, resolveGitCommonDir } from "../recovery/git-common-dir.server";
import {
  APPROVED_INTENT_FILE,
  CANONICAL_INTENT_RELATIVE,
  inspectApprovedIntent,
  intentContractDigest,
  loadApprovedIntent,
  materializeApprovedIntent,
  pinApprovedIntent,
  pinApprovedIntentRecord,
  reviewedContinuationIntent,
} from "./approved-intent.server";

const directories: string[] = [];
const INTENT = {
  revision: 1,
  originalGoal: "Help a person keep a short list.",
  outcomes: [
    {
      id: "save_item",
      statement: "A person can save an item.",
      observableEvidence: "The saved item remains visible after reload.",
    },
  ],
};

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("approved app intent", () => {
  test("pins linked review metadata without materializing the unapproved project draft", async () => {
    const cwd = await project();
    await pinApprovedIntent({
      cwd,
      factoryId: "factory_intentparent",
      intent: INTENT,
      digest: intentContractDigest(INTENT),
    });
    const canonical = path.join(cwd, CANONICAL_INTENT_RELATIVE);
    await writeFile(canonical, "current unapproved draft\n");
    await pinApprovedIntentRecord({
      cwd,
      factoryId: "factory_intentchild",
      intent: INTENT,
      digest: intentContractDigest(INTENT),
    });
    expect(await readFile(canonical, "utf8")).toBe("current unapproved draft\n");
    expect(await loadApprovedIntent({ cwd, factoryId: "factory_intentchild" })).toEqual({
      schemaVersion: 1,
      factoryId: "factory_intentchild",
      intent: INTENT,
      digest: intentContractDigest(INTENT),
    });
  });

  test.each([
    "wrong-factory",
    "wrong-digest",
    "tampered-intent",
    "malformed",
    "oversized",
    "symlink",
  ] as const)("does not overwrite %s child intent metadata", async (damage) => {
    const cwd = await project();
    const factoryId = "factory_intentconflict";
    const record = await pinApprovedIntentRecord({
      cwd,
      factoryId,
      intent: INTENT,
      digest: intentContractDigest(INTENT),
    });
    const file = path.join(
      factoryRoot(await resolveGitCommonDir(cwd), factoryId),
      APPROVED_INTENT_FILE,
    );
    if (damage === "wrong-factory")
      await writeFile(file, JSON.stringify({ ...record, factoryId: "factory_someoneelse" }));
    if (damage === "wrong-digest") {
      const different = { ...INTENT, originalGoal: "A different approved product" };
      await writeFile(
        file,
        JSON.stringify({ ...record, intent: different, digest: intentContractDigest(different) }),
      );
    }
    if (damage === "malformed") await writeFile(file, "{broken");
    if (damage === "oversized") await writeFile(file, " ".repeat(512 * 1024 + 1));
    if (damage === "tampered-intent")
      await writeFile(
        file,
        JSON.stringify({
          ...record,
          intent: { ...INTENT, originalGoal: "Tampered without a new digest" },
        }),
      );
    if (damage === "symlink") {
      const target = path.join(cwd, "retained-intent.json");
      await writeFile(target, JSON.stringify(record));
      await rm(file);
      await symlink(target, file);
    }
    const before = await readFile(file);
    await expect(
      pinApprovedIntentRecord({
        cwd,
        factoryId,
        intent: INTENT,
        digest: intentContractDigest(INTENT),
      }),
    ).rejects.toThrow();
    expect(await readFile(file)).toEqual(before);
  });

  test("pins the reviewed contract by Factory and rematerializes the exact canonical file", async () => {
    const cwd = await project();
    const digest = intentContractDigest(INTENT);
    const approved = await pinApprovedIntent({
      cwd,
      factoryId: "factory_intent01",
      intent: INTENT,
      digest,
    });

    await expect(loadApprovedIntent({ cwd, factoryId: "factory_intent01" })).resolves.toEqual(
      approved,
    );
    expect(JSON.parse(await readFile(path.join(cwd, CANONICAL_INTENT_RELATIVE), "utf8"))).toEqual(
      INTENT,
    );

    await writeFile(path.join(cwd, CANONICAL_INTENT_RELATIVE), "{}\n");
    await materializeApprovedIntent({ cwd, approved });
    expect(JSON.parse(await readFile(path.join(cwd, CANONICAL_INTENT_RELATIVE), "utf8"))).toEqual(
      INTENT,
    );
  });

  test("rejects an intent whose digest is not the reviewed digest", async () => {
    const cwd = await project();
    await expect(
      pinApprovedIntent({
        cwd,
        factoryId: "factory_intent02",
        intent: INTENT,
        digest: `sha256:${"0".repeat(64)}`,
      }),
    ).rejects.toThrow("digest");
    await expect(loadApprovedIntent({ cwd, factoryId: "factory_intent02" })).resolves.toBeNull();
  });

  test("does not replace the reviewed intent already pinned to a Factory", async () => {
    const cwd = await project();
    await pinApprovedIntent({
      cwd,
      factoryId: "factory_intent03",
      intent: INTENT,
      digest: intentContractDigest(INTENT),
    });
    const changed = {
      ...INTENT,
      outcomes: [{ ...INTENT.outcomes[0]!, statement: "A different job is approved." }],
    };

    await expect(
      pinApprovedIntent({
        cwd,
        factoryId: "factory_intent03",
        intent: changed,
        digest: intentContractDigest(changed),
      }),
    ).rejects.toThrow("different reviewed intent");
    await expect(loadApprovedIntent({ cwd, factoryId: "factory_intent03" })).resolves.toMatchObject(
      {
        intent: INTENT,
      },
    );
  });

  test("inspects missing, damaged, and mismatched intent records separately", async () => {
    const cwd = await project();
    await expect(
      inspectApprovedIntent({ cwd, factoryId: "factory_inspectmissing" }),
    ).resolves.toEqual({ kind: "missing" });

    await pinApprovedIntent({
      cwd,
      factoryId: "factory_inspectok",
      intent: INTENT,
      digest: intentContractDigest(INTENT),
    });
    await expect(
      inspectApprovedIntent({ cwd, factoryId: "factory_inspectok" }),
    ).resolves.toMatchObject({ kind: "ok", record: { factoryId: "factory_inspectok" } });

    const gitCommonDir = await resolveGitCommonDir(cwd);
    await mkdir(factoryRoot(gitCommonDir, "factory_inspectdamaged"), { recursive: true });
    await writeFile(
      path.join(factoryRoot(gitCommonDir, "factory_inspectdamaged"), APPROVED_INTENT_FILE),
      "{broken",
    );
    await expect(
      inspectApprovedIntent({ cwd, factoryId: "factory_inspectdamaged" }),
    ).resolves.toMatchObject({ kind: "damaged" });

    const mismatched = {
      schemaVersion: 1,
      factoryId: "factory_other",
      digest: intentContractDigest(INTENT),
      intent: INTENT,
    };
    await mkdir(factoryRoot(gitCommonDir, "factory_inspectmismatch"), { recursive: true });
    await writeFile(
      path.join(factoryRoot(gitCommonDir, "factory_inspectmismatch"), APPROVED_INTENT_FILE),
      `${JSON.stringify(mismatched)}\n`,
    );
    await expect(
      inspectApprovedIntent({ cwd, factoryId: "factory_inspectmismatch" }),
    ).resolves.toMatchObject({ kind: "mismatched" });
  });

  test("continuation intent is a new contract from the reviewed goal", () => {
    const intent = reviewedContinuationIntent("  Keep the saved Astro app running.  ");
    expect(intent.originalGoal).toBe("Keep the saved Astro app running.");
    expect(intent.outcomes).toHaveLength(1);
    expect(intent.outcomes[0]?.statement).toBe("Keep the saved Astro app running.");
    expect(intentContractDigest(intent)).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  test("continuation outcome statements stay inside the contract bound", () => {
    const brief = [
      "# AstroApp",
      "",
      "## Outcome",
      "A fun local panchang and rashi horoscope app.",
      "",
      "## Audience",
      "x".repeat(2500),
    ].join("\n");
    const intent = reviewedContinuationIntent(brief);
    expect(intent.originalGoal).toBe(brief);
    expect(intent.outcomes[0]?.statement).toBe("A fun local panchang and rashi horoscope app.");
    expect(intent.outcomes[0]?.statement.length).toBeLessThanOrEqual(2000);
    expect(intentContractDigest(intent)).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});

async function project(): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-approved-intent-"));
  directories.push(cwd);
  await initEmptyGitDirectory(cwd);
  return cwd;
}
