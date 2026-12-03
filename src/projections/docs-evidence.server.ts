import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { VisualCheck } from "./run-report.shared";

export function docsEvidence(cwd: string): VisualCheck[] {
  const readme = firstExisting(cwd, ["README.md", "README", "readme.md"]);
  const wiki = dirHasFiles(path.join(cwd, "openwiki"));
  const docs = dirHasFiles(path.join(cwd, "docs"));
  return [
    {
      id: "readme",
      title: "README",
      status: readme ? "verified" : "failed",
      detail: readme ? "Start/quickstart is in the workspace." : "No README in the workspace.",
      path: readme,
    },
    {
      id: "wiki",
      title: "OpenWiki",
      status: wiki ? "verified" : "failed",
      detail: wiki ? "OpenWiki tree is present." : "OpenWiki CLI did not write a wiki tree.",
      path: wiki ? "openwiki" : null,
    },
    {
      id: "docs",
      title: "docs/",
      status: docs ? "verified" : "pending",
      detail: docs ? "Markdown docs are present." : "No docs/ tree. Optional when README exists.",
      path: docs ? "docs" : null,
    },
  ];
}

function firstExisting(cwd: string, names: string[]): string | null {
  for (const name of names) {
    if (existsSync(path.join(cwd, name))) {
      return name;
    }
  }
  return null;
}

function dirHasFiles(dir: string): boolean {
  try {
    return readdirSync(dir).some((entry) => entry !== ".DS_Store");
  } catch {
    return false;
  }
}
