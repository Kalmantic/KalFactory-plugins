import { bindingIndependenceClass } from "./harness/provider-binding-identity.shared";
import {
  factoryRunHealthRpc,
  factoryRunMedicRecordRpc,
  factoryRunMedicRequestRpc,
} from "./medic/contracts.shared";
import { appendMedicRecord, readMedicRequest, requestMedicHeal } from "./medic/record.server";
import { projectRunHealth } from "./medic/run-health.shared";
import type { output as ZodOutput } from "zod";
import { loadEnabledHostSkills } from "./skills/host-skills.server";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import {
  factoryStationControlRpc,
  factoryStationControlsRpc,
} from "./factory-station-control.shared";
import {
  factoryAgentOpenRpc,
  factoryArtifactReadRpc,
  factoryDiagnosticsExportRpc,
  factoryBuilderGetRpc,
  factoryBuilderSaveRpc,
  factoryAutoFactoryRpc,
  factoryAutoPrRpc,
  factoryCommandRpc,
  factorySavedRunsQuarantineRpc,
  factorySavedRunsRestoreRpc,
  factoryPendingTemplateRpc,
  factoryLaunchRpc,
  factoryPrepareRpc,
  factoryPreflightRpc,
  factoryPrListRpc,
  factoryPrProjectResolveRpc,
  factoryPrProjectsRpc,
  factoryPreviewStopRpc,
  factoryRunRpc,
  factorySeatsRpc,
  factoryStationPlansRpc,
  factorySkillsListRpc,
  factorySnapshotRpc,
  factoryStartRpc,
  factoryStorageArchiveRpc,
  factoryStorageDeleteRpc,
  factoryStorageScanRpc,
  factoryStorageUsageCancelRpc,
  factoryStorageUsageRpc,
  factorySettingsGetRpc,
  factorySettingsSetRpc,
  factoryTemplateCloneRpc,
  factoryTemplateDeleteRpc,
  factoryTemplateListRpc,
  factoryTemplateProblemsRpc,
  factoryTemplateRestoreRpc,
  factoryTemplateSaveRpc,
  factoryTemplateValidateRpc,
  factoryWikiWriteRpc,
  factoryWorkspaceAdoptRpc,
  pluginReloadGuardRpc,
} from "./factory-rpc.shared";
import { readArtifactImage } from "./execution/read-artifact-image.server";
import { captureRolePromptSnapshot } from "./role-prompts/store.server";
import { applyRolePromptsToTemplate } from "./templates/role-prompts.shared";
import { assertDirectPackStartAllowed, createFactoryLaunchService } from "./factory-launch.server";
import {
  failedAutomation,
  listGitHubPullRequests,
  runAutoFactory,
  runAutoPr,
  type FactoryAutoRuntime,
} from "./factory-auto.server";
import {
  listFactoryPrProjects,
  prepareFactoryPrWorkspace,
  resolveFactoryPrProject,
} from "./factory-prepare-pr.server";
import {
  prepareAgentWorkspace,
  prepareExistingFactoryWorkspace,
  prepareFactoryWorkspace,
} from "./factory-prepare.server";
import { FactoryServiceError, wrapServiceError } from "./factory-service.server";
import { writeOpenWikiPage } from "./factory-wiki-write.server";
import {
  factoryHostReproofGetRpc,
  factoryHostReproofRpc,
  type FactoryHostReproofContext,
} from "./readiness-recovery.shared";
import { ReadinessRecoveryError } from "./readiness-recovery.server";
import {
  createFactoryRuntime,
  rpcResultFromError,
  rpcResultFromSnapshot,
} from "./factory-runtime.server";
import { catalogEntry } from "./templates/catalog.shared";
import { templateStoreForContext } from "./templates/host-store.server";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { validateFactoryTemplateForHost } from "./templates/validate-host.server";
import { validateFactoryTemplate } from "./templates/validate.shared";
import type { ProviderModelRef } from "./ids.shared";
import {
  INTERACTIVE_PROVIDER_PREFLIGHT_TIMEOUT_MS,
  loadInteractiveHostProviderCatalog,
} from "./templates/providers.server";
import { observedCatalogBindings } from "./harness/provider-quota.shared";
import { loadMachineSettings, saveMachineSettings } from "./harness/machine-instances.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "./harness/provider-capabilities.server";

const runtime = createFactoryRuntime();
export const factoryLauncher = createFactoryLaunchService({ runtime });

