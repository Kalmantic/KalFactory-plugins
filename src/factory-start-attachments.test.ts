import { describe, expect, test } from "vitest";
import {
  goalWithAttachedSpecs,
  relativeStartAttachmentPath,
  sanitizeStartAttachmentName,
} from "./factory-start-attachments.shared";

describe("start attachments", () => {
  test("puts requirement markdown in docs/ and other files under specs/", () => {
    expect(relativeStartAttachmentPath("requirements.md")).toBe("docs/requirements.md");
    expect(relativeStartAttachmentPath("../test-cases.md")).toBe("docs/test-cases.md");
    expect(relativeStartAttachmentPath("jobs.md")).toBe("specs/jobs.md");
    expect(sanitizeStartAttachmentName("My Spec!.md")).toBe("My_Spec_.md");
  });

  test("names attached files in the goal so discovery cannot replace them", () => {
    expect(goalWithAttachedSpecs("Build a tea timer for me.", ["docs/requirements.md"])).toBe(
      "Build a tea timer for me.\n\nAttached requirement files:\n- docs/requirements.md\nTreat these as the product spec. Do not replace the jobs they name.",
    );
  });
});
