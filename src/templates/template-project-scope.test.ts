import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_MAKER_CHECKER_TEMPLATE } from "./catalog.shared";
import { createFactoryTemplateStore } from "./store.server";
import { FactoryTemplateV1Schema } from "./template.shared";

describe("project-scoped squad templates", () => {
  it("keeps legacy templates valid and atomically persists project and citation references", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-project-template-"));
    try {
      expect(FactoryTemplateV1Schema.parse(APP_MAKER_CHECKER_TEMPLATE)).toEqual(
        APP_MAKER_CHECKER_TEMPLATE,
      );
      const citation = {
        hostId: "host",
        agentId: "chat",
        workspaceId: "workspace",
        title: "Source",
        sequenceStart: 2,
        sequenceEnd: 2,
        timestamp: "2026-01-01T00:00:00.000Z",
        excerptSha256: "a".repeat(64),
      };
      const proposed = {
        ...APP_MAKER_CHECKER_TEMPLATE,
        id: "project-squad.v1",
        name: "Project squad",
        revision: 0,
        origin: { kind: "user" as const },
        projectScope: { projectId: "project-a" },
        roleCitations: { maker: [citation], checker: [citation] },
      };
      const saved = await createFactoryTemplateStore(root).save(proposed);
      expect(saved).toMatchObject({
        revision: 1,
        projectScope: { projectId: "project-a" },
        roleCitations: { maker: [citation], checker: [citation] },
      });
      expect(await createFactoryTemplateStore(root).get(saved.id)).toEqual(saved);
      expect(
        FactoryTemplateV1Schema.safeParse({
          ...saved,
          roleCitations: { maker: [{ ...citation, text: "raw history" }] },
        }).success,
      ).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
