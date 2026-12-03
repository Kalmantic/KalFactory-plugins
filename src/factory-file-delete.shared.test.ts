import { lstat, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { planFactoryFileDeletion, removeFactoryDirectory } from "./factory-file-delete.shared";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("planFactoryFileDeletion", () => {
  it("rejects a path escape and an active reference before naming a directory to remove", () => {
    const plan = planFactoryFileDeletion({
      targets: [
        {
          factoryId: "fac_live",
          archived: false,
          cwd: "/Users/example/Factories/live",
          activeReference: false,
        },
        {
          factoryId: "fac_escape",
          archived: true,
          cwd: "/Users/example/Factories/../etc",
          activeReference: false,
        },
        {
          factoryId: "fac_used",
          archived: true,
          cwd: "/Users/example/Factories/used",
          activeReference: true,
        },
        {
          factoryId: "fac_old",
          archived: true,
          cwd: "/Users/example/Factories/old",
          activeReference: false,
        },
      ],
    });
    expect(plan.remove).toEqual([
      { factoryId: "fac_old", cwd: path.resolve("/Users/example/Factories/old") },
    ]);
    expect(plan.untouched).toEqual([
      { factoryId: "fac_live", reason: "not_archived" },
      { factoryId: "fac_escape", reason: "outside_root" },
      { factoryId: "fac_used", reason: "active_reference" },
    ]);
  });
});

describe("removeFactoryDirectory", () => {
  it("removes the Factory directory and leaves a symlink target outside it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openfactory-delete-"));
    roots.push(root);
    const factory = path.join(root, "atlas");
    const outside = path.join(root, "outside.txt");
    await mkdir(path.join(factory, "nested"), { recursive: true });
    await writeFile(path.join(factory, "nested", "note.txt"), "keep-me-not");
    await writeFile(outside, "stay");
    await symlink(outside, path.join(factory, "link.txt"));

    await removeFactoryDirectory(factory);

    await expect(lstat(factory)).rejects.toThrow();
    expect(await lstat(outside)).toBeTruthy();
  });

  it("refuses a symlink root before removing its target", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "openfactory-delete-link-"));
    roots.push(root);
    const real = path.join(root, "real");
    const link = path.join(root, "link");
    await mkdir(real);
    await writeFile(path.join(real, "note.txt"), "stay");
    await symlink(real, link);

    await expect(removeFactoryDirectory(link)).rejects.toThrow(
      "Factory directory is not a real directory.",
    );
    expect(await lstat(path.join(real, "note.txt"))).toBeTruthy();
  });
});
