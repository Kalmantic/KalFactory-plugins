import { describe, expect, test } from "vitest";
import {
  defaultWikiViewMode,
  wikiByteMdEditorMode,
  wikiByteMdKind,
  wikiModeLabel,
  wikiMountMinHeight,
  wikiViewModes,
} from "./factory-wiki-mode.shared";

describe("wiki view mode", () => {
  test("opens in preview, with edit and split on a writable desktop page", () => {
    expect(defaultWikiViewMode()).toBe("preview");
    expect(wikiViewModes({ editable: true, compact: false })).toEqual(["preview", "edit", "split"]);
    expect(wikiModeLabel("preview")).toBe("Preview");
    expect(wikiByteMdKind({ editable: true, mode: "preview" })).toBe("viewer");
    expect(wikiByteMdKind({ editable: true, mode: "edit" })).toBe("editor");
    expect(wikiByteMdEditorMode("edit")).toBe("tab");
    expect(wikiByteMdEditorMode("split")).toBe("split");
    expect(wikiMountMinHeight({ preview: true, compact: false })).toBe(120);
    expect(wikiMountMinHeight({ preview: false, compact: false })).toBe(420);
    expect(wikiMountMinHeight({ preview: false, compact: true })).toBe(280);
  });

  test("keeps contract pages in preview and drops split on compact", () => {
    expect(wikiViewModes({ editable: false, compact: false })).toEqual(["preview"]);
    expect(wikiViewModes({ editable: true, compact: true })).toEqual(["preview", "edit"]);
    expect(wikiByteMdKind({ editable: false, mode: "edit" })).toBe("viewer");
  });
});
