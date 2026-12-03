/**
 * Just-build on an existing folder needs a cited design-system file, not a
 * free-text claim. Planners wrap paths in backticks and often use `./file.css`
 * at the project root; both must count.
 */
const CITED_DESIGN_PATH = /(?:^|[\s`()]|\[)((?:\.\.?(?:\/[\w.-]+)+)|(?:[\w.-]+\/)+[\w.-]+)/g;

export function citedDesignSystemPaths(visual: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of visual.matchAll(CITED_DESIGN_PATH)) {
    const relative = match[1]?.replace(/[.,;:]+$/, "");
    if (!relative || seen.has(relative)) continue;
    seen.add(relative);
    found.push(relative);
  }
  return found;
}

export function citedDesignSystemDirectory(relative: string): string {
  return relative.replaceAll("\\", "/").replace(/\/[^/]+$/, "") || ".";
}
