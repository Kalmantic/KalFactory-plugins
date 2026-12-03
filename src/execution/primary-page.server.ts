import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const CANDIDATES = ["public/index.html", "index.html", "src/index.html", "app/index.html"];

export async function readPrimaryPage(cwd: string): Promise<string | null> {
  for (const relative of CANDIDATES) {
    const file = path.join(cwd, relative);
    if (!existsSync(file)) {
      continue;
    }
    const body = await readFile(file, "utf8");
    if (body.trim().length > 0) {
      return body;
    }
  }
  return null;
}
