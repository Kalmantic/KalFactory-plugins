import type { PluginHandlerContext } from "@openkals/plugin/server";
import type { output as ZodOutput } from "zod";
import { factoryLauncher } from "../factory-handlers.server";
import {
  factoryIntakeApproveRpc,
  factoryIntakeBuildNowRpc,
  factoryIntakeCaptureRpc,
  factoryIntakeExecutionStrategySelectRpc,
  factoryIntakeGetRpc,
  factoryIntakePrepareRpc,
  factoryIntakePrepareStartRpc,
  factoryIntakePrepareStatusRpc,
  factoryIntakeReviewRpc,
  factoryIntakeTemplateSelectRpc,
  factoryIntakeProviderReadinessRpc,
  factoryIntakeProviderPoolRpc,
  factoryIntakeStationEditRpc,
  factoryIntakeTeamSaveRpc,
  factoryIntakeStandardsRpc,
} from "./contracts.shared";
import { loadProviderCapabilities } from "../harness/provider-capabilities.server";
import { loadInteractiveHostProviderCatalog } from "../templates/providers.server";
import { reviewProviderFindings } from "./review-provider-findings.shared";
import { createFactoryIntakeService } from "./service.server";
import { createIntakePreparationJobs } from "./prepare-jobs.server";
import { hostTemplateStoreScope } from "../templates/host-store.server";
import { FactoryServiceError } from "../factory-service.server";

type IntakeScope = {
  intake: ReturnType<typeof createFactoryIntakeService>;
  prepareJobs: ReturnType<typeof createIntakePreparationJobs>;
};
const intakeScopes = new Map<string, IntakeScope>();

function intakeScopeFor(context: PluginHandlerContext): IntakeScope | null {
  try {
    const host = hostTemplateStoreScope(context);
    let scope = intakeScopes.get(host.home);
    if (!scope) {
      const intake = createFactoryIntakeService({
        launcher: factoryLauncher,
        templateStore: host.store,
      });
      scope = {
        intake,
        prepareJobs: createIntakePreparationJobs(intake, { ownerDigest: host.ownerDigest }),
      };
      intakeScopes.set(host.home, scope);
    }
    return scope;
  } catch (error) {
    if (error instanceof FactoryServiceError && error.code === "missing_host_home") return null;
    throw error;
  }
}

export async function handleFactoryIntakePrepareStart(
  input: ZodOutput<typeof factoryIntakePrepareStartRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals)
    return {
      ok: false as const,
      status: "missing" as const,
      result: null,
      message: "Factory needs the openKals host to prepare a brief.",
    };
  const scope = intakeScopeFor(context);
  if (!scope) return missingPreparationHost();
  return await scope.prepareJobs.start(input, context.openkals);
}

export async function handleFactoryIntakePrepareStatus(
  input: ZodOutput<typeof factoryIntakePrepareStatusRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals)
    return {
      ok: false as const,
      status: "missing" as const,
      result: null,
      message: "Factory needs the openKals host to prepare a brief.",
    };
  const scope = intakeScopeFor(context);
  if (!scope) return missingPreparationHost();
  return await scope.prepareJobs.status(input.cwd, input.requestId, context.openkals);
}

export async function handleFactoryIntakePrepare(
  input: ZodOutput<typeof factoryIntakePrepareRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.prepare(input, context.openkals);
}

export async function handleFactoryIntakeBuildNow(
  input: ZodOutput<typeof factoryIntakeBuildNowRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.buildNow(input, context.openkals);
}

export async function handleFactoryIntakeGet(
  input: ZodOutput<typeof factoryIntakeGetRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.get(input.cwd, context.openkals);
}

export async function handleFactoryIntakeCapture(
  input: ZodOutput<typeof factoryIntakeCaptureRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.capture(input, context.openkals);
}

export async function handleFactoryIntakeReview(
  input: ZodOutput<typeof factoryIntakeReviewRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.review(input.cwd, input.intakeId, context.openkals);
}

export async function handleFactoryIntakeApprove(
  input: ZodOutput<typeof factoryIntakeApproveRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return {
      ok: false,
      code: "missing_host",
      message: "Factory needs the openKals host to start",
      workspaceId: null,
      cwd: null,
      name: null,
      snapshot: null,
    };
  }
  const scope = intakeScopeFor(context);
  if (!scope) return missingLaunchHome();
  return await scope.intake.approve(input, context.openkals);
}

