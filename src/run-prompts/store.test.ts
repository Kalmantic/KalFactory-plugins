import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { plannerSystemPrompt } from "../intake/service.server";
import { renderStationPrompt } from "../harness/skill-renderer.server";
import { RUN_PROMPT_MAX_LENGTH } from "./contracts.shared";
import {
  DEFAULT_BRIEF_GUIDANCE,
  DEFAULT_HANDOFF_GUIDANCE,
  DEFAULT_VERIFICATION_GUIDANCE,
} from "./defaults.shared";
import { getRunPrompts, resetRunPrompt, resolveRunPrompts, saveRunPrompt } from "./store.server";

let directory: string;
let file: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "factory-run-prompts-"));
  file = path.join(directory, "run-prompts.json");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe("Factory run prompt persistence", () => {
  test("first read shows every default without writing a file", async () => {
    const view = await getRunPrompts(file);
    expect(view.revision).toBe(0);
    expect(view.prompts.map((entry) => [entry.kind, entry.custom])).toEqual([
      ["brief", false],
      ["verification", false],
      ["handoff", false],
    ]);
    expect(view.prompts[0]?.text).toBe(DEFAULT_BRIEF_GUIDANCE);
    expect(view.prompts[0]?.defaultText).toBe(DEFAULT_BRIEF_GUIDANCE);
    await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("saves a trimmed override atomically, bumps the revision, and reloads it", async () => {
    const view = await saveRunPrompt(
      { expectedRevision: 0, kind: "brief", text: "  Ask at most two questions.  " },
      file,
    );
    expect(view.revision).toBe(1);
    const brief = view.prompts.find((entry) => entry.kind === "brief");
    expect(brief).toMatchObject({ text: "Ask at most two questions.", custom: true });
    expect(brief?.defaultText).toBe(DEFAULT_BRIEF_GUIDANCE);
    const stored = JSON.parse(await readFile(file, "utf8"));
    expect(stored).toEqual({
      schemaVersion: 1,
      revision: 1,
      overrides: { brief: "Ask at most two questions." },
    });
    expect((await getRunPrompts(file)).prompts[0]?.custom).toBe(true);
  });

  test("rejects a stale revision, an empty prompt, and one over its length limit", async () => {
    await saveRunPrompt({ expectedRevision: 0, kind: "handoff", text: "Short." }, file);
    await expect(
      saveRunPrompt({ expectedRevision: 0, kind: "handoff", text: "Again." }, file),
    ).rejects.toMatchObject({ code: "stale_revision" });
    await expect(
      saveRunPrompt({ expectedRevision: 1, kind: "handoff", text: "   " }, file),
    ).rejects.toMatchObject({ code: "empty_prompt" });
    await expect(
      saveRunPrompt(
        {
          expectedRevision: 1,
          kind: "handoff",
          text: "x".repeat(RUN_PROMPT_MAX_LENGTH.handoff + 1),
        },
        file,
      ),
    ).rejects.toMatchObject({ code: "prompt_too_long" });
  });

  test("reset and saving the default text both clear the override", async () => {
    await saveRunPrompt({ expectedRevision: 0, kind: "verification", text: "Be strict." }, file);
    const reset = await resetRunPrompt({ expectedRevision: 1, kind: "verification" }, file);
    expect(reset.prompts[1]).toMatchObject({
      text: DEFAULT_VERIFICATION_GUIDANCE,
      custom: false,
    });
    await saveRunPrompt({ expectedRevision: 2, kind: "brief", text: "Custom." }, file);
    const same = await saveRunPrompt(
      { expectedRevision: 3, kind: "brief", text: DEFAULT_BRIEF_GUIDANCE },
      file,
    );
    expect(same.prompts[0]?.custom).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8")).overrides).toEqual({});
  });

  test("a damaged or symlinked file is refused on read", async () => {
    await writeFile(file, "{not json");
    await expect(getRunPrompts(file)).rejects.toMatchObject({ code: "invalid_configuration" });
    const target = path.join(directory, "elsewhere.json");
    await writeFile(target, JSON.stringify({ schemaVersion: 1, revision: 0, overrides: {} }));
    const link = path.join(directory, "linked.json");
    await symlink(target, link);
    await expect(getRunPrompts(link)).rejects.toMatchObject({ code: "invalid_configuration" });
  });
});

describe("runtime fallback", () => {
  test("uses the saved prompt and falls back to the default for the rest", async () => {
    await saveRunPrompt({ expectedRevision: 0, kind: "handoff", text: "Lead with risks." }, file);
    expect(await resolveRunPrompts(file)).toEqual({
      brief: DEFAULT_BRIEF_GUIDANCE,
      verification: DEFAULT_VERIFICATION_GUIDANCE,
      handoff: "Lead with risks.",
    });
  });

  test("a missing or damaged store falls back to every default", async () => {
    const defaults = {
      brief: DEFAULT_BRIEF_GUIDANCE,
      verification: DEFAULT_VERIFICATION_GUIDANCE,
      handoff: DEFAULT_HANDOFF_GUIDANCE,
    };
    expect(await resolveRunPrompts(file)).toEqual(defaults);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writeFile(file, JSON.stringify({ schemaVersion: 1, revision: 0, overrides: { x: 1 } }));
    expect(await resolveRunPrompts(file)).toEqual(defaults);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("factory.prompts fallback=default"));
  });
});

describe("prompt placement keeps the parsed contracts", () => {
  test("the planner swaps only its guidance; headings and Delivery plan parts stay", () => {
    const defaults = plannerSystemPrompt("/tmp/brief.md", "/tmp/rec.json", "new");
    expect(defaults).toContain(DEFAULT_BRIEF_GUIDANCE);
    const custom = plannerSystemPrompt(
      "/tmp/brief.md",
      "/tmp/rec.json",
      "new",
      undefined,
      undefined,
      "Ask about pricing first.",
    );
    expect(custom).toContain("Ask about pricing first.");
    expect(custom).not.toContain(DEFAULT_BRIEF_GUIDANCE);
    expect(custom.replace("Ask about pricing first.", DEFAULT_BRIEF_GUIDANCE)).toBe(defaults);
    for (const fixed of [
      "Delivery plan",
      "### Minimum lovable product",
      "### How the run works",
      "— owner: <name>",
      "**Persona** — their job — how the product helps",
      "Only the separate Start Factory action or the host Build now action can do that.",
    ]) {
      expect(custom).toContain(fixed);
    }
  });

  test("the Checker swaps only its judgment; phase rules and receipts stay", () => {
    const base = {
      skill: "# Product checker",
      goal: "Ship a todo app",
      structuredOutput: "strict-json" as const,
      authority: "verify" as const,
      role: "checking",
      stationId: "checker",
    };
    const defaults = renderStationPrompt(base);
    expect(defaults).toContain(DEFAULT_VERIFICATION_GUIDANCE);
    const custom = renderStationPrompt({ ...base, verificationGuidance: "Reject any dead link." });
    expect(custom).toContain("Reject any dead link.");
    expect(custom).not.toContain(DEFAULT_VERIFICATION_GUIDANCE);
    expect(custom).toContain("A green host check that misses those jobs is a fail.");
    expect(custom).toContain('"verdict":"accept"');
    expect(custom).toContain("needs_host_verification");
  });

  test("handoff guidance reaches only the documentation and handoff stations", () => {
    const base = {
      skill: "# Station",
      goal: "Ship a todo app",
      structuredOutput: "strict-json" as const,
      authority: "write" as const,
      handoffGuidance: DEFAULT_HANDOFF_GUIDANCE,
    };
    expect(renderStationPrompt({ ...base, role: "handoff" })).toContain(
      `Handoff guidance: ${DEFAULT_HANDOFF_GUIDANCE}`,
    );
    expect(renderStationPrompt({ ...base, role: "documentation" })).toContain("Handoff guidance:");
    expect(renderStationPrompt({ ...base, role: "implementation" })).not.toContain(
      "Handoff guidance:",
    );
  });
});
