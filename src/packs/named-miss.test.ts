import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { formatNamedMiss } from "./named-miss.shared";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("formatNamedMiss", () => {
  test("names the maker when the checker omitted the host", () => {
    expect(
      formatNamedMiss({
        authorProvider: "codex/gpt-5.4",
        detail: "Reviewer rejected the maker output.",
      }),
    ).toBe("Codex missed: Reviewer rejected the maker output.");
  });

  test("does not declare every original outcome failed when only documentation was rejected", () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "named-miss-"));
    directories.push(cwd);
    mkdirSync(path.join(cwd, ".openfactory"));
    writeFileSync(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        version: "1.0",
        intent: {
          outcomes: [
            { id: "add-titled-todo", statement: "Save a titled todo" },
            { id: "see-list-on-open", statement: "See the list on open" },
          ],
        },
      }),
    );
    expect(
      formatNamedMiss({
        authorProvider: "claude/haiku",
        cwd,
        detail: "Approved requirement citations are missing from docs/design.md.",
      }),
    ).toBe("Claude missed: Approved requirement citations are missing from docs/design.md.");
  });
});
