import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { factoryRoot, quarantineRoot } from "./git-common-dir.server";
import {
  quarantineDamagedFactory,
  quarantineFactory,
  restoreQuarantinedFactory,
} from "./local-fs.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("Factory quarantine", () => {
  test("atomically preserves the entire damaged Factory tree", async () => {
    const gitCommonDir = await mkdtemp(path.join(tmpdir(), "factory-quarantine-"));
    directories.push(gitCommonDir);
    const factoryId = "factory_deadbeef";
    const root = factoryRoot(gitCommonDir, factoryId);
    await mkdir(path.join(root, "receipts"), { recursive: true });
    await mkdir(path.join(root, "future-data"), { recursive: true });
    await writeFile(path.join(root, "events.ndjson"), "corrupt event bytes\n");
    await writeFile(path.join(root, "snapshot.json"), "corrupt snapshot bytes\n");
    await writeFile(path.join(root, "lease.json"), "corrupt lease bytes\n");
    await writeFile(path.join(root, "engine-checkpoint.json"), "checkpoint bytes\n");
    await writeFile(path.join(root, "receipts", "browser.json"), "receipt bytes\n");
    await writeFile(path.join(root, "future-data", "opaque.bin"), "future bytes\n");

    await quarantineDamagedFactory(gitCommonDir, factoryId);

    const preservedRoot = path.join(quarantineRoot(gitCommonDir), "factories");
    const preserved = await readdir(preservedRoot);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]).toMatch(/^quarantine_[0-9a-f-]+$/);
    const archivedRoot = path.join(preservedRoot, preserved[0]!, "run");

    await expect(readFile(path.join(root, "snapshot.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(path.join(archivedRoot, "events.ndjson"), "utf8")).resolves.toBe(
      "corrupt event bytes\n",
    );
    await expect(readFile(path.join(archivedRoot, "snapshot.json"), "utf8")).resolves.toBe(
      "corrupt snapshot bytes\n",
    );
    await expect(readFile(path.join(archivedRoot, "lease.json"), "utf8")).resolves.toBe(
      "corrupt lease bytes\n",
    );
    await expect(readFile(path.join(archivedRoot, "engine-checkpoint.json"), "utf8")).resolves.toBe(
      "checkpoint bytes\n",
    );
    await expect(
      readFile(path.join(archivedRoot, "receipts", "browser.json"), "utf8"),
    ).resolves.toBe("receipt bytes\n");
    await expect(
      readFile(path.join(archivedRoot, "future-data", "opaque.bin"), "utf8"),
    ).resolves.toBe("future bytes\n");
  });

  test("leaves the source tree intact when preservation cannot begin", async () => {
    const gitCommonDir = await mkdtemp(path.join(tmpdir(), "factory-quarantine-failure-"));
    directories.push(gitCommonDir);
    const factoryId = "factory_preservefailure";
    const root = factoryRoot(gitCommonDir, factoryId);
    await mkdir(path.join(root, "future-data"), { recursive: true });
    await writeFile(path.join(root, "snapshot.json"), "corrupt snapshot bytes\n");
    await writeFile(path.join(root, "future-data", "opaque.bin"), "future bytes\n");
    await writeFile(quarantineRoot(gitCommonDir), "blocks quarantine directory creation\n");

    await expect(quarantineDamagedFactory(gitCommonDir, factoryId)).rejects.toBeDefined();

    await expect(readFile(path.join(root, "snapshot.json"), "utf8")).resolves.toBe(
      "corrupt snapshot bytes\n",
    );
    await expect(readFile(path.join(root, "future-data", "opaque.bin"), "utf8")).resolves.toBe(
      "future bytes\n",
    );
  });

  test("saved-run cleanup returns a durable receipt and can restore every byte", async () => {
    const gitCommonDir = await mkdtemp(path.join(tmpdir(), "factory-saved-run-cleanup-"));
    directories.push(gitCommonDir);
    const factoryId = "factory_savedrun";
    const root = factoryRoot(gitCommonDir, factoryId);
    await mkdir(path.join(root, "receipts"), { recursive: true });
    await writeFile(path.join(root, "snapshot.json"), '{"status":"archived"}\n');
    await writeFile(path.join(root, "events.ndjson"), "saved event bytes\n");
    await writeFile(path.join(root, "receipts", "verification.json"), "verification bytes\n");

    const receipt = await quarantineFactory(gitCommonDir, factoryId, "saved_run_cleanup");
    const preservedRoot = path.join(
      quarantineRoot(gitCommonDir),
      "factories",
      receipt.quarantineId,
    );

    expect(receipt).toMatchObject({
      factoryId,
      reason: "saved_run_cleanup",
    });
    expect(receipt).toMatchObject({ schemaVersion: 1 });
    expect(receipt.quarantineId).toMatch(/^quarantine_[0-9a-f-]+$/);
    expect(JSON.parse(await readFile(path.join(preservedRoot, "receipt.v1.json"), "utf8"))).toEqual(
      receipt,
    );
    await expect(readFile(path.join(preservedRoot, "run", "snapshot.json"), "utf8")).resolves.toBe(
      '{"status":"archived"}\n',
    );
    await expect(readFile(path.join(root, "snapshot.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    await expect(restoreQuarantinedFactory(gitCommonDir, receipt.quarantineId)).resolves.toEqual(
      receipt,
    );
    await expect(readFile(path.join(root, "snapshot.json"), "utf8")).resolves.toBe(
      '{"status":"archived"}\n',
    );
    await expect(readFile(path.join(root, "events.ndjson"), "utf8")).resolves.toBe(
      "saved event bytes\n",
    );
    await expect(readFile(path.join(root, "receipts", "verification.json"), "utf8")).resolves.toBe(
      "verification bytes\n",
    );
    await expect(readFile(path.join(root, "receipt.v1.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  test("restore refuses a path-like quarantine id", async () => {
    const gitCommonDir = await mkdtemp(path.join(tmpdir(), "factory-quarantine-id-"));
    directories.push(gitCommonDir);
    await expect(
      restoreQuarantinedFactory(gitCommonDir, "../factory_saved_run.receipt"),
    ).rejects.toMatchObject({ code: "invalid_quarantine_id" });
  });

  test("restore fails closed on a receipt mismatch and an existing Factory root", async () => {
    const gitCommonDir = await mkdtemp(path.join(tmpdir(), "factory-quarantine-restore-"));
    directories.push(gitCommonDir);
    const factoryId = "factory_restoreguard";
    const root = factoryRoot(gitCommonDir, factoryId);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "snapshot.json"), "original bytes\n");
    const receipt = await quarantineFactory(gitCommonDir, factoryId, "saved_run_cleanup");
    const preservedRoot = path.join(
      quarantineRoot(gitCommonDir),
      "factories",
      receipt.quarantineId,
    );
    const receiptPath = path.join(preservedRoot, "receipt.v1.json");
    const originalReceiptBytes = await readFile(receiptPath);
    await writeFile(
      receiptPath,
      `${JSON.stringify({ ...receipt, quarantineId: "quarantine_00000000-0000-4000-8000-000000000000" })}\n`,
    );

    await expect(
      restoreQuarantinedFactory(gitCommonDir, receipt.quarantineId),
    ).rejects.toMatchObject({ code: "quarantine_receipt_mismatch" });
    await expect(readFile(path.join(preservedRoot, "run", "snapshot.json"), "utf8")).resolves.toBe(
      "original bytes\n",
    );

    await writeFile(receiptPath, originalReceiptBytes);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "snapshot.json"), "new run bytes\n");
    await expect(
      restoreQuarantinedFactory(gitCommonDir, receipt.quarantineId),
    ).rejects.toMatchObject({ code: "restore_target_exists" });
    await expect(readFile(path.join(root, "snapshot.json"), "utf8")).resolves.toBe(
      "new run bytes\n",
    );
    await expect(readFile(path.join(preservedRoot, "run", "snapshot.json"), "utf8")).resolves.toBe(
      "original bytes\n",
    );
  });
});
