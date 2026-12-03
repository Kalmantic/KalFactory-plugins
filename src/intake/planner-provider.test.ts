import { describe, expect, test } from "vitest";
import { choosePlannerBinding, plannerTemplateFromState } from "./service.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import type { FactoryIntakeState } from "./contracts.shared";

describe("Just-build planner provider", () => {
  test("an explicitly selected planner wins over the Maker’s preferred model", () => {
    expect(
      choosePlannerBinding(
        { mode: "prefer", binding: "codex/gpt-5.4-mini" },
        ["codex/gpt-5.4-mini", "claude/claude-haiku-4-5", "codex/gpt-6-luna"],
        "codex/gpt-6-luna",
        "claude/claude-haiku-4-5",
      ),
    ).toBe("claude/claude-haiku-4-5");
  });

  test("an unavailable selected planner falls back to the template preference", () => {
    expect(
      choosePlannerBinding(
        { mode: "prefer", binding: "codex/gpt-5.4-mini" },
        ["codex/gpt-5.4-mini", "codex/gpt-6-luna"],
        "codex/gpt-6-luna",
        "claude/claude-haiku-4-5",
      ),
    ).toBe("codex/gpt-5.4-mini");
  });

  test("a template preference still wins over a host default when no planner was selected", () => {
    expect(
      choosePlannerBinding(
        { mode: "prefer", binding: "codex/gpt-5.4-mini" },
        ["codex/gpt-5.4-mini", "claude/claude-haiku-4-5"],
        "claude/claude-haiku-4-5",
      ),
    ).toBe("codex/gpt-5.4-mini");
  });

  test("a required workflow binding remains authoritative over an explicit planner selection", () => {
    expect(
      choosePlannerBinding(
        { mode: "require", binding: "codex/gpt-5.4-mini" },
        ["codex/gpt-5.4-mini", "claude/claude-haiku-4-5"],
        "claude/claude-haiku-4-5",
        "claude/claude-haiku-4-5",
      ),
    ).toBe("codex/gpt-5.4-mini");
    expect(
      choosePlannerBinding(
        { mode: "require", binding: "codex/gpt-5.4-mini" },
        ["claude/claude-haiku-4-5"],
        "claude/claude-haiku-4-5",
        "claude/claude-haiku-4-5",
      ),
    ).toBeNull();
  });

  test("auto mode does not take the alphabetically first catalog row", () => {
    expect(
      choosePlannerBinding({ mode: "auto" }, [
        "claude/claude-fable-5",
        "claude/claude-opus-4-6",
        "codex/gpt-5.5",
      ]),
    ).toBe("claude/claude-opus-4-6");
  });

  test("drops exhausted Fable and keeps Opus", () => {
    expect(
      choosePlannerBinding({ mode: "auto" }, ["claude/claude-opus-4-6", "codex/gpt-5.5"]),
    ).toBe("claude/claude-opus-4-6");
  });

  test("does not silently default to Codex GPT 5.4 when it is absent", () => {
    expect(
      choosePlannerBinding({ mode: "auto" }, ["codex/gpt-5.5", "opencode/opencode/gpt-5.4"]),
    ).toBe("codex/gpt-5.5");
  });

  test("a host planning default is used when the workflow does not require a provider", () => {
    expect(
      choosePlannerBinding({ mode: "auto" }, ["claude/claude-opus-4-6", "codex/gpt-5.5"], "codex"),
    ).toBe("codex/gpt-5.5");
  });

  test("the exact model the chat picked plans the brief", () => {
    expect(
      choosePlannerBinding(
        { mode: "auto" },
        ["claude/claude-opus-5", "claude/claude-haiku-4-5", "codex/gpt-6.1-sol"],
        "claude/claude-haiku-4-5",
      ),
    ).toBe("claude/claude-haiku-4-5");
  });

  test("a required workflow binding wins over the host planning default", () => {
    expect(
      choosePlannerBinding(
        { mode: "require", binding: "claude/claude-opus-4-6" },
        ["claude/claude-opus-4-6", "codex/gpt-5.5"],
        "codex",
      ),
    ).toBe("claude/claude-opus-4-6");
  });

  test("an unready host planning default falls through to the live planner", () => {
    expect(choosePlannerBinding({ mode: "auto" }, ["claude/claude-opus-4-6"], "codex")).toBe(
      "claude/claude-opus-4-6",
    );
  });

  test("required bindings still fail closed when they are not eligible", () => {
    expect(
      choosePlannerBinding({ mode: "require", binding: "claude/claude-fable-5" }, [
        "claude/claude-opus-4-6",
      ]),
    ).toBeNull();
  });

  test("a v2 catalog pin is the planner template", () => {
    const template = {
      ...APP_MAKER_CHECKER_TEMPLATE,
      stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) =>
        station.id === "maker"
          ? {
              ...station,
              modelChoice: { mode: "require" as const, binding: "codex/gpt-5.5" as const },
            }
          : station,
      ),
    };
    const state = {
      schemaVersion: 2 as const,
      templateSelection: {
        kind: "catalog" as const,
        template,
        templateDigest: `sha256:${"a".repeat(64)}`,
        requestId: "req",
        requestDigest: "a".repeat(64),
        appliedRevision: 0,
      },
    } as FactoryIntakeState;
    const maker = plannerTemplateFromState(state)?.stations.find(
      (station) => station.role === "maker",
    );
    expect(maker?.modelChoice).toEqual({ mode: "require", binding: "codex/gpt-5.5" });
    expect(
      choosePlannerBinding(maker!.modelChoice!, ["claude/claude-opus-4-6", "codex/gpt-5.5"]),
    ).toBe("codex/gpt-5.5");
  });

  test("v2 recommended Just-build has no catalog planner pin", () => {
    expect(
      plannerTemplateFromState({
        schemaVersion: 2,
        templateSelection: undefined,
      } as FactoryIntakeState),
    ).toBeNull();
  });
});
