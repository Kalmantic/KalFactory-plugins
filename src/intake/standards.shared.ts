import { z } from "zod";

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(value);
}

/**
 * The standards a project points at. Every path is relative to the project
 * root. A link that does not resolve to a file is not shown.
 */
export const FactoryStandardsFileSchema = z
  .object({
    designSystem: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
    brand: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
    guidelines: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
    artifacts: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
  })
  .strict();

export type FactoryStandardsFile = z.output<typeof FactoryStandardsFileSchema>;

export const FACTORY_STANDARDS_FILE = ".openfactory/standards.json";

export type FactoryStandardsKind = "designSystem" | "brand" | "guidelines" | "artifacts";

export interface FactoryStandardsLink {
  kind: FactoryStandardsKind;
  path: string;
}

export const FACTORY_STANDARDS_LABEL: Record<FactoryStandardsKind, string> = {
  designSystem: "Design system",
  brand: "Brand",
  guidelines: "Guidelines",
  artifacts: "Artifacts",
};

/**
 * Keep only links that resolve inside the project. An absolute path or a path
 * that climbs out of the project is not a link.
 */
export function projectStandardsLinks(
  standards: FactoryStandardsFile,
  exists: (relativePath: string) => boolean,
): FactoryStandardsLink[] {
  const kinds: FactoryStandardsKind[] = ["designSystem", "brand", "guidelines", "artifacts"];
  const links: FactoryStandardsLink[] = [];
  for (const kind of kinds) {
    for (const raw of standards[kind] ?? []) {
      const relative = raw.trim();
      if (!relative || isAbsolutePath(relative)) continue;
      if (relative.split(/[\\/]/).some((part) => part === "..")) continue;
      if (!exists(relative)) continue;
      links.push({ kind, path: relative });
    }
  }
  return links;
}
