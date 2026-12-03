import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { openKalsApi } from "@openkals/client";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import type { RolePromptSnapshot } from "../role-prompts/contracts.shared";
import { createFactoryIntakeService, plannerSystemPrompt } from "./service.server";
import { FactoryIntakeStateSchema, type FactoryIntakeState } from "./contracts.shared";
import { SOFTWARE_APPLICATION_TEMPLATE, PULL_REQUEST_TEMPLATE } from "../templates/catalog.shared";
import type { FactoryLaunchService } from "../factory-launch.server";
import { templateDigest } from "../templates/store.server";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("role guidance intake snapshot", () => {
  test.each(["new", "pull_request"] as const)(
    "freezes %s configuration once and uses it again on recovered planning",
    async (kind) => {
      const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-role-intake-"));
      temporaryDirectories.push(cwd);
      let record: FactoryIntakeState | null = null;
      const configuration: RolePromptSnapshot = {
        schemaVersion: 1,
        revision: 7,
        profiles: defaultRolePromptConfiguration().profiles.map((p) => ({
          ...p,
          inspiration: "",
          prompt: `Frozen guidance for ${p.role}.`,
        })),
      };
      let captures = 0;
      let launches = 0;
      const captureRolePrompts = async () => {
        captures++;
        return structuredClone(configuration);
      };
      const planners: FactoryIntakeState[] = [];
      const dependencies = {
        launcher: {
          async launch() {
            launches++;
            throw new Error("No launch expected during planning");
          },
        } as FactoryLaunchService,
        captureRolePrompts,
        persistence: {
          async load() {
            return record ? structuredClone(record) : null;
          },
          async loadCurrent() {
            return record ? structuredClone(record) : null;
          },
          async save(state: FactoryIntakeState) {
            record = FactoryIntakeStateSchema.parse(structuredClone(state));
          },
        },
        prepareProject: async () => ({ cwd, workspaceId: "wks_role", name: "Role example" }),
        createPlanner: async (state: FactoryIntakeState) => {
          planners.push(structuredClone(state));
          return { id: "agent_pm" };
        },
        plannerStatus: async () => "idle",
        readPrSource: async () => ({
          title: "CSV export",
          headOid: "a".repeat(40),
          baseOid: "b".repeat(40),
          remoteDigest: "c".repeat(64),
          text: "Export ledger CSV with quotes escaped.",
        }),
        assertPrSourceCurrent: async () => undefined,
        assertPrHead: async () => undefined,
        templateStore: {
          get: async () => (kind === "new" ? SOFTWARE_APPLICATION_TEMPLATE : PULL_REQUEST_TEMPLATE),
        },
        validateTemplate: async () => ({
          valid: true,
          runnable: true,
          resolvedPackId: "software-application.v1",
          issues: [],
        }),
      };
      const template = kind === "new" ? SOFTWARE_APPLICATION_TEMPLATE : PULL_REQUEST_TEMPLATE;
      const project =
        kind === "new"
          ? { kind: "new" as const, name: "example", parentDirectory: cwd }
          : {
              kind: "pull_request" as const,
              cwd: "/projects/source-repo",
              projectId: "project_ledger",
              pullRequest: {
                number: 39,
                url: "https://github.com/example/ledger/pull/39",
                title: "CSV export",
              },
            };
      const input = {
        requestId: "role-intake",
        project,
        workflow: {
          kind: "catalog" as const,
          templateId: template.id,
          revision: template.revision,
        },
      };
      const host = {} as openKalsApi;
      const prepared = await createFactoryIntakeService(dependencies).prepare(input, host);
      expect(prepared.ok).toBe(true);
      expect(prepared.intake?.rolePromptSnapshot).toEqual(configuration);
      if (
        prepared.intake?.schemaVersion !== 2 ||
        prepared.intake.templateSelection?.kind !== "catalog"
      )
        throw new Error("catalog intake expected");
      expect(prepared.intake.templateSelection.template.rolePromptSnapshot).toEqual(configuration);
      expect(prepared.intake.templateSelection.template.stations[0]!.instructions).toContain(
        "Frozen guidance for discovery.",
      );
      configuration.profiles.forEach((p) => {
        p.prompt = `Changed settings for ${p.role}.`;
      });
      configuration.revision = 8;
      const recovered = await createFactoryIntakeService(dependencies).prepare(input, host);
      expect(recovered.ok).toBe(true);
      expect(captures).toBe(1);
      expect(recovered.intake?.rolePromptSnapshot).toEqual(prepared.intake.rolePromptSnapshot);
      expect(
        planners.at(-1)?.rolePromptSnapshot?.profiles.find((p) => p.role === "pm")?.prompt,
      ).toBe("Frozen guidance for pm.");
      expect(launches).toBe(0);
      const state = recovered.intake!;
      const system = plannerSystemPrompt(
        state.briefPath,
        state.schemaVersion === 2 ? state.recommendationPath : undefined,
        kind,
        state.schemaVersion === 2 ? state.prSource?.sourcePath : undefined,
        state.rolePromptSnapshot,
      );
      expect(system).toContain("Frozen guidance for pm.");
      expect(system).not.toContain("Changed settings for pm.");
      expect(system).toContain("Treat the intake brief as the Game Plan");
      expect(system).toContain("optional context, not prerequisites");
      expect(system).toContain("Add details, Use best judgment, or Skip");
      expect(system).toContain("not approval controls");
      expect(system).toContain("Preserve the PR description, diff, repository conventions");
      // A planning draft saved before role settings existed is not recommissioned.
      const legacy = structuredClone(prepared.intake);
      delete legacy.rolePromptSnapshot;
      if (legacy.templateSelection?.kind !== "catalog") throw new Error("catalog intake expected");
      legacy.templateSelection.template = template;
      legacy.templateSelection.templateDigest = `sha256:${templateDigest(template)}`;
      record = legacy;
      const legacyRecovered = await createFactoryIntakeService(dependencies).prepare(input, host);
      expect(legacyRecovered.ok).toBe(true);
      expect(captures).toBe(1);
      expect(legacyRecovered.intake?.rolePromptSnapshot).toBeUndefined();
      if (
        legacyRecovered.intake?.schemaVersion !== 2 ||
        legacyRecovered.intake.templateSelection?.kind !== "catalog"
      )
        throw new Error("catalog intake expected");
      expect(legacyRecovered.intake.templateSelection.template).toEqual(template);
    },
  );
});
