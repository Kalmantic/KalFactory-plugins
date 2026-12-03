import { describe, expect, test } from "vitest";
import { createFactoryNewDraft, createFactoryNewDraftSession } from "./factory-new-draft.shared";
import { SOFTWARE_APPLICATION_TEMPLATE } from "./templates/catalog.shared";

describe("createFactoryNewDraft", () => {
  test("defaults the New Factory workflow to Software application", () => {
    const draft = createFactoryNewDraft();
    expect(draft.workflowTemplate?.id).toBe(SOFTWARE_APPLICATION_TEMPLATE.id);
    expect(draft.workflowTemplate?.revision).toBe(SOFTWARE_APPLICATION_TEMPLATE.revision);
    expect(draft.workflowTemplate?.name).toBe("Software application");
  });
});

describe("createFactoryNewDraftSession", () => {
  test("keeps draft and request state within one session and host", () => {
    const session = createFactoryNewDraftSession();
    const otherSession = createFactoryNewDraftSession();
    const edited = { ...createFactoryNewDraft(), showTemplates: true };

    session.write("host-a", edited);
    edited.showTemplates = false;
    expect(session.read("host-a").showTemplates).toBe(true);
    expect(session.read("host-b").showTemplates).toBe(false);
    expect(otherSession.read("host-a").showTemplates).toBe(false);

    let nextId = 0;
    const createId = () => `request-${++nextId}`;
    expect(session.requestId("host-a", "same-key", createId)).toBe("request-1");
    expect(session.requestId("host-a", "same-key", createId)).toBe("request-1");
    session.completeRequest("host-a", "wrong-id");
    expect(session.requestId("host-a", "same-key", createId)).toBe("request-1");
    session.completeRequest("host-a", "request-1");
    expect(session.requestId("host-a", "same-key", createId)).toBe("request-2");
    expect(otherSession.requestId("host-a", "same-key", createId)).toBe("request-3");
  });
});