/** The sidebar observes only an already-attached engine; it never restores a run. */
export function observeFactorySidebarLiveState(
  factoryId: string,
  cwd: string,
  status: Parameters<typeof runtime.sidebarLiveState>[2],
) {
  return runtime.sidebarLiveState(factoryId, cwd, status);
}

export async function handleFactoryStart(
  input: ZodOutput<typeof factoryStartRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    assertDirectPackStartAllowed(input.packId);
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return rpcResultFromSnapshot(await runtime.start(input));
  } catch (error) {
    return rpcResultFromError(error);
  }
}

export async function handleFactorySnapshot(
  input: ZodOutput<typeof factorySnapshotRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return rpcResultFromSnapshot(await runtime.snapshot(input));
  } catch (error) {
    return rpcResultFromError(error);
  }
}

export async function handleFactoryWorkspaceAdopt(
  input: ZodOutput<typeof factoryWorkspaceAdoptRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return rpcResultFromSnapshot(await runtime.adoptWorkspace(input));
  } catch (error) {
    return rpcResultFromError(error);
  }
}

export async function handleFactoryHostReproofGet(
  input: ZodOutput<typeof factoryHostReproofGetRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) runtime.withHost(context.openkals);
    return await runtime.hostReproofContext(input);
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return unavailableHostReproofContext(wrapped.message);
  }
}

export async function handleFactoryHostReproof(
  input: ZodOutput<typeof factoryHostReproofRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) runtime.withHost(context.openkals);
    const result = await runtime.hostReproof(input);
    return {
      ok: true,
      code: null,
      message: null,
      ...result,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: error instanceof ReadinessRecoveryError ? error.code : wrapped.code,
      message: wrapped.message,
      snapshot: null,
      context: unavailableHostReproofContext(wrapped.message),
    };
  }
}

function unavailableHostReproofContext(message: string): FactoryHostReproofContext {
  return {
    available: false,
    reason: message,
    revision: null,
    captureDigest: null,
    startCommand: null,
    startCommandDigest: null,
    attemptedPath: null,
  };
}

export async function handleFactoryBuilderGet(
  input: ZodOutput<typeof factoryBuilderGetRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    const { diagnostic, ...result } = await runtime.builder(input);
    return {
      ok: true,
      code: diagnostic?.code ?? null,
      message: diagnostic?.message ?? null,
      ...result,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      snapshot: null,
      editable: false,
      state: null,
    };
  }
}

export async function handleFactoryBuilderSave(
  input: ZodOutput<typeof factoryBuilderSaveRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    const { diagnostic, ...result } = await runtime.saveBuilder({
      cwd: input.cwd,
      workspaceId: input.workspaceId,
      factoryId: input.factoryId,
      commandId: input.id,
      expectedRevision: input.expectedRevision,
      planFingerprint: input.state.planFingerprint,
      customEdges: input.state.customEdges,
    });
    return {
      ok: true,
      code: diagnostic?.code ?? null,
      message: diagnostic?.message ?? null,
      ...result,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      snapshot: null,
      editable: false,
      state: null,
    };
  }
}

export async function handleFactoryCommand(
  input: ZodOutput<typeof factoryCommandRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return rpcResultFromSnapshot(await runtime.command(input));
  } catch (error) {
    return rpcResultFromError(error);
  }
}

export async function handleFactoryStationControl(
  input: ZodOutput<typeof factoryStationControlRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    const result = await runtime.stationControl(input);
    return {
      ok: true,
      code: null,
      message: null,
      ...result,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    const code =
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : wrapped.code;
    return {
      ok: false,
      code,
      message: wrapped.message,
      snapshot: null,
      controls: [],
      providerOptions: [],
    };
  }
}

export async function handleFactoryStationControls(
  input: ZodOutput<typeof factoryStationControlsRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) runtime.withHost(context.openkals);
    return { ok: true, code: null, message: null, ...(await runtime.stationControls(input)) };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      snapshot: null,
      controls: [],
      providerOptions: [],
    };
  }
}

export async function handleFactoryRunHealth(
  input: ZodOutput<typeof factoryRunHealthRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) runtime.withHost(context.openkals);
    const observedAt = new Date().toISOString();
    const workspaceId =
      input.workspaceId ??
      (await runtime.executionWorkspaceId({ cwd: input.cwd, factoryId: input.factoryId }));
    const healRequestedAt = await readMedicRequest(input.cwd, input.factoryId);
    if (workspaceId) {
      const result = await runtime.stationControls({
        cwd: input.cwd,
        workspaceId,
        factoryId: input.factoryId,
      });
      return {
        ok: true,
        code: null,
        message: null,
        health: projectRunHealth({ ...result, workspaceId, healRequestedAt, observedAt }),
      };
    }
    const snapshot = await runtime.snapshot(input);
    return {
      ok: true,
      code: null,
      message: null,
      health: projectRunHealth({
        snapshot,
        controls: [],
        providerOptions: [],
        healRequestedAt,
        observedAt,
      }),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, health: null };
  }
}