export async function handleFactoryIntakeProviderReadiness(
  input: ZodOutput<typeof factoryIntakeProviderReadinessRpc.input>,
  context?: PluginHandlerContext,
) {
  const empty = {
    ok: false,
    message: "Factory needs the openKals host to check providers.",
    startBlocked: false,
    fallbackProviderId: null,
    findings: [],
  };
  if (!context?.openkals) return empty;
  const scope = intakeScopeFor(context);
  if (!scope) return { ...empty, message: "Factory needs the selected host home." };
  const current = await scope.intake.get(input.cwd, context.openkals);
  const state = current.intake;
  if (!state || state.id !== input.intakeId) {
    return { ...empty, message: "Review the current brief before checking providers." };
  }
  const template =
    state.schemaVersion === 2
      ? (state.review?.template ??
        (state.templateSelection?.kind === "catalog" ? state.templateSelection.template : null))
      : state.template;
  const maker = template?.stations.find((station) => station.role === "maker");
  const choice = maker?.modelChoice ?? template?.defaultModelChoice ?? { mode: "auto" as const };
  const supported = loadProviderCapabilities().map((provider) => provider.id);
  const catalog = await loadInteractiveHostProviderCatalog(context.openkals, {
    supportedProviderIds: supported,
  });
  const result = reviewProviderFindings({
    mode: choice.mode,
    binding: "binding" in choice ? choice.binding : null,
    providers: catalog.providers,
    catalogComplete: catalog.complete,
  });
  return { ok: true, message: null, ...result };
}

export async function handleFactoryIntakeStationEdit(
  input: ZodOutput<typeof factoryIntakeStationEditRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.editStation(input, context.openkals);
}

export async function handleFactoryIntakeTeamSave(
  input: ZodOutput<typeof factoryIntakeTeamSaveRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) {
    return {
      ok: false,
      code: "missing_host",
      message: "Factory needs the openKals host to save this team.",
      template: null,
    };
  }
  const scope = intakeScopeFor(context);
  if (!scope) {
    return {
      ok: false,
      code: "missing_home",
      message: "Factory needs the selected host home to save this team.",
      template: null,
    };
  }
  return await scope.intake.saveTeam(input, context.openkals);
}

export async function handleFactoryIntakeStandards(
  input: ZodOutput<typeof factoryIntakeStandardsRpc.input>,
  context?: PluginHandlerContext,
) {
  const scope = context ? intakeScopeFor(context) : null;
  if (!scope) {
    return { ok: false, message: "Factory needs the selected host home.", links: [] };
  }
  return await scope.intake.standards(input);
}

export async function handleFactoryIntakeProviderPool(
  input: ZodOutput<typeof factoryIntakeProviderPoolRpc.input>,
  context?: PluginHandlerContext,
) {
  const empty = {
    ok: false,
    message: "Factory needs the openKals host to read the provider pool.",
    bindings: [],
    signedOutProviders: [],
  };
  if (!context?.openkals) return empty;
  const scope = intakeScopeFor(context);
  if (!scope) return { ...empty, message: "Factory needs the selected host home." };
  const current = await scope.intake.get(input.cwd, context.openkals);
  if (!current.intake || current.intake.id !== input.intakeId) {
    return { ...empty, message: "Review the current brief before reading the provider pool." };
  }
  return await scope.intake.providerPool(input, context.openkals);
}

export async function handleFactoryIntakeTemplateSelect(
  input: ZodOutput<typeof factoryIntakeTemplateSelectRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.selectTemplate(input, context.openkals);
}

export async function handleFactoryIntakeExecutionStrategySelect(
  input: ZodOutput<typeof factoryIntakeExecutionStrategySelectRpc.input>,
  context?: PluginHandlerContext,
) {
  if (!context?.openkals) return missingHost();
  const scope = intakeScopeFor(context);
  if (!scope) return missingHome();
  return await scope.intake.selectExecutionStrategy(input, context.openkals);
}

function missingPreparationHost() {
  return {
    ok: false as const,
    status: "missing" as const,
    result: null,
    message: "Factory needs the selected host home to prepare a brief.",
  };
}

function missingHome() {
  return {
    ...missingHost(),
    code: "missing_host_home",
    message: "Factory needs the selected host home to prepare a brief",
  };
}

function missingLaunchHome() {
  return {
    ok: false,
    code: "missing_host_home",
    message: "Factory needs the selected host home to start",
    workspaceId: null,
    cwd: null,
    name: null,
    snapshot: null,
  };
}

function missingHost() {
  return {
    ok: false,
    code: "missing_host",
    message: "Factory needs the openKals host to prepare a brief",
    workspaceId: null,
    cwd: null,
    name: null,
    intake: null,
  };
}
