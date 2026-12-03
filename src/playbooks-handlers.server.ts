import { parse as parseYaml } from "yaml";
import type { output as ZodOutput } from "zod";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { validatePlaybookV1 } from "./playbooks.shared";
import type { playbookValidateRpc } from "./playbooks-rpc.shared";

/** Validate a drafted playbook's YAML text against the pinned v1 schema. */
export async function handlePlaybookValidate(
  input: ZodOutput<typeof playbookValidateRpc.input>,
  _context?: PluginHandlerContext,
): Promise<ZodOutput<typeof playbookValidateRpc.output>> {
  let parsed: unknown;
  try {
    parsed = parseYaml(input.yamlText);
  } catch (error) {
    return {
      ok: false,
      issues: [`YAML parse failed: ${error instanceof Error ? error.message : String(error)}`],
      playbook: null,
    };
  }
  const result = validatePlaybookV1(parsed);
  if (result.ok) return { ok: true, issues: [], playbook: result.playbook };
  return { ok: false, issues: result.issues, playbook: null };
}

import { playbookSaveRpc, playbookListRpc, playbookGetRpc } from "./playbooks-rpc.shared";
import { listPlaybooks, readPlaybook, savePlaybook } from "./playbooks-store.server";

/** Validate and durably store a drafted playbook in its workspace. */
export async function handlePlaybookSave(
  input: ZodOutput<typeof playbookSaveRpc.input>,
  _context?: PluginHandlerContext,
): Promise<ZodOutput<typeof playbookSaveRpc.output>> {
  const validation = await handlePlaybookValidate({ yamlText: input.yamlText });
  if (!validation.ok || !validation.playbook) {
    return {
      ok: false,
      issues: validation.ok ? ["Playbook validation returned no playbook."] : validation.issues,
      playbook: null,
      relativePath: null,
    };
  }
  try {
    const saved = await savePlaybook(input.cwd, validation.playbook);
    return {
      ok: true,
      issues: [],
      playbook: validation.playbook,
      relativePath: saved.relativePath,
    };
  } catch (error) {
    return {
      ok: false,
      issues: [`Playbook save failed: ${error instanceof Error ? error.message : String(error)}`],
      playbook: null,
      relativePath: null,
    };
  }
}

/** List the workspace's stored playbooks. */
export async function handlePlaybookList(
  input: ZodOutput<typeof playbookListRpc.input>,
  _context?: PluginHandlerContext,
): Promise<ZodOutput<typeof playbookListRpc.output>> {
  try {
    return { ok: true, playbooks: await listPlaybooks(input.cwd) };
  } catch (error) {
    throw new Error(
      `Playbook list failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Read one stored playbook. Unknown or invalid ids return a null playbook. */
export async function handlePlaybookGet(
  input: ZodOutput<typeof playbookGetRpc.input>,
  _context?: PluginHandlerContext,
): Promise<ZodOutput<typeof playbookGetRpc.output>> {
  try {
    const playbook = await readPlaybook(input.cwd, input.id);
    return { ok: playbook !== null, playbook };
  } catch (error) {
    throw new Error(
      `Playbook read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

import { playbookStartRpc } from "./playbooks-rpc.shared";
import { playbookTemplateFromPlaybook } from "./playbooks-template.server";
import type { PlaybookV1 } from "./playbooks.shared";

/** Translate a playbook into a saved Factory template the existing engine runs. */
export async function handlePlaybookStart(
  input: ZodOutput<typeof playbookStartRpc.input>,
  context?: PluginHandlerContext,
): Promise<ZodOutput<typeof playbookStartRpc.output>> {
  let playbook: PlaybookV1 | null = null;
  const issues: string[] = [];
  if (input.yamlText) {
    const validation = await handlePlaybookValidate({ yamlText: input.yamlText });
    if (validation.ok) playbook = validation.playbook;
    else issues.push(...validation.issues);
  } else if (input.id) {
    playbook = await readPlaybook(input.cwd, input.id);
    if (!playbook) issues.push(`No stored playbook with id ${input.id}.`);
  }
  if (!playbook) {
    return { ok: false, issues, template: null, unsupportedSteps: [], browserEvidence: null };
  }
  const translated = playbookTemplateFromPlaybook(playbook);
  if (translated.kind === "unsupported") {
    return {
      ok: false,
      issues: translated.unsupportedSteps.map((step) => `${step.id}: ${step.reason}`),
      template: null,
      unsupportedSteps: translated.unsupportedSteps,
      browserEvidence: null,
    };
  }
  if (translated.kind === "needs_checker") {
    return {
      ok: false,
      issues: [translated.reason],
      template: null,
      unsupportedSteps: [],
      browserEvidence: null,
    };
  }
  const { handleFactoryTemplateSave } = await import("./factory-handlers.server.js");
  const saved = await handleFactoryTemplateSave({ template: translated.template }, context);
  if (!saved.ok || !saved.template) {
    return {
      ok: false,
      issues: [saved.message ?? "The translated Factory template could not be saved."],
      template: null,
      unsupportedSteps: [],
      browserEvidence: null,
    };
  }
  return {
    ok: true,
    issues: [],
    template: saved.template,
    unsupportedSteps: [],
    browserEvidence: playbook.browserEvidence ?? null,
  };
}