export async function handleFactoryRunMedicRequest(
  input: ZodOutput<typeof factoryRunMedicRequestRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) runtime.withHost(context.openkals);
    await runtime.snapshot({
      cwd: input.cwd,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      factoryId: input.factoryId,
    });
    await requestMedicHeal(input.cwd, input.factoryId, new Date().toISOString());
    return { ok: true, code: null, message: null };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message };
  }
}

export async function handleFactoryRunMedicRecord(
  input: ZodOutput<typeof factoryRunMedicRecordRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) runtime.withHost(context.openkals);
    // Reading the run first proves the folder and run are the Factory's before Medic's line
    // is written next to them.
    await runtime.snapshot({
      cwd: input.cwd,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      factoryId: input.factoryId,
    });
    await appendMedicRecord(input.cwd, input.factoryId, input.entry);
    return { ok: true, code: null, message: null };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message };
  }
}

export async function handleFactoryPreflight(
  input: ZodOutput<typeof factoryPreflightRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    const preflight = await runtime.preflight(input);
    return {
      ok: true,
      code: null,
      message: null,
      snapshot: null,
      health: preflight.health,
      factoryIds: preflight.factoryIds,
      unboundFactories: preflight.unboundFactories,
      damagedFactories: preflight.damagedFactories,
      cleanupCandidateIds: preflight.cleanupCandidateIds,
      primaryFactoryId: preflight.primaryFactoryId,
      savedRuns: preflight.savedRuns,
      quarantinedRuns: preflight.quarantinedRuns,
      resume: preflight.resume,
    };
  } catch (error) {
    return rpcResultFromError(error);
  }
}

export async function handleFactorySavedRunsQuarantine(
  input: ZodOutput<typeof factorySavedRunsQuarantineRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return {
      ok: true,
      code: null,
      message: null,
      receipts: await runtime.cleanupSavedRuns(input),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      receipts: [],
    };
  }
}

export async function handleFactorySavedRunsRestore(
  input: ZodOutput<typeof factorySavedRunsRestoreRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return {
      ok: true,
      code: null,
      message: null,
      receipt: await runtime.restoreSavedRun(input),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      receipt: null,
    };
  }
}

export async function handleFactoryPendingTemplate(
  input: ZodOutput<typeof factoryPendingTemplateRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    const preflight = await runtime.preflight(input);
    return {
      ok: true,
      code: null,
      message: null,
      pendingPackId: preflight.pendingPackId,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, pendingPackId: null };
  }
}

export async function handleFactoryLaunch(
  input: ZodOutput<typeof factoryLaunchRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return {
      ok: false,
      code: "missing_host",
      message: "Factory needs the openKals host to launch",
      workspaceId: null,
      cwd: null,
      name: null,
      snapshot: null,
    };
  }
  return await factoryLauncher.launch(input, context.openkals);
}

export async function handleFactoryAgentOpen(
  input: ZodOutput<typeof factoryAgentOpenRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return {
      ok: false,
      code: "missing_host",
      message: "Agent needs the openKals host to open a workspace",
      workspaceId: null,
      cwd: null,
      name: null,
    };
  }
  try {
    const prepared = await prepareAgentWorkspace({
      openkals: context.openkals,
      cwd: input.cwd,
      projectId: input.projectId,
      title: input.title,
      requestId: input.requestId,
    });
    return {
      ok: true,
      code: null,
      message: null,
      workspaceId: prepared.workspaceId,
      cwd: prepared.cwd,
      name: prepared.name,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      workspaceId: null,
      cwd: null,
      name: null,
    };
  }
}

