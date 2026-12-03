import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { softwarePrPreset } from "../assemblies/presets.shared";
import { createFactoryService } from "../factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { factoryRoot } from "./git-common-dir.server";
import { loadFactory, replayEvents } from "./local-fs.server";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";

// Pin the last released v1 reader, rather than assuming the current source is old.
const BASELINE = "295c1cf015152ba1656e48737753cdd5eaeb660a";
const BASELINE_FILES = [
  "src/recovery/local-fs.server.ts",
  "src/recovery/ledger-state.shared.ts",
  "src/recovery/checksum.shared.ts",
  "src/recovery/git-common-dir.server.ts",
  "src/contracts.shared.ts",
  "src/ids.shared.ts",
  "src/role-prompts/contracts.shared.ts",
  "src/knowledge/game-plan-publication.shared.ts",
];
const roots: string[] = [];
// The plugin installs no TypeScript runner; tsx comes from the paired host checkout.
const hostRoot = resolveOpenkalsHostCheckout(process.cwd());
if (!hostRoot) throw new Error("Could not locate the paired openKals checkout");
const tsxLoader = pathToFileURL(
  createRequire(path.join(hostRoot, "package.json")).resolve("tsx"),
).href;
const baselineAvailable = (() => {
  try {
    execFileSync("git", ["cat-file", "-e", `${BASELINE}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function baselineReader() {
  const root = await mkdtemp(path.join(process.cwd(), "node_modules", ".factory-v1-reader-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), '{"type":"module"}\n');
  for (const file of BASELINE_FILES) {
    const output = path.join(root, file);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, execFileSync("git", ["show", `${BASELINE}:${file}`]));
  }
  const runner = path.join(root, "read.mts");
  await writeFile(
    runner,
    'import {loadFactory} from "./src/recovery/local-fs.server.ts"; const loaded=await loadFactory(process.argv[2]!,process.argv[3]!,{repairTruncatedTail:false}); console.log(JSON.stringify({health:loaded.health}));\n',
  );
  return (common: string, factoryId: string): { health: string } => {
    const output = execFileSync(
      process.execPath,
      ["--import", tsxLoader, runner, common, factoryId],
      {
        cwd: process.cwd(),
        encoding: "utf8",
      },
    );
    return JSON.parse(output);
  };
}

test.skipIf(!baselineAvailable)(
  "the released v1 reader fails closed on v2 snapshots and v2 events before snapshot publication",
  async () => {
    const readOld = await baselineReader();
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-ledger-version-"));
    roots.push(cwd);
    execFileSync("git", ["init", "-q"], { cwd });
    const common = path.join(cwd, ".git");
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const pool = ["codex/gpt-5.4", "claude/opus"] as const;
    const assembly = softwarePrPreset({
      packDigest: pack.digest,
      defaultMakerProvider: pool[0],
      documentationProvider: pool[0],
      providerPool: [...pool],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const bindings = [
      { provider: pool[0], independenceClass: "openai-codex", healthy: true },
      { provider: pool[1], independenceClass: "anthropic-claude", healthy: true },
    ];
    const service = createFactoryService({ cwd, gitCommonDir: common, holderId: "compatibility" });
    try {
      const v2 = await service.start({
        cwd,
        goal: "Review issue 12",
        packId: "pull-request.v1",
        assembly,
        bindings,
        reviewSource: { kind: "user_provided_issue", identifier: "12" },
      });
      const v2Path = path.join(factoryRoot(common, v2.factoryId), "snapshot.json");
      const v2Bytes = await readFile(v2Path, "utf8");
      expect(JSON.parse(v2Bytes).schemaVersion).toBe(2);
      expect(readOld(common, v2.factoryId).health).toBe("unsupported_version");
      expect(await readFile(v2Path, "utf8")).toBe(v2Bytes);
      expect((await loadFactory(common, v2.factoryId)).health).toBe("valid");

      const v1 = await service.start({
        cwd,
        goal: "Legacy review",
        packId: "pull-request.v1",
        assembly,
        bindings,
      });
      const v1Path = path.join(factoryRoot(common, v1.factoryId), "snapshot.json");
      const v1Bytes = await readFile(v1Path, "utf8");
      expect(JSON.parse(v1Bytes).schemaVersion).toBe(1);
      expect(readOld(common, v1.factoryId).health).toBe("valid");
      const incorrectlyVersioned = `${JSON.stringify({ ...JSON.parse(v1Bytes), reviewBranch: { arbitrary: true } })}\n`;
      await writeFile(v1Path, incorrectlyVersioned);
      expect(readOld(common, v1.factoryId).health).toBe("corrupt");
      expect(await readFile(v1Path, "utf8")).toBe(incorrectlyVersioned);
      await writeFile(v1Path, v1Bytes);
      const branch = `factory/${v1.factoryId}`;
      await service.recordReviewPromotion(v1.factoryId, branch, "a".repeat(40));
      await writeFile(v1Path, v1Bytes);
      const journalPath = path.join(factoryRoot(common, v1.factoryId), "events.ndjson");
      const journal = await readFile(journalPath, "utf8");
      expect(JSON.parse(journal.trim().split("\n").at(-1)!).schemaVersion).toBe(2);
      expect(readOld(common, v1.factoryId).health).toBe("unsupported_version");
      expect(await readFile(v1Path, "utf8")).toBe(v1Bytes);
      expect(await readFile(journalPath, "utf8")).toBe(journal);
      const recovered = await loadFactory(common, v1.factoryId, { repairTruncatedTail: false });
      expect(recovered.health).toBe("valid");
      expect(replayEvents(recovered.snapshot, recovered.events)).toMatchObject({
        schemaVersion: 2,
        reviewPromotion: { branch, commit: "a".repeat(40) },
      });
    } finally {
      await service.shutdown();
    }
  },
  60_000,
);
