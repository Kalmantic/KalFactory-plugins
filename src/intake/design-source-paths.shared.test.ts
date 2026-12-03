import { describe, expect, test } from "vitest";
import { citedDesignSystemDirectory, citedDesignSystemPaths } from "./design-source-paths.shared";

describe("citedDesignSystemPaths", () => {
  test("reads backtick-quoted root files and nested unquoted paths", () => {
    expect(
      citedDesignSystemPaths(`
Established design system found:
- \`./tokens.css\` — cream, ink, rust
- \`./brand.css\`
Preserve fake/design/system.md.
`),
    ).toEqual(["./tokens.css", "./brand.css", "fake/design/system.md"]);
  });

  test("does not treat a bare filename as a source path", () => {
    expect(citedDesignSystemPaths("Keep tokens.css and brand.css.")).toEqual([]);
  });

  test("treats a root citation as the project directory", () => {
    expect(citedDesignSystemDirectory("./tokens.css")).toBe(".");
    expect(citedDesignSystemDirectory("docs/tokens.css")).toBe("docs");
  });
});