export async function handleFactoryPrepare(
  input: ZodOutput<typeof factoryPrepareRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return {
      ok: false,
      code: "missing_host",
      message: "Factory needs the openKals host to create a workspace",
      workspaceId: null,
      cwd: null,
      name: null,
    };
  }
  try {
    if (input.template) {
      const validation = validateFactoryTemplate(input.template);
      if (!validation.runnable) {
        const first = validation.issues.find((issue) => issue.severity === "error");
        throw new FactoryServiceError(
          first?.code ?? "template_not_runnable",
          first?.message ?? "This Factory template is a preview and cannot run yet.",
        );
      }
    }
    let prepared;
    if (input.template?.target === "existing_workspace") {
      if (!input.targetCwd) {
        throw new FactoryServiceError(
          "missing_execution_target",
          "Maintenance needs an existing project path.",
        );
      }
      prepared = await prepareExistingFactoryWorkspace({
        openkals: context.openkals,
        cwd: input.targetCwd,
        title: input.title,
      });
    } else if (input.prUrl || input.template?.target === "pull_request") {
      if (!input.prUrl) {
        throw new FactoryServiceError(
          "missing_execution_target",
          "This template needs a pull request URL.",
        );
      }
      prepared = await prepareFactoryPrWorkspace({
        openkals: context.openkals,
        prUrl: input.prUrl,
        title: input.title,
      });
    } else {
      prepared = await prepareFactoryWorkspace({
        openkals: context.openkals,
        title: input.title,
      });
    }
    if (input.template) {
      await writePendingFactoryTemplate(
        prepared.cwd,
        applyRolePromptsToTemplate(input.template, await captureRolePromptSnapshot(), {
          newIntake: true,
        }),
      );
    }
    return {
      ok: true,
      code: null,
      message: null,
      workspaceId: prepared.workspaceId,
      cwd: prepared.cwd,
      name: prepared.name,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      workspaceId: null,
      cwd: null,
      name: null,
    };
  }
}

export async function handleFactoryTemplateList(
  _input: ZodOutput<typeof factoryTemplateListRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    const templates = await templateStoreForContext(context)
      .list()
      .then((items) => items.map(catalogEntry));
    return { ok: true, code: null, message: null, templates };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      templates: [],
    };
  }
}

export async function handleFactoryTemplateProblems(
  _input: ZodOutput<typeof factoryTemplateProblemsRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    return {
      ok: true,
      code: null,
      message: null,
      problems: await templateStoreForContext(context).problems(),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, problems: [] };
  }
}

export async function handleFactoryTemplateRestore(
  input: ZodOutput<typeof factoryTemplateRestoreRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    const template = await templateStoreForContext(context).restoreAsCopy(input.templateId);
    return { ok: true, code: null, message: null, template };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, template: null };
  }
}

export async function handleFactoryTemplateValidate(
  input: ZodOutput<typeof factoryTemplateValidateRpc.input>,
  context?: PluginHandlerContext,
) {
  const validation = await validateFactoryTemplateForHost({
    template: input.template,
    openkals: context?.openkals,
    clientAvailableProviders: input.availableProviders,
    providerCatalogTimeoutMs: INTERACTIVE_PROVIDER_PREFLIGHT_TIMEOUT_MS,
    supportedProviderIds: context?.openkals
      ? loadProviderCapabilities().map((provider) => provider.id)
      : undefined,
  });
  return {
    ok: true,
    code: null,
    message: null,
    validation,
  };
}

export async function handleFactoryTemplateSave(
  input: ZodOutput<typeof factoryTemplateSaveRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    const template = await templateStoreForContext(context).save(input.template);
    return { ok: true, code: null, message: null, template };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, template: null };
  }
}

export async function handleFactoryTemplateClone(
  input: ZodOutput<typeof factoryTemplateCloneRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    const template = await templateStoreForContext(context).clone(input.templateId, input.name);
    return { ok: true, code: null, message: null, template };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, template: null };
  }
}

export async function handleFactoryTemplateDelete(
  input: ZodOutput<typeof factoryTemplateDeleteRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    await templateStoreForContext(context).delete(input.templateId);
    return { ok: true, code: null, message: null };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message };
  }
}

export async function handleFactoryPrProjects(
  _input: ZodOutput<typeof factoryPrProjectsRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return {
      ok: false,
      code: "missing_host",
      message: "Factory needs the openKals host to list GitHub projects",
      projects: [],
    };
  }
  try {
    return {
      ok: true,
      code: null,
      message: null,
      projects: await listFactoryPrProjects({ openkals: context.openkals }),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, projects: [] };
  }
}

export async function handleFactoryPrProjectResolve(
  input: ZodOutput<typeof factoryPrProjectResolveRpc.input>,
) {
  try {
    return {
      ok: true,
      code: null,
      message: null,
      project: await resolveFactoryPrProject(input),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, project: null };
  }
}

