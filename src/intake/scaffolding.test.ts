import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { holdsOnlyScaffolding } from "./service.server";

async function folder(entries: Record<string, "file" | "dir">): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "factory-scaffolding-"));
  for (const [name, kind] of Object.entries(entries)) {
    if (kind === "dir") await mkdir(path.join(root, name));
    else await writeFile(path.join(root, name), "");
  }
  return root;
}

describe("a folder with no product yet", () => {
  test("holds only scaffolding when it has a README, a licence and repository metadata", async () => {
    const root = await folder({
      ".git": "dir",
      ".openfactory": "dir",
      "README.md": "file",
      LICENSE: "file",
      ".gitignore": "file",
    });
    expect(await holdsOnlyScaffolding(root)).toBe(true);
  });

  test("holds a product once any source, style or config file exists", async () => {
    expect(
      await holdsOnlyScaffolding(await folder({ "README.md": "file", "index.html": "file" })),
    ).toBe(false);
    expect(await holdsOnlyScaffolding(await folder({ "tokens.css": "file" }))).toBe(false);
    expect(await holdsOnlyScaffolding(await folder({ src: "dir" }))).toBe(false);
  });

  test("is not assumed for a folder that cannot be read", async () => {
    expect(await holdsOnlyScaffolding("/nonexistent/factory-scaffolding")).toBe(false);
  });
});
