import { withFactoryRequestAccessHandler } from "./src/factory-request-access.server";
import { SQUAD_PREVIEW_PANEL_ID, squadPreviewRpc } from "./src/squad-preview/contracts.shared";
import { CoworkerPanel } from "./src/coworkers/run-panel.client";
import { COWORKER_PANEL_ID } from "./src/coworkers/rpc.shared";
import { CoworkerSettings } from "./src/coworkers/settings.client";
import {
  agentRecoveryOwnerRpc,
  coworkerRunLaunchRpc,
  coworkerExportPlaybookRpc,
  coworkerRunGetRpc,
  coworkerRunListRpc,
  coworkerRunStopRpc,
  coworkerRunContinueRpc,
  coworkerModelsRpc,
  coworkerDocumentReadRpc,
  coworkerOriginalReadRpc,
} from "./src/coworkers/run-rpc.shared";
import {
  handleAgentRecoveryOwner,
  handleCoworkerRunLaunch,
  handleCoworkerExportPlaybook,
  handleCoworkerRunGet,
  handleCoworkerRunList,
  handleCoworkerRunStop,
  handleCoworkerRunContinue,
  handleCoworkerModels,
  handleCoworkerDocumentRead,
  handleCoworkerOriginalRead,
} from "./src/coworkers/run-handlers.server";
import {
  coworkerLibraryGetRpc,
  coworkerSaveRpc,
  coworkerDuplicateRpc,
  coworkerAssetPutRpc,
  coworkerAssetReadRpc,
} from "./src/coworkers/rpc.shared";
import {
  handleCoworkerLibraryGet,
  handleCoworkerSave,
  handleCoworkerDuplicate,
  handleCoworkerAssetPut,
  handleCoworkerAssetRead,
} from "./src/coworkers/handlers.server";
import {
  factoryRunHealthRpc,
  factoryRunMedicRecordRpc,
  factoryRunMedicRequestRpc,
} from "./src/medic/contracts.shared";
import { handleSquadPreview } from "./src/squad-preview/handler.server";
import { SquadPreviewPanel } from "./src/squad-preview/panel.client";
import type { PluginContext } from "@openkals/plugin";
import { squadHistoryReadRpc } from "./src/squad-history/contracts.shared";
import { handleSquadHistoryRead } from "./src/squad-history/handler.server";
import { FactoryReaPanel } from "./src/rea/panel.client";
import { REA_PANEL_ID } from "./src/rea/contracts.shared";
import { contributeReaHandlers } from "./src/rea/contribution.server";
import {
  factoryRolePromptsGetRpc,
  factoryRolePromptsSaveRpc,
  factoryRolePromptsResetRpc,
} from "./src/role-prompts/contracts.shared";
import {
  factoryRunPromptsGetRpc,
  factoryRunPromptsResetRpc,
  factoryRunPromptsSaveRpc,
} from "./src/run-prompts/contracts.shared";
import { getRunPrompts, resetRunPrompt, saveRunPrompt } from "./src/run-prompts/store.server";
import {
  loadRolePromptConfiguration,
  saveRolePromptProfile,
  resetRolePromptProfile,
} from "./src/role-prompts/store.server";
import { FactoryAttention } from "./src/factory-attention.client";
import { FactoryImpact } from "./src/factory-impact.client";
import { factoryImpactGetRpc } from "./src/factory-impact.shared";
import { handleFactoryImpactGet } from "./src/factory-impact.server";
import { FactoryIntakePanel } from "./src/intake/panel.client";
import { FACTORY_INTAKE_PANEL_ID } from "./src/intake/ids.shared";
import { FactoryPrWorkspacePanel, FactoryWorkspacePanel } from "./src/factory-ui.client";
import {
  handleFactoryAgentOpen,
  handleFactoryArtifactRead,
  handleFactoryDiagnosticsExport,
  handleFactoryBuilderGet,
  handleFactoryBuilderSave,
  handleFactoryAutoFactory,
  handleFactoryAutoPr,
  handleFactoryCommand,
  handleFactorySavedRunsQuarantine,
  handleFactorySavedRunsRestore,
  handleFactoryStationControl,
  handleFactoryStationControls,
  handleFactoryRunHealth,
  handleFactoryRunMedicRecord,
  handleFactoryRunMedicRequest,
  handleFactoryPendingTemplate,
  handleFactoryLaunch,
  handleFactoryPrepare,
  handleFactoryPreflight,
  handleFactoryPrList,
  handleFactoryPrProjectResolve,
  handleFactoryPrProjects,
  handleFactoryPreviewStop,
  handleFactoryRun,
  handleFactorySeats,
  handleFactoryStationPlans,
  handleFactorySkillsList,
  handleFactorySnapshot,
  handleFactoryStart,
  handleFactoryStorageArchive,
  handleFactoryStorageDelete,
  handleFactoryStorageScan,
  handleFactoryStorageUsage,
  handleFactoryStorageUsageCancel,
  handleFactorySettingsGet,
  handleFactorySettingsSet,
  observeFactorySidebarLiveState,
  handleFactoryTemplateClone,
  handleFactoryTemplateDelete,
  handleFactoryTemplateList,
  handleFactoryTemplateProblems,
  handleFactoryTemplateRestore,
  handleFactoryTemplateSave,
  handleFactoryTemplateValidate,
  handleFactoryWikiWrite,
  handleFactoryWorkspaceAdopt,
  handleFactoryHostReproof,
  handleFactoryHostReproofGet,
  handlePluginReloadGuard,
  shutdownFactoryRuntime,
} from "./src/factory-handlers.server";
import {
  factoryStationControlRpc,
  factoryStationControlsRpc,
} from "./src/factory-station-control.shared";
import {
  playbookValidateRpc,
  playbookSaveRpc,
  playbookListRpc,
  playbookGetRpc,
  playbookStartRpc,
} from "./src/playbooks-rpc.shared";
import {
  handlePlaybookValidate,
  handlePlaybookSave,
  handlePlaybookList,
  handlePlaybookGet,
  handlePlaybookStart,
} from "./src/playbooks-handlers.server";
import {
  FACTORY_PR_WORKSPACE_PANEL_ID,
  FACTORY_WORKSPACE_PANEL_ID,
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
  factorySidebarSummaryRpc,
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
} from "./src/factory-rpc.shared";
import {
  factoryIntakeApproveRpc,
  factoryIntakeBuildNowRpc,
  factoryIntakeCaptureRpc,
  factoryIntakeExecutionStrategySelectRpc,
  factoryIntakeGetRpc,
  factoryIntakePrepareRpc,
  factoryIntakePrepareStartRpc,
  factoryIntakePrepareStatusRpc,
  factoryIntakeProviderPoolRpc,
  factoryIntakeProviderReadinessRpc,
  factoryIntakeReviewRpc,
  factoryIntakeStationEditRpc,
  factoryIntakeTeamSaveRpc,
  factoryIntakeStandardsRpc,
  factoryIntakeTemplateSelectRpc,
} from "./src/intake/contracts.shared";
import {
  handleFactoryIntakeApprove,
  handleFactoryIntakeBuildNow,
  handleFactoryIntakeCapture,
  handleFactoryIntakeExecutionStrategySelect,
  handleFactoryIntakeGet,
  handleFactoryIntakePrepare,
  handleFactoryIntakePrepareStart,
  handleFactoryIntakePrepareStatus,
  handleFactoryIntakeProviderPool,
  handleFactoryIntakeProviderReadiness,
  handleFactoryIntakeReview,
  handleFactoryIntakeStationEdit,
  handleFactoryIntakeTeamSave,
  handleFactoryIntakeStandards,
  handleFactoryIntakeTemplateSelect,
} from "./src/intake/handlers.server";
import { factoryHostReproofGetRpc, factoryHostReproofRpc } from "./src/readiness-recovery.shared";
import { handleFactorySidebarSummary } from "./src/sidebar-summary.server";