export async function handleFactoryPrList(input: ZodOutput<typeof factoryPrListRpc.input>) {
  try {
    const project = await resolveFactoryPrProject(input);
    const pullRequests = (await listGitHubPullRequests(project.cwd)).map((item) => ({
      number: item.number,
      title: item.title,
      url: item.url,
      isDraft: Boolean(item.isDraft),
    }));
    return { ok: true, code: null, message: null, pullRequests };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, pullRequests: [] };
  }
}

export function shutdownFactoryRuntime(): Promise<void> {
  return runtime.shutdown();
}

function autoRuntime(): FactoryAutoRuntime {
  const adapter: FactoryAutoRuntime = {
    reloadGuard: () => runtime.reloadGuard(),
    parallelCapacity: () => runtime.parallelCapacity(),
    withHost(api) {
      runtime.withHost(api);
      return adapter;
    },
    async start(input) {
      return await runtime.start(input);
    },
    async command(input) {
      return await runtime.command(input);
    },
  };
  return adapter;
}

export async function handleFactoryAutoPr(
  input: ZodOutput<typeof factoryAutoPrRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return failedAutomation("missing_host", "Factory needs the openKals host to start Auto PR");
  }
  try {
    return await runAutoPr({
      openkals: context.openkals,
      runtime: autoRuntime(),
      cwd: input.cwd,
      goal: input.goal,
      defaultMakerProvider: input.defaultMakerProvider,
      priorityPrUrls: input.priorityPrUrls,
    });
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return failedAutomation(wrapped.code, wrapped.message);
  }
}

export async function handleFactoryAutoFactory(
  input: ZodOutput<typeof factoryAutoFactoryRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return failedAutomation(
      "missing_host",
      "Factory needs the openKals host to start Auto Factory",
    );
  }
  try {
    return await runAutoFactory({
      openkals: context.openkals,
      runtime: autoRuntime(),
      cwd: input.cwd,
      goal: input.goal,
      defaultMakerProvider: input.defaultMakerProvider,
    });
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return failedAutomation(wrapped.code, wrapped.message);
  }
}

export async function handleFactorySeats(
  input: ZodOutput<typeof factorySeatsRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    const seats = await runtime.seats(input);
    return {
      ok: true,
      code: null,
      message: null,
      factoryId: input.factoryId,
      seats,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      factoryId: input.factoryId,
      seats: [],
    };
  }
}

/** Names and descriptions only: a skill's path stays on the host. */
export async function handleFactorySkillsList(
  _input: ZodOutput<typeof factorySkillsListRpc.input>,
): Promise<ZodOutput<typeof factorySkillsListRpc.output>> {
  try {
    const skills = await loadEnabledHostSkills();
    return {
      ok: true,
      skills: skills.map((skill) => ({ name: skill.name, description: skill.description })),
    };
  } catch {
    return { ok: false, skills: [] };
  }
}

export async function handleFactoryStationPlans(
  input: ZodOutput<typeof factoryStationPlansRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return {
      ok: true,
      code: null,
      message: null,
      factoryId: input.factoryId,
      plans: await runtime.stationPlans(input),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      factoryId: input.factoryId,
      plans: [],
    };
  }
}

export async function handleFactoryRun(
  input: ZodOutput<typeof factoryRunRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return rpcResultFromSnapshot(await runtime.run(input));
  } catch (error) {
    return rpcResultFromError(error);
  }
}

export async function handleFactoryPreviewStop(
  input: ZodOutput<typeof factoryPreviewStopRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    if (context?.openkals) {
      runtime.withHost(context.openkals);
    }
    return {
      ok: true,
      code: null,
      message: null,
      patch: await runtime.previewStop(input),
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, patch: null };
  }
}

export async function handleFactoryWikiWrite(input: ZodOutput<typeof factoryWikiWriteRpc.input>) {
  try {
    await writeOpenWikiPage(input);
    return { ok: true, code: null, message: null };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message };
  }
}

export async function handlePluginReloadGuard(
  _input: ZodOutput<typeof pluginReloadGuardRpc.input>,
) {
  return runtime.reloadGuard();
}

export async function handleFactoryStorageScan(
  _input: ZodOutput<typeof factoryStorageScanRpc.input>,
) {
  try {
    const scan = await runtime.storageScan(Date.now());
    return { ok: true, message: null, ...scan };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, message: wrapped.message, suggested: [], keep: [] };
  }
}

export async function handleFactoryStorageArchive(
  input: ZodOutput<typeof factoryStorageArchiveRpc.input>,
) {
  const result = await runtime.archiveStorage(input.factoryIds);
  return { ok: true, ...result };
}

