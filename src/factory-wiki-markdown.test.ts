import { describe, expect, test } from "vitest";
import { parseWikiMarkdown } from "./factory-wiki-markdown.shared";

describe("parseWikiMarkdown", () => {
  test("keeps mermaid fences as code instead of flattening them", () => {
    const source = [
      "# Overview",
      "",
      "A fan hub.",
      "",
      "```mermaid",
      "graph TD",
      "  A[Home] --> B[Save]",
      "```",
      "",
      "- Save is visible",
      "- Search is labeled",
    ].join("\n");
    expect(parseWikiMarkdown(source)).toEqual([
      { type: "heading", level: 1, text: "Overview" },
      { type: "paragraph", text: "A fan hub." },
      {
        type: "code",
        language: "mermaid",
        text: "graph TD\n  A[Home] --> B[Save]",
      },
      { type: "list", ordered: false, items: ["Save is visible", "Search is labeled"] },
    ]);
  });
});