export default function contribute(plugin: PluginContext) {
  plugin.handle(coworkerRunLaunchRpc, withFactoryRequestAccessHandler(handleCoworkerRunLaunch));
  plugin.handle(
    coworkerExportPlaybookRpc,
    withFactoryRequestAccessHandler(handleCoworkerExportPlaybook),
  );
  plugin.handle(coworkerRunGetRpc, withFactoryRequestAccessHandler(handleCoworkerRunGet));
  plugin.handle(coworkerRunListRpc, withFactoryRequestAccessHandler(handleCoworkerRunList));
  plugin.handle(coworkerRunStopRpc, withFactoryRequestAccessHandler(handleCoworkerRunStop));
  plugin.handle(coworkerRunContinueRpc, withFactoryRequestAccessHandler(handleCoworkerRunContinue));
  plugin.handle(coworkerModelsRpc, withFactoryRequestAccessHandler(handleCoworkerModels));
  plugin.handle(
    coworkerDocumentReadRpc,
    withFactoryRequestAccessHandler(handleCoworkerDocumentRead),
  );
  plugin.handle(
    coworkerOriginalReadRpc,
    withFactoryRequestAccessHandler(handleCoworkerOriginalRead),
  );
  plugin.handle(coworkerLibraryGetRpc, withFactoryRequestAccessHandler(handleCoworkerLibraryGet));
  plugin.handle(coworkerSaveRpc, withFactoryRequestAccessHandler(handleCoworkerSave));
  plugin.handle(coworkerDuplicateRpc, withFactoryRequestAccessHandler(handleCoworkerDuplicate));
  plugin.handle(coworkerAssetPutRpc, withFactoryRequestAccessHandler(handleCoworkerAssetPut));
  plugin.handle(coworkerAssetReadRpc, withFactoryRequestAccessHandler(handleCoworkerAssetRead));
  plugin.handle(squadHistoryReadRpc, withFactoryRequestAccessHandler(handleSquadHistoryRead));
  plugin.handle(squadPreviewRpc, withFactoryRequestAccessHandler(handleSquadPreview));
  plugin.handle(
    factoryRolePromptsGetRpc,
    withFactoryRequestAccessHandler(() => loadRolePromptConfiguration()),
  );
  plugin.handle(
    factoryRolePromptsSaveRpc,
    withFactoryRequestAccessHandler((input) => saveRolePromptProfile(input)),
  );
  plugin.handle(
    factoryRolePromptsResetRpc,
    withFactoryRequestAccessHandler((input) => resetRolePromptProfile(input)),
  );
  plugin.handle(
    factoryRunPromptsGetRpc,
    withFactoryRequestAccessHandler(() => getRunPrompts()),
  );
  plugin.handle(
    factoryRunPromptsSaveRpc,
    withFactoryRequestAccessHandler((input) => saveRunPrompt(input)),
  );
  plugin.handle(
    factoryRunPromptsResetRpc,
    withFactoryRequestAccessHandler((input) => resetRunPrompt(input)),
  );
  plugin.handle(agentRecoveryOwnerRpc, withFactoryRequestAccessHandler(handleAgentRecoveryOwner));
  plugin.handle(factoryStartRpc, withFactoryRequestAccessHandler(handleFactoryStart));
  plugin.handle(factorySettingsGetRpc, withFactoryRequestAccessHandler(handleFactorySettingsGet));
  plugin.handle(
    factorySidebarSummaryRpc,
    withFactoryRequestAccessHandler((input, context) =>
      handleFactorySidebarSummary(input, context, observeFactorySidebarLiveState),
    ),
  );
  plugin.handle(
    factoryImpactGetRpc,
    withFactoryRequestAccessHandler((input, context) =>
      handleFactoryImpactGet(input, context, observeFactorySidebarLiveState),
    ),
  );
  plugin.handle(factoryStorageScanRpc, withFactoryRequestAccessHandler(handleFactoryStorageScan));
  plugin.handle(
    factoryStorageArchiveRpc,
    withFactoryRequestAccessHandler(handleFactoryStorageArchive),
  );
  plugin.handle(
    factoryStorageDeleteRpc,
    withFactoryRequestAccessHandler(handleFactoryStorageDelete),
  );
  plugin.handle(factoryStorageUsageRpc, withFactoryRequestAccessHandler(handleFactoryStorageUsage));
  plugin.handle(
    factoryStorageUsageCancelRpc,
    withFactoryRequestAccessHandler(handleFactoryStorageUsageCancel),
  );
  plugin.handle(factorySettingsSetRpc, withFactoryRequestAccessHandler(handleFactorySettingsSet));
  plugin.handle(factoryTemplateListRpc, withFactoryRequestAccessHandler(handleFactoryTemplateList));
  plugin.handle(
    factoryTemplateProblemsRpc,
    withFactoryRequestAccessHandler(handleFactoryTemplateProblems),
  );
  plugin.handle(
    factoryTemplateRestoreRpc,
    withFactoryRequestAccessHandler(handleFactoryTemplateRestore),
  );
  plugin.handle(
    factoryTemplateValidateRpc,
    withFactoryRequestAccessHandler(handleFactoryTemplateValidate),
  );
  plugin.handle(factoryTemplateSaveRpc, withFactoryRequestAccessHandler(handleFactoryTemplateSave));
  plugin.handle(
    factoryTemplateCloneRpc,
    withFactoryRequestAccessHandler(handleFactoryTemplateClone),
  );
  plugin.handle(
    factoryTemplateDeleteRpc,
    withFactoryRequestAccessHandler(handleFactoryTemplateDelete),
  );
  plugin.handle(factorySnapshotRpc, withFactoryRequestAccessHandler(handleFactorySnapshot));
  plugin.handle(playbookValidateRpc, withFactoryRequestAccessHandler(handlePlaybookValidate));
  plugin.handle(playbookSaveRpc, withFactoryRequestAccessHandler(handlePlaybookSave));
  plugin.handle(playbookListRpc, withFactoryRequestAccessHandler(handlePlaybookList));
  plugin.handle(playbookGetRpc, withFactoryRequestAccessHandler(handlePlaybookGet));
  plugin.handle(playbookStartRpc, withFactoryRequestAccessHandler(handlePlaybookStart));
  plugin.handle(
    factoryWorkspaceAdoptRpc,
    withFactoryRequestAccessHandler(handleFactoryWorkspaceAdopt),
  );
  plugin.handle(
    factoryHostReproofGetRpc,
    withFactoryRequestAccessHandler(handleFactoryHostReproofGet),
  );
  plugin.handle(factoryHostReproofRpc, withFactoryRequestAccessHandler(handleFactoryHostReproof));
  plugin.handle(factoryBuilderGetRpc, withFactoryRequestAccessHandler(handleFactoryBuilderGet));
  plugin.handle(factoryBuilderSaveRpc, withFactoryRequestAccessHandler(handleFactoryBuilderSave));
  plugin.handle(factoryCommandRpc, withFactoryRequestAccessHandler(handleFactoryCommand));
  plugin.handle(
    factorySavedRunsQuarantineRpc,
    withFactoryRequestAccessHandler(handleFactorySavedRunsQuarantine),
  );
  plugin.handle(
    factorySavedRunsRestoreRpc,
    withFactoryRequestAccessHandler(handleFactorySavedRunsRestore),
  );
  plugin.handle(
    factoryStationControlRpc,
    withFactoryRequestAccessHandler(handleFactoryStationControl),
  );
  plugin.handle(
    factoryStationControlsRpc,
    withFactoryRequestAccessHandler(handleFactoryStationControls),
  );
  plugin.handle(factoryRunHealthRpc, withFactoryRequestAccessHandler(handleFactoryRunHealth));
  plugin.handle(
    factoryRunMedicRecordRpc,
    withFactoryRequestAccessHandler(handleFactoryRunMedicRecord),
  );
  plugin.handle(
    factoryRunMedicRequestRpc,
    withFactoryRequestAccessHandler(handleFactoryRunMedicRequest),
  );
  plugin.handle(factoryPreflightRpc, withFactoryRequestAccessHandler(handleFactoryPreflight));
  plugin.handle(
    factoryPendingTemplateRpc,
    withFactoryRequestAccessHandler(handleFactoryPendingTemplate),
  );
  plugin.handle(factoryLaunchRpc, withFactoryRequestAccessHandler(handleFactoryLaunch));
  plugin.handle(
    factoryIntakePrepareRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakePrepare),
  );
  plugin.handle(
    factoryIntakePrepareStartRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakePrepareStart),
  );
  plugin.handle(
    factoryIntakePrepareStatusRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakePrepareStatus),
  );
  plugin.handle(
    factoryIntakeBuildNowRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeBuildNow),
  );
  plugin.handle(factoryIntakeGetRpc, withFactoryRequestAccessHandler(handleFactoryIntakeGet));
  plugin.handle(
    factoryIntakeCaptureRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeCapture),
  );
  plugin.handle(
    factoryIntakeExecutionStrategySelectRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeExecutionStrategySelect),
  );
  plugin.handle(factoryIntakeReviewRpc, withFactoryRequestAccessHandler(handleFactoryIntakeReview));
  plugin.handle(
    factoryIntakeProviderReadinessRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeProviderReadiness),
  );
  plugin.handle(
    factoryIntakeProviderPoolRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeProviderPool),
  );
  plugin.handle(
    factoryIntakeStationEditRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeStationEdit),
  );
  plugin.handle(
    factoryIntakeTeamSaveRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeTeamSave),
  );
  plugin.handle(
    factoryIntakeStandardsRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeStandards),
  );
  plugin.handle(
    factoryIntakeTemplateSelectRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeTemplateSelect),
  );
  plugin.handle(
    factoryIntakeApproveRpc,
    withFactoryRequestAccessHandler(handleFactoryIntakeApprove),
  );
  plugin.handle(factoryPrepareRpc, withFactoryRequestAccessHandler(handleFactoryPrepare));
  plugin.handle(factoryAgentOpenRpc, withFactoryRequestAccessHandler(handleFactoryAgentOpen));
  plugin.handle(factoryPrProjectsRpc, withFactoryRequestAccessHandler(handleFactoryPrProjects));
  plugin.handle(factoryPrListRpc, withFactoryRequestAccessHandler(handleFactoryPrList));
  plugin.handle(
    factoryPrProjectResolveRpc,
    withFactoryRequestAccessHandler(handleFactoryPrProjectResolve),
  );
  plugin.handle(factoryAutoPrRpc, withFactoryRequestAccessHandler(handleFactoryAutoPr));
  plugin.handle(factoryAutoFactoryRpc, withFactoryRequestAccessHandler(handleFactoryAutoFactory));
  plugin.handle(factorySeatsRpc, withFactoryRequestAccessHandler(handleFactorySeats));
  plugin.handle(factoryStationPlansRpc, withFactoryRequestAccessHandler(handleFactoryStationPlans));
  plugin.handle(factorySkillsListRpc, withFactoryRequestAccessHandler(handleFactorySkillsList));
  plugin.handle(factoryRunRpc, withFactoryRequestAccessHandler(handleFactoryRun));
  plugin.handle(factoryPreviewStopRpc, withFactoryRequestAccessHandler(handleFactoryPreviewStop));
  plugin.handle(factoryWikiWriteRpc, withFactoryRequestAccessHandler(handleFactoryWikiWrite));
  plugin.handle(factoryArtifactReadRpc, withFactoryRequestAccessHandler(handleFactoryArtifactRead));
  plugin.handle(
    factoryDiagnosticsExportRpc,
    withFactoryRequestAccessHandler(handleFactoryDiagnosticsExport),
  );
  plugin.handle(pluginReloadGuardRpc, withFactoryRequestAccessHandler(handlePluginReloadGuard));
  plugin.addWorkspacePanel({
    id: COWORKER_PANEL_ID,
    title: "AI CoWorker",
    icon: "Users",
    context: "workspace",
    Component: CoworkerPanel,
  });
  plugin.addCommandCenterItem({
    id: "ai-coworker",
    title: "AI CoWorker",
    icon: "Users",
    context: "workspace",
    keywords: ["coworker", "document", "checklist"],
    onSelect({ openPanel }) {
      openPanel(COWORKER_PANEL_ID);
    },
  });
  plugin.addSurface("coworkers-settings", CoworkerSettings, { title: "AI CoWorkers" });
  plugin.addSurface("attention", FactoryAttention);
  plugin.addSurface("impact", FactoryImpact);
  plugin.addWorkspacePanel({
    id: FACTORY_INTAKE_PANEL_ID,
    title: "Plan Factory",
    icon: "MessageSquare",
    context: "workspace",
    Component: FactoryIntakePanel,
  });
  plugin.addWorkspacePanel({
    id: SQUAD_PREVIEW_PANEL_ID,
    title: "Saved Squad",
    icon: "Users",
    context: "workspace",
    Component: SquadPreviewPanel,
  });
  plugin.addWorkspacePanel({
    id: REA_PANEL_ID,
    title: "REA",
    icon: "ScanSearch",
    context: "workspace",
    Component: FactoryReaPanel,
  });
  plugin.addCommandCenterItem({
    id: "rea",
    title: "REA static analysis",
    icon: "ScanSearch",
    context: "workspace",
    keywords: ["reverse", "engineering", "static", "analysis"],
    onSelect({ openPanel }) {
      openPanel(REA_PANEL_ID);
    },
  });
  plugin.addWorkspacePanel({
    id: FACTORY_WORKSPACE_PANEL_ID,
    title: "Agent Squad",
    icon: "Factory",
    context: "workspace",
    Component: FactoryWorkspacePanel,
  });
  plugin.addWorkspacePanel({
    id: FACTORY_PR_WORKSPACE_PANEL_ID,
    title: "Work a PR",
    icon: "Factory",
    context: "workspace",
    Component: FactoryPrWorkspacePanel,
  });
  plugin.addCommandCenterItem({
    id: "new-pr",
    title: "New PR",
    icon: "Plus",
    keywords: ["pull", "request", "pr", "github"],
    context: "global",
    onSelect({ openSurface }) {
      openSurface("pr");
    },
  });
  plugin.addCommandCenterItem({
    id: "new-factory",
    title: "New Factory",
    icon: "Plus",
    keywords: ["factory", "greenfield", "git"],
    context: "global",
    onSelect({ openSurface }) {
      openSurface("floor");
    },
  });
  plugin.addCommandCenterItem({
    id: "agent",
    title: "Agent",
    icon: "Plus",
    keywords: ["agent", "folder", "open", "workspace"],
    context: "global",
    onSelect({ openSurface }) {
      openSurface("agent");
    },
  });
  plugin.addCommandCenterItem({
    id: "open-factory",
    title: "Open Factory",
    icon: "Factory",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel(FACTORY_WORKSPACE_PANEL_ID);
    },
  });
  plugin.addCommandCenterItem({
    id: "work-pr",
    title: "Work a PR",
    icon: "Factory",
    keywords: ["pull", "request", "pr", "factory"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel(FACTORY_PR_WORKSPACE_PANEL_ID);
    },
  });
  // The shared entry point is evaluated once by the server process and once by
  // the app. The compiler removes server imports from the app bundle, so only
  // the server contribution may close the Factory runtime.
  if (!("handle" in plugin)) return () => undefined;
  const disposeRea = contributeReaHandlers(plugin);
  let shutdown: Promise<void> | undefined;
  // Both original cleanup promises are retained even if either one rejects.
  return () => {
    if (shutdown) return shutdown;
    const rea = Promise.resolve().then(() => disposeRea());
    void rea.catch(() => undefined);
    const factory = Promise.resolve().then(() => shutdownFactoryRuntime());
    void factory.catch(() => undefined);
    shutdown = Promise.allSettled([rea, factory]).then((results) => {
      if (results.some((result) => result.status === "rejected"))
        throw Error("factory_plugin_cleanup_incomplete");
    });
    void shutdown.catch(() => undefined);
    return shutdown;
  };
}