export async function handleFactoryStorageDelete(
  input: ZodOutput<typeof factoryStorageDeleteRpc.input>,
) {
  const result = await runtime.deleteStorage(input.factoryIds);
  return { ok: true, ...result };
}

export async function handleFactoryStorageUsage(
  input: ZodOutput<typeof factoryStorageUsageRpc.input>,
) {
  return runtime.storageUsage(input.factoryId);
}

export function handleFactoryStorageUsageCancel(
  input: ZodOutput<typeof factoryStorageUsageCancelRpc.input>,
) {
  runtime.cancelStorageUsage(input.factoryId);
  return { ok: true };
}

export async function handleFactorySettingsGet(
  _input: ZodOutput<typeof factorySettingsGetRpc.input>,
  context?: PluginHandlerContext,
) {
  return factorySettingsResult(context, await loadMachineSettings());
}

export async function handleFactorySettingsSet(
  input: ZodOutput<typeof factorySettingsSetRpc.input>,
  context?: PluginHandlerContext,
) {
  try {
    const live = await liveFactoryBindings(context);
    const settings = await saveMachineSettings(
      {
        maxParallelInstances: input.maxParallelInstances,
        slots: input.slots ?? [],
        ...(input.agentAccess ? { agentAccess: input.agentAccess } : {}),
        ...(input.thinking ? { thinking: input.thinking } : {}),
        ...(input.accessNoticeSeen !== undefined
          ? { accessNoticeSeen: input.accessNoticeSeen }
          : {}),
      },
      { live },
    );
    return factorySettingsResult(context, settings, live);
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      settings: null,
      liveProviders: [],
      activeFactoryCount: 0,
      occupying: [],
    };
  }
}

async function factorySettingsResult(
  context: PluginHandlerContext | undefined,
  settings: Awaited<ReturnType<typeof loadMachineSettings>>,
  live?: Awaited<ReturnType<typeof liveFactoryBindings>>,
) {
  const liveProviders = live ?? (await liveFactoryBindings(context));
  if (context?.openkals) {
    runtime.withHost(context.openkals);
  }
  const occupying = await runtime.occupyingState();
  return {
    ok: true,
    code: null,
    message: null,
    settings,
    liveProviders,
    activeFactoryCount: occupying.count,
    occupying: occupying.factories.map((factory) => ({
      factoryId: factory.factoryId,
      workspaceId: factory.workspaceId,
      cwd: factory.cwd,
      status: factory.status,
      name: factory.name,
      occupiesSlot: factory.occupiesSlot,
    })),
  };
}

async function liveFactoryBindings(
  context: PluginHandlerContext | undefined,
): Promise<Array<{ provider: ProviderModelRef; independenceClass: string }>> {
  if (!context?.openkals) {
    return [];
  }
  const capabilities = loadProviderCapabilities();
  const classes = resolveProviderClasses(capabilities);
  const catalog = await loadInteractiveHostProviderCatalog(context.openkals, {
    supportedProviderIds: capabilities.map((provider) => provider.id),
  });
  Object.assign(classes, catalog.bindingClasses);
  return (observedCatalogBindings(catalog) ?? []).map((provider) => ({
    provider,
    independenceClass: bindingIndependenceClass(provider, classes) ?? "unknown",
  }));
}

export async function handleFactoryArtifactRead(
  input: ZodOutput<typeof factoryArtifactReadRpc.input>,
) {
  try {
    const shot = await readArtifactImage(input);
    return { ok: true, code: null, message: null, uri: shot.uri };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return { ok: false, code: wrapped.code, message: wrapped.message, uri: null };
  }
}

export async function handleFactoryDiagnosticsExport(
  input: ZodOutput<typeof factoryDiagnosticsExportRpc.input>,
) {
  try {
    const { collectFactoryDiagnosticsPackage } =
      await import("./factory-diagnostics-package.server");
    const result = await collectFactoryDiagnosticsPackage(input);
    return {
      ok: true,
      code: null,
      message: null,
      zipPath: result.zipPath,
      downloadPath: result.downloadPath,
      fileName: result.fileName,
      zipBase64: result.zipBase64,
      entries: result.entries,
    };
  } catch (error) {
    const wrapped = wrapServiceError(error);
    return {
      ok: false,
      code: wrapped.code,
      message: wrapped.message,
      zipPath: null,
      downloadPath: null,
      fileName: null,
      zipBase64: null,
      entries: [] as string[],
    };
  }
}
