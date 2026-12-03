import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  FACTORY_STANDARDS_FILE,
  FactoryStandardsFileSchema,
  projectStandardsLinks,
  type FactoryStandardsLink,
} from "./standards.shared";

/**
 * The standards a project points at. A project without the file has no
 * standards, and a link that does not resolve to a file is not shown.
 */
export async function readFactoryStandardsLinks(root: string): Promise<FactoryStandardsLink[]> {
  const raw = await readFile(path.join(root, FACTORY_STANDARDS_FILE), "utf8").catch(() => null);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const standards = FactoryStandardsFileSchema.safeParse(parsed);
  if (!standards.success) return [];
  return projectStandardsLinks(standards.data, (relative) => existsSync(path.join(root, relative)));
}
