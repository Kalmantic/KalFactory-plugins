import { expect, test } from "vitest";
import {
  acknowledgeWikiSave,
  createWikiDraft,
  refreshWikiDraft,
} from "./factory-wiki-draft.shared";

test("a clean document follows recorded updates", () => {
  expect(refreshWikiDraft(createWikiDraft("Original"), "Updated")).toEqual(
    createWikiDraft("Updated"),
  );
});

test("refresh preserves unsaved work while tracking the changed source", () => {
  expect(
    refreshWikiDraft({ ...createWikiDraft("Original"), draft: "My changes" }, "Station changes"),
  ).toEqual({ source: "Station changes", baseline: "Original", draft: "My changes" });
});

test("save acknowledges the sent body without losing edits made during the request", () => {
  const state = { ...createWikiDraft("Original"), draft: "Next edit" };
  expect(acknowledgeWikiSave(state, "Sent edit")).toEqual({
    source: "Original",
    baseline: "Sent edit",
    draft: "Next edit",
  });
  const saved = acknowledgeWikiSave({ ...state, draft: "Sent edit" }, "Sent edit");
  expect(saved.draft).toBe(saved.baseline);
  expect(refreshWikiDraft(saved, "Original")).toBe(saved);
});
