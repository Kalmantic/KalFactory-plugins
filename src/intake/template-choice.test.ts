import { describe, expect, test } from "vitest";
import type { FactoryTemplateCatalogEntry, FactoryTemplateV1 } from "../templates/template.shared";
import {
  compatibleIntakeTemplates,
  intakeTemplateTarget,
  templateExecutionSummary,
  templateSelectionRequestKey,
  templateWorkerSummary,
  unavailableIntakeTemplates,
} from "./template-choice.shared";

function template(overrides: Partial<FactoryTemplateV1> = {}): FactoryTemplateV1 {
  return {
    schemaVersion: 1,
    id: "simple-template.v1",
    revision: 1,
    name: "Simple delivery",
    description: "Build and check a small app.",
    origin: { kind: "builtin" },
    executionProfile: "app-maker-checker.v1",
    target: "new_workspace",
    defaultModelChoice: { mode: "auto" },
    stations: [
      {
        id: "maker",
        name: "Maker",
        role: "maker",
        instructions: "Build it.",
        authority: "write",
        binding: { kind: "pack_role", role: "implementation" },
        checks: [],
      },
      {
        id: "checker",
        name: "Checker",
        role: "checker",
        instructions: "Verify it.",
        authority: "verify",
        binding: { kind: "pack_role", role: "checking" },
        checks: ["maker"],
      },
    ],
    dependencies: [{ from: "maker", to: "checker", condition: "success" }],
    layout: {
      maker: { column: 0, order: 0 },
      checker: { column: 1, order: 0 },
    },
    limits: { maxConcurrentStations: 1, stationTimeoutMinutes: 30 },
    ...overrides,
  };
}

function entry(
  partial: Partial<FactoryTemplateCatalogEntry> & { template?: FactoryTemplateV1 } = {},
): FactoryTemplateCatalogEntry {
  return {
    template: partial.template ?? template(),
    readonly: true,
    runnable: true,
    previewReason: null,
    ...partial,
  };
}

describe("intake template choices", () => {
  test("only offers runnable templates for the intake project target", () => {
    const newTarget = entry();
    const existingTarget = entry({
      template: template({ id: "existing-template.v1", target: "existing_workspace" }),
    });
    const preview = entry({
      template: template({ id: "preview-template.v1" }),
      runnable: false,
      previewReason: "The runner is unavailable.",
    });

    expect(intakeTemplateTarget({ kind: "new", name: "Timer", parentDirectory: "/tmp" })).toBe(
      "new_workspace",
    );
    expect(
      compatibleIntakeTemplates([newTarget, existingTarget, preview], {
        kind: "new",
        name: "Timer",
        parentDirectory: "/tmp",
      }),
    ).toEqual([newTarget]);
    expect(
      unavailableIntakeTemplates([newTarget, existingTarget, preview], {
        kind: "new",
        name: "Timer",
        parentDirectory: "/tmp",
      }),
    ).toEqual([preview]);
    expect(
      compatibleIntakeTemplates([newTarget, existingTarget, preview], {
        kind: "existing",
        cwd: "/tmp/timer",
      }),
    ).toEqual([existingTarget]);
    const prTarget = entry({
      template: template({ id: "pull-request-template.v1", target: "pull_request" }),
    });
    const project = {
      kind: "pull_request" as const,
      cwd: "/tmp/timer",
      projectId: "project_1",
      pullRequest: { number: 39, url: "https://github.com/example/timer/pull/39", title: "Fix" },
    };
    expect(intakeTemplateTarget(project)).toBe("pull_request");
    expect(compatibleIntakeTemplates([newTarget, existingTarget, prTarget], project)).toEqual([
      prTarget,
    ]);
  });

  test("summarizes the selected graph and its real worker roles", () => {
    const selected = template({
      stations: [
        template().stations[0]!,
        { ...template().stations[0]!, id: "maker_2", name: "Maker two" },
        template().stations[1]!,
      ],
      dependencies: [
        { from: "maker", to: "maker_2", condition: "success" },
        { from: "maker_2", to: "checker", condition: "success" },
      ],
      layout: {
        maker: { column: 0, order: 0 },
        maker_2: { column: 1, order: 0 },
        checker: { column: 2, order: 0 },
      },
    });

    expect(templateExecutionSummary(selected)).toBe("Maker → Maker two → Checker");
    expect(templateWorkerSummary(selected)).toBe("2 Makers · 1 Checker");
  });

  test("keeps a retry identity only for the same review and choice", () => {
    const review = { kind: "new" as const, intakeId: "intake_123", revision: 4 };
    const selected = { kind: "catalog" as const, template: template() };

    expect(templateSelectionRequestKey(review, selected)).toBe(
      templateSelectionRequestKey(review, selected),
    );
    expect(templateSelectionRequestKey(review, selected)).not.toBe(
      templateSelectionRequestKey({ ...review, revision: 5 }, selected),
    );
    expect(templateSelectionRequestKey(review, selected)).not.toBe(
      templateSelectionRequestKey(review, { kind: "recommended" }),
    );
  });
});
