import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { pluginSrcRoot } from "../plugin-root.server";
import { FactoryPackSchema, type FactoryPack } from "./pack.shared";

export interface LoadedPack {
  pack: FactoryPack;
  digest: string;
  root: string;
}

export function bundledPackRoot(packId: string): string {
  return path.join(pluginSrcRoot(), "packs", packId);
}

export async function digestPackDirectory(root: string): Promise<string> {
  const files = await listPackFiles(root);
  const hash = createHash("sha256");
  for (const relative of files) {
    const bytes = await readFile(path.join(root, relative));
    hash.update(relative);
    hash.update("\0");
    hash.update(createHash("sha256").update(bytes).digest());
    hash.update("\n");
  }
  return `sha256:${hash.digest("hex")}`;
}

export async function loadPackFromDir(root: string): Promise<LoadedPack> {
  const yamlText = await readFile(path.join(root, "factory.yaml"), "utf8");
  const pack = FactoryPackSchema.parse(parseYaml(yamlText));
  for (const role of Object.values(pack.roles)) {
    await readFile(path.join(root, "skills", `${role.skill}.md`));
  }
  return { pack, digest: await digestPackDirectory(root), root };
}

export async function exportPack(source: string, dest: string): Promise<LoadedPack> {
  await mkdir(dest, { recursive: true });
  await cp(source, dest, { recursive: true });
  return loadPackFromDir(dest);
}

export async function importPack(
  source: string,
  dest: string,
  expectedDigest?: string,
): Promise<LoadedPack> {
  const loaded = await exportPack(source, dest);
  if (expectedDigest !== undefined && loaded.digest !== expectedDigest) {
    throw new Error(`Pack digest mismatch: expected ${expectedDigest}, got ${loaded.digest}`);
  }
  return loaded;
}

async function listPackFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  await walk(root);
  return out.sort();
}
