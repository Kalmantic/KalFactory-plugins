import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { FactoryServiceError } from "./factory-service.server";
import {
  factoryWikiRoot,
  isOpenWikiPagePath,
  OPEN_WIKI_BODY_MAX_BYTES,
} from "./factory-wiki-path.shared";

export async function writeOpenWikiPage(input: {
  cwd: string;
  path: string;
  body: string;
}): Promise<void> {
  const name = input.path.replaceAll("\\", "/");
  const rootName = factoryWikiRoot(name);
  if (!isOpenWikiPagePath(name) || !rootName) {
    throw new FactoryServiceError(
      "wiki_path_rejected",
      "Wiki writes are limited to docs/*.md and openwiki/*.md",
    );
  }
  const bytes = Buffer.byteLength(input.body, "utf8");
  if (bytes > OPEN_WIKI_BODY_MAX_BYTES) {
    throw new FactoryServiceError("wiki_too_large", "That wiki page is too large to save");
  }
  const fileName = name.slice(rootName.length + 1);
  const root = path.resolve(input.cwd, rootName);
  const target = path.resolve(root, fileName);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative) || relative.includes(path.sep)) {
    throw new FactoryServiceError(
      "wiki_path_rejected",
      "Wiki writes are limited to docs/*.md and openwiki/*.md",
    );
  }
  await mkdir(root, { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, input.body);
  await rename(temp, target);
}
