import {
  chmod,
  link,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import {
  managedPiReadBoundaryRestored,
  recordManagedPiReadBoundary,
} from "./managed-pi-read-boundary.server";

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "managed-pi-read-boundary-")));
  await initEmptyGitDirectory(root);
  const input = {
    repoRoot: root,
    factoryId: "factory_1",
    stationId: "station_design",
    generation: 1,
  };
  const directory = path.join(root, ".git", "openkals-read-seat-boundaries");
  return { root, input, directory, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("only completed authority cleanup supplies a durable read-result proof", async () => {
  const f = await fixture();
  try {
    expect(await managedPiReadBoundaryRestored(f.input)).toBe(false);
    await expect(recordManagedPiReadBoundary(f.input, "restored")).rejects.toThrow(
      /intent is not recorded/,
    );
    await recordManagedPiReadBoundary(f.input, "captured");
    expect(await managedPiReadBoundaryRestored(f.input)).toBe(false);
    await recordManagedPiReadBoundary(f.input, "restored");
    expect(await managedPiReadBoundaryRestored(f.input)).toBe(true);
    expect(await managedPiReadBoundaryRestored({ ...f.input, generation: 2 })).toBe(false);
    expect(await managedPiReadBoundaryRestored({ ...f.input, stationId: "station_other" })).toBe(
      false,
    );
    await recordManagedPiReadBoundary(f.input, "captured");
    expect(await managedPiReadBoundaryRestored(f.input)).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test.each(["partial", "linked", "symlink", "changed-owner"])(
  "%s boundary evidence cannot authorize recovery or be silently replaced",
  async (kind) => {
    const f = await fixture();
    try {
      await recordManagedPiReadBoundary(f.input, "captured");
      const entries = await readdir(f.directory);
      expect(entries).toHaveLength(1);
      const marker = path.join(f.directory, entries[0]!);
      const original = path.join(f.root, "original.json");
      await writeFile(original, await readFile(marker));
      const setup: Record<string, () => Promise<unknown>> = {
        partial: () => writeFile(marker, '{"version":'),
        linked: async () => {
          await rm(marker);
          await link(original, marker);
        },
        symlink: async () => {
          await rm(marker);
          await symlink(original, marker);
        },
        "changed-owner": async () => {
          const saved = JSON.parse(await readFile(marker, "utf8"));
          saved.factoryId = "different";
          await writeFile(marker, JSON.stringify(saved));
        },
      };
      await setup[kind]!();
      await expect(managedPiReadBoundaryRestored(f.input)).rejects.toThrow();
      await expect(recordManagedPiReadBoundary(f.input, "restored")).rejects.toThrow();
      expect(JSON.parse(await readFile(original, "utf8")).factoryId).toBe(f.input.factoryId);
    } finally {
      await f.cleanup();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a failed cleanup receipt write retains uncertainty",
  async () => {
    const f = await fixture();
    try {
      await recordManagedPiReadBoundary(f.input, "captured");
      await chmod(f.directory, 0o500);
      await expect(recordManagedPiReadBoundary(f.input, "restored")).rejects.toThrow(
        /EACCES|EPERM/,
      );
      expect(await managedPiReadBoundaryRestored(f.input)).toBe(false);
      await chmod(f.directory, 0o700);
      const files = await readdir(f.directory);
      expect((await lstat(path.join(f.directory, files[0]!))).mode & 0o777).toBe(0o600);
    } finally {
      await chmod(f.directory, 0o700);
      await f.cleanup();
    }
  },
);
