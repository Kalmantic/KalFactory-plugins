declare module "@openkals/client" {
  export interface openKalsAgentHandle {
    readonly id: string;
    getFactorySessionGoal?(): Promise<
      import("./src/engine/managed-pi-attempt.shared").ManagedPiGoalState
    >;
    transitionFactorySessionGoal?(
      input: Parameters<
        NonNullable<
          import("./src/execution/agent-host.shared").HostedAgent["managedPi"]
        >["transitionGoal"]
      >[0],
    ): Promise<import("./src/engine/managed-pi-attempt.shared").ManagedPiGoalState>;
    startFactoryGoalTurn?(
      input: Parameters<
        NonNullable<
          import("./src/execution/agent-host.shared").HostedAgent["managedPi"]
        >["startTurn"]
      >[0],
    ): Promise<{ turnId: string }>;
    stopFactoryGoalTurn?(
      input: Parameters<
        NonNullable<
          import("./src/execution/agent-host.shared").HostedAgent["managedPi"]
        >["stopTurn"]
      >[0],
    ): Promise<{ status: "settled" | "refused" | "not_running" }>;
    waitFactoryGoalTurn?(
      input: Parameters<
        NonNullable<
          import("./src/execution/agent-host.shared").HostedAgent["managedPi"]
        >["waitTurn"]
      >[0],
    ): ReturnType<
      NonNullable<import("./src/execution/agent-host.shared").HostedAgent["managedPi"]>["waitTurn"]
    >;
    readonly timeline?: {
      /** Stream events for this agent; hosts before the plugin client stream lack it. */
      subscribe?(handler: (event: unknown) => void): () => void;
      refetch(options?: {
        direction?: "tail" | "before" | "after";
        projection?: "canonical" | "projected";
        limit?: number;
      }): Promise<{
        agentId: string;
        agent?: openKalsAgentSnapshot | null;
        entries: Array<{
          seqStart: number;
          seqEnd: number;
          timestamp: string;
          item: { type: string; text?: unknown };
        }>;
        hasOlder: boolean;
        gap: boolean;
        error: string | null;
      }>;
    };
    send(
      text: string,
      options?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentSendOptions,
    ): Promise<void>;
    waitForFinish(timeoutMs?: number): Promise<{
      status: "idle" | "error" | "permission" | "timeout";
      error: string | null;
      lastMessage: string | null;
      canceledTurnId?: string;
    }>;
    cancel(): Promise<void>;
    archive(): Promise<{ archivedAt: string }>;
    recoverQuota?(input: {
      expectedMessageId: string;
    }): Promise<
      import("../Software-Factory-Core/packages/protocol/src/messages").AgentOwnerRecoverQuotaResult
    >;
    inspectRecoveryHandoff?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentHandle["inspectRecoveryHandoff"];
    inspectRecoveryTurnResult?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentHandle["inspectRecoveryTurnResult"];
    inspectRetainedRecoveryTurn?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentHandle["inspectRetainedRecoveryTurn"];
    inspectRecoveryGoalSettlement?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentHandle["inspectRecoveryGoalSettlement"];
    completeRecoveryGoal?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentHandle["completeRecoveryGoal"];
    reconcileRecoveryResult?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentHandle["reconcileRecoveryResult"];
    retire?(input: {
      expectedMessageId: string;
      expectedProvider: string;
      expectedModel: string;
    }): Promise<
      { kind: "retired"; archivedAt: string } | { kind: "changed" } | { kind: "unconfirmed" }
    >;
    refresh(): Promise<{ agent: openKalsAgentSnapshot } | null>;
    current(): openKalsAgentSnapshot | null;
  }

  export interface openKalsAgentSnapshot {
    id: string;
    workspaceId?: string | null;
    status: "initializing" | "idle" | "running" | "error" | "closed";
    labels?: Record<string, string>;
    provider?: string;
    model?: string | null;
    title?: string | null;
    attentionReason?: "finished" | "error" | "permission" | null;
    lastError?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgent["lastError"];
    persistence?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgent["persistence"];
    archivedAt?: string | null;
    providerUnavailable?: boolean;
    cwd?: string | null;
  }

  export interface openKalsWorkspaceHandle {
    readonly id: string;
    readonly directory: string | null;
    readonly agents: {
      create(options: {
        config: {
          provider: string;
          modeId?: string;
          thinkingOptionId?: string;
          featureValues?: Record<string, unknown>;
          options?: {
            permission?: "ask" | "allow" | "deny";
            factoryManagedGoalContext?: boolean;
            factorySessionGoal?: import("./src/execution/agent-host.shared").FactorySessionGoal;
            factorySessionAttempt?: { version: 1; attemptId: string };
          };
          systemPrompt?: string;
        };
        parent?: string;
        title?: string;
        labels?: Record<string, string>;
        openkalsTools?: "all" | "none";
        outputSchema?: Record<string, unknown>;
        autoArchive?: boolean;
      }): Promise<openKalsAgentHandle>;
    };
    refresh(): Promise<{
      id: string;
      workspaceDirectory?: string | null;
    } | null>;
  }

  export interface openKalsProviderModel {
    id: string;
    aliases?: string[];
    isDefault?: boolean;
    isSelectable?: boolean;
    thinkingOptions?: Array<{ id: string }>;
  }

  export type openKalsProviderSnapshot =
    | {
        entries: Array<{
          provider: string;
          status: "ready" | "loading" | "error" | "unavailable";
          enabled?: boolean;
          models?: openKalsProviderModel[];
        }>;
      }
    | {
        providers: Array<{
          id: string;
          ready?: boolean;
          enabled?: boolean;
          models?: openKalsProviderModel[];
        }>;
      };

  export interface openKalsApi {
    readonly workspaces: {
      ref?(workspace: string): openKalsWorkspaceHandle;
      create(options: {
        requestId?: import("../Software-Factory-Core/packages/client/src/index").openKalsWorkspaceCreateOptions["requestId"];
        title?: string;
        source:
          | { kind: "directory"; path: string }
          | {
              kind: "worktree";
              cwd: string;
              projectId?: string;
              action?: "branch-off" | "checkout";
              checkoutSource?: {
                kind: "change_request";
                forge?: string;
                number: number;
                projectPath?: string;
              };
              githubPrNumber?: number;
              worktreeSlug?: string;
            };
      }): Promise<{ id: string; directory?: string | null }>;
      list(options?: { page?: { limit?: number; cursor?: string } }): Promise<{
        entries: Array<{
          id: string;
          projectId?: string;
          projectRootPath?: string;
          workspaceDirectory?: string;
          directory?: string | null;
          workspaceKind?: "directory" | "local_checkout" | "checkout" | "worktree";
          status?: string;
          archivingAt?: string | null;
        }>;
        pageInfo?: { hasMore: boolean; nextCursor: string | null };
      }>;
    };
    readonly agents: {
      supportsFactoryPiGoals?(): Promise<boolean>;
      supportsFactoryNativeCodexGoals?(): boolean;
      supportsFactoryCodexDeferredGoals?(): boolean;
      assertPromptOutputSchemaSupport?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentActions["assertPromptOutputSchemaSupport"];
      create(options: {
        prompt?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentCreateOptions["prompt"];
        clientMessageId?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentCreateOptions["clientMessageId"];
        requestId?: import("../Software-Factory-Core/packages/client/src/index").openKalsAgentCreateOptions["requestId"];
        config: {
          provider: string;
          modeId?: string;
          thinkingOptionId?: string;
          featureValues?: Record<string, unknown>;
          options?: {
            permission?: "ask" | "allow" | "deny";
            factoryManagedGoalContext?: boolean;
            factorySessionGoal?: import("./src/execution/agent-host.shared").FactorySessionGoal;
            factorySessionAttempt?: { version: 1; attemptId: string };
          };
          systemPrompt?: string;
        };
        cwd: string;
        workspaceId?: string;
        parent?: string;
        title?: string;
        labels?: Record<string, string>;
        openkalsTools?: "all" | "none";
        outputSchema?: Record<string, unknown>;
        autoArchive?: boolean;
      }): Promise<openKalsAgentHandle>;
      ref(id: string): openKalsAgentHandle;
      list(options?: {
        /** Legacy local declaration only; host SDK ignores cwd. Do not use for new reads. */
        cwd?: string;
        filter?: { includeArchived?: boolean; labels?: Record<string, string> };
        page?: { limit: number; cursor?: string };
      }): Promise<{
        entries: Array<{ agent: openKalsAgentSnapshot }>;
        pageInfo?: { hasMore: boolean; nextCursor: string | null };
      }>;
      listHistory?(options: {
        filter?: { includeArchived?: boolean; labels?: Record<string, string> };
        page?: { limit: number; cursor?: string };
      }): Promise<{
        entries: Array<{ agent: openKalsAgentSnapshot }>;
        pageInfo: { hasMore: boolean; nextCursor: string | null };
      }>;
    };
    readonly providers: {
      listModes(
        provider: string,
        options?: { cwd?: string },
      ): Promise<{
        modes?: Array<{ id: string; name?: string; label?: string }>;
        error?: string | null;
      }>;
      listModels?(
        provider: string,
        options?: { cwd?: string },
      ): Promise<{
        models?: openKalsProviderModel[];
        error?: string | null;
      }>;
      snapshot(options?: { cwd?: string }): Promise<openKalsProviderSnapshot>;
      waitForReady?(options?: {
        cwd?: string;
        timeoutMs?: number;
      }): Promise<openKalsProviderSnapshot>;
      listUsage?(options?: { requestId?: string }): Promise<{
        fetchedAt: string;
        providers: Array<{
          providerId: string;
          displayName: string;
          status: "available" | "unavailable" | "error";
          windows?: Array<{ remainingPct?: number | null; usedPct?: number | null }>;
          balances?: Array<{ remaining?: number | null }>;
        }>;
      }>;
    };
  }
}

declare module "@openkals/plugin/server" {
  export const evaluateRecordedResultAcceptance: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-constraints.js").evaluateRecordedResultAcceptance;
  export const evaluateRecoveryAdmission: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-constraints.js").evaluateRecoveryAdmission;
  export const recoveryConstraintMessages: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-constraints.js").recoveryConstraintMessages;
  export type RecoveryConstraints =
    import("./node_modules/@openkals/plugin/dist/agent-recovery-constraints.js").RecoveryConstraints;

  export const recoveryFailureKind: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-signals.js").recoveryFailureKind;
  export const hasRecoveryModelAccess: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-access.js").hasRecoveryModelAccess;
  export const AGENT_RECOVERY_OWNER_LABELS: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").AGENT_RECOVERY_OWNER_LABELS;
  export const RecoveryConstraintsSchema: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-constraints.js").RecoveryConstraintsSchema;
  export const AGENT_RECOVERY_OWNER_RPC: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").AGENT_RECOVERY_OWNER_RPC;
  // These legacy ambient modules shadow installed SDK exports. Refer to the
  // canonical declarations rather than copying the recovery contract here.
  export type FactoryRecoverySourceControl =
    import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").FactoryRecoverySourceControl;
  export type FactoryRecoverySourceRetirement =
    import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").FactoryRecoverySourceRetirement;
  export const FactoryRecoverySourceControlSchema: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").FactoryRecoverySourceControlSchema;
  export const FactoryRecoverySourceRetirementSchema: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").FactoryRecoverySourceRetirementSchema;
  export type AgentRecoveryOwnerRequest =
    import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").AgentRecoveryOwnerRequest;
  export type AgentRecoveryOwnerReply =
    import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").AgentRecoveryOwnerReply;
  export const AgentRecoveryOwnerRequestSchema: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").AgentRecoveryOwnerRequestSchema;
  export const AgentRecoveryOwnerReplySchema: typeof import("./node_modules/@openkals/plugin/dist/agent-recovery-owner.js").AgentRecoveryOwnerReplySchema;
  import type { openKalsApi } from "@openkals/client";
  import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";

  export interface PluginRpcContract<
    InputSchema extends ZodType = ZodType,
    OutputSchema extends ZodType = ZodType,
  > {
    name: string;
    access?: "read" | "steer";
    input: InputSchema;
    output: OutputSchema;
  }

  export interface PluginAttachmentItem {
    id: string;
    identifier: string;
    title: string;
    subtitle?: string;
    url: string;
    text: string;
    resourceType: string;
  }

  export interface PluginAttachmentSearchPayload {
    items: PluginAttachmentItem[];
  }

  export interface PluginAttachmentSourceContribution {
    id: string;
    title: string;
    icon: string;
    pickerTitle: string;
    searchPlaceholder: string;
    search: PluginRpcContract;
  }

  /** Packaged location hint, not independently verified runtime authority. */
  export interface PluginPackagedRuntimeLocation {
    readonly resourcesPath: string;
    readonly nodeExecPath: string;
  }
  export interface PluginTrustedHostContext {
    readonly serverId: string;
    /** Connected daemon state directory (OPENKALS_HOME), not OS user home. */
    readonly home: string;
    readonly pluginId: string;
    readonly installationId: string;
    readonly packagedRuntime: Readonly<PluginPackagedRuntimeLocation> | null;
  }
  export interface PluginRpcCaller {
    readonly sessionId: string;
    readonly clientId: string;
    readonly identity: Readonly<{
      uid: string;
      email: string | null;
      emailVerified: boolean;
    }> | null;
    readonly isOwner: boolean;
    readonly canSteer: boolean;
  }
  export interface PluginHandlerContext {
    openkals: openKalsApi;
    readonly host?: Readonly<PluginTrustedHostContext>;
    /** COMPAT(pluginRpcCaller): absent before host v2.6.24. */
    readonly caller?: Readonly<PluginRpcCaller> | null;
  }

  export function defineRpc<InputSchema extends ZodType, OutputSchema extends ZodType>(definition: {
    name: string;
    access?: "read" | "steer";
    input: InputSchema;
    output: OutputSchema;
  }): PluginRpcContract<InputSchema, OutputSchema>;

  export function defineAttachmentSource<Definition extends PluginAttachmentSourceContribution>(
    definition: Definition,
  ): Definition;

  export const PluginAttachmentItemSchema: import("zod").ZodType<PluginAttachmentItem>;
  export const PluginAttachmentSearchPayloadSchema: import("zod").ZodType<PluginAttachmentSearchPayload>;
}

declare module "@openkals/plugin" {
  import type { ComponentType } from "react";
  import type { openKalsApi } from "@openkals/client";
  import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
  import type {
    PluginAttachmentSourceContribution,
    PluginHandlerContext,
    PluginRpcContract,
  } from "@openkals/plugin/server";

  export {
    PluginAttachmentItemSchema,
    PluginAttachmentSearchPayloadSchema,
    defineAttachmentSource,
    defineRpc,
    type PluginAttachmentItem,
    type PluginAttachmentSearchPayload,
    type PluginAttachmentSourceContribution,
    type PluginHandlerContext,
    type PluginRpcCaller,
    type PluginTrustedHostContext,
    type PluginPackagedRuntimeLocation,
    type PluginRpcContract,
  } from "@openkals/plugin/server";

  export interface PluginTheme {
    readonly colors: {
      readonly surface0: string;
      readonly surface1: string;
      readonly border: string;
      readonly foreground: string;
      readonly foregroundMuted: string;
      readonly accent: string;
      readonly accentForeground: string;
      readonly statusDanger: string;
      readonly statusSuccess: string;
      readonly statusWarning?: string;
      readonly statusOnDarkSuccess?: string;
      readonly statusOnDarkWarning?: string;
      readonly statusOnDarkDanger?: string;
      readonly surface2?: string;
      readonly foregroundCaption?: string;
      readonly sendbackText?: string;
      readonly sendbackFill?: string;
    };
    readonly typography?: {
      readonly uiFamily: string;
      readonly dataFamily: string;
      readonly displayFamily: string;
      readonly baseSize: number;
    };
  }

  export interface PluginProjectSelection {
    readonly projectId: string;
    readonly rootPath: string;
    readonly displayName: string;
    readonly projectKind: "git" | "non_git" | "directory";
  }

  export interface PluginPickProjectOptions {
    method: "folder" | "github" | "new";
    suggestedName?: string;
  }

  export interface PluginAgentConversationDocument {
    readonly fileName: string;
    readonly sourcePath: string;
  }

  export interface PluginAgentConversationBeforeSubmitInput {
    readonly text: string;
    readonly documents: readonly PluginAgentConversationDocument[];
  }

  export interface PluginAgentConversationProps {
    readonly agentId: string;
    readonly beforeSubmit?: (input: PluginAgentConversationBeforeSubmitInput) => Promise<void>;
    readonly onInputStateChange?: (input: {
      readonly queuedMessageCount: number;
      readonly isSending: boolean;
    }) => void;
    readonly onSubmitResult?: (result: "queued" | "submitted" | "failed") => void;
  }

  export type PluginDocument =
    import("../Software-Factory-Core/packages/plugin/src/contracts").PluginDocument;
  export interface PluginHost {
    setPanelContext?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["setPanelContext"];
    supportsCoworkerRuns?: boolean;
    IconButton?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["IconButton"];
    copyWorkspacePanelLink?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["copyWorkspacePanelLink"];
    openPairPicker?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["openPairPicker"];
    DocumentPreview?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["DocumentPreview"];
    downloadDocument?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["downloadDocument"];
    copyWorkspaceFileLink?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["copyWorkspaceFileLink"];

    readonly InstructionEditor?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["InstructionEditor"];
    pickDocuments?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["pickDocuments"];
    setBeforeLeave?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["setBeforeLeave"];
    readonly id: string;
    readonly label: string;
    readonly supportsAgentConversation?: boolean;
    /** Host-owned composers inside plugin panels stay neutral so the plugin may own one accent CTA. */
    readonly supportsPluginPanelPrimaryAction?: boolean;
    readonly AgentConversation?: ComponentType<PluginAgentConversationProps>;
    readonly AgentPermissions?: import("../Software-Factory-Core/packages/plugin/src/contracts").PluginHost["AgentPermissions"];
    /** Analysis is scoped by the host to the selected workspace repository. */
    readonly repoInsights?: {
      start(input?: { refresh?: boolean }): Promise<PluginRepoInsightsResult>;
      status(): Promise<PluginRepoInsightsResult>;
    };
    openWorkspace(workspaceId: string, panelId?: string, panelContext?: PluginPanelContext): void;
    openAgent(agentId: string, options?: { pin?: boolean }): void;
    pickProject?(options: PluginPickProjectOptions): Promise<PluginProjectSelection | null>;
    listProjects?(): Promise<readonly PluginProjectSelection[]>;
    readLaunchProviderDefault?(
      context: "factory_planning" | "factory_station",
    ): Promise<string | null>;
    openProviderSetup?(providerId: string | null): void;
    reportUsage(event: { name: string; properties?: Readonly<Record<string, string>> }): void;
  }

  export interface PluginRepoInsightsAnalysis {
    readonly version: 1;
    readonly totalFindings: number;
    readonly totalReadinessChecks: number;
    readonly warningCount: number;
    readonly warnings: readonly {
      readonly source: "claude" | "codex" | "cursor" | null;
      readonly kind: "unavailable" | "truncated" | "unreadable" | "analysis";
      readonly count: number;
    }[];
    readonly sourceSessions: readonly {
      readonly source: "claude" | "codex" | "cursor";
      readonly sessions: number;
    }[];
  }

  export interface PluginRepoInsightsFindingCost {
    readonly occurrences: number;
    readonly sessions: number;
    readonly wastedMs: number;
  }

  export interface PluginRepoInsightsResult {
    state: "pending" | "ready" | "error";
    generatedAt: number | null;
    coverage: {
      sessions: number;
      scannedRepo: boolean;
      sources: string[];
      caveat: string;
    } | null;
    readiness: {
      score: number;
      checks: { label: string; pass: boolean; note: string }[];
    } | null;
    findings: {
      ruleId: string;
      lens: string;
      severity: string;
      title: string;
      recommendation: string;
      costLabel: string;
      readonly detail?: string;
      readonly impact?: string;
      readonly disclaimer?: string | null;
      readonly cost?: PluginRepoInsightsFindingCost;
      readonly lastSeen?: number | null;
    }[];
    readonly analysis?: PluginRepoInsightsAnalysis;
    error: string | null;
  }

  export interface PluginHostProps {
    theme: PluginTheme;
    host: PluginHost;
    layout: { compact: boolean; platform: "ios" | "android" | "web" };
  }

  export interface PluginSurfaceProps extends PluginHostProps {}

  export interface PluginWorkspaceSnapshot {
    readonly id: string;
    readonly projectId: string;
    readonly projectDisplayName: string;
    readonly projectRootPath: string;
    readonly directory: string;
    readonly projectKind: "git" | "non_git" | "directory";
    readonly kind: "directory" | "local_checkout" | "checkout" | "worktree";
    readonly name: string;
    readonly title: string | null;
    readonly status: "needs_input" | "failed" | "running" | "attention" | "done";
    readonly statusEnteredAt: string | null;
    readonly archivingAt: string | null;
    readonly diffStat: { readonly additions: number; readonly deletions: number } | null;
  }

  export interface PluginAgentSnapshot {
    readonly id: string;
    readonly workspaceId: string;
    readonly provider: string;
    readonly status: "initializing" | "idle" | "running" | "error" | "closed";
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly lastActivityAt: string;
    readonly title: string | null;
    readonly cwd: string;
    readonly model: string | null;
    readonly currentModeId: string | null;
    readonly thinkingOptionId: string | null;
    readonly requiresAttention: boolean;
    readonly attentionReason: "finished" | "error" | "permission" | null;
    readonly parentAgentId: string | null;
    readonly labels: Readonly<Record<string, string>>;
  }

  export interface PluginWorkspacePanelProps extends PluginHostProps {
    readonly active?: boolean;
    context: "workspace";
    workspaceId: string;
    panelContext?: PluginPanelContext;
  }

  export type PluginPanelContext =
    | null
    | boolean
    | number
    | string
    | PluginPanelContext[]
    | { [key: string]: PluginPanelContext };

  export interface PluginAgentPanelProps extends PluginHostProps {
    context: "agent";
    workspaceId: string;
    agentId: string;
  }

  export type PluginWorkspacePanelContribution =
    | {
        id: string;
        title: string;
        icon: string;
        context: "workspace";
        Component: ComponentType<PluginWorkspacePanelProps>;
      }
    | {
        id: string;
        title: string;
        icon: string;
        context: "agent";
        Component: ComponentType<PluginAgentPanelProps>;
      };

  export interface PluginSidebarContribution {
    id: string;
    title: string;
    icon: string;
    surface: string;
  }

  export interface PluginSurfaceContribution {
    id: string;
    Component: ComponentType<PluginSurfaceProps>;
  }

  export interface PluginCommandCapabilities {
    openkals: openKalsApi;
    rpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
      contract: PluginRpcContract<InputSchema, OutputSchema>,
      input: ZodInput<InputSchema>,
    ): Promise<ZodOutput<OutputSchema>>;
    openSurface(id: string): void;
    openWorkspace(workspaceId: string, panelId?: string, panelContext?: PluginPanelContext): void;
  }

  export interface PluginGlobalCommandContext extends PluginCommandCapabilities {
    context: "global";
  }

  export interface PluginWorkspaceCommandContext extends PluginCommandCapabilities {
    context: "workspace";
    workspace: PluginWorkspaceSnapshot;
    openPanel(id: string): void;
  }

  export interface PluginAgentCommandContext extends PluginCommandCapabilities {
    context: "agent";
    workspace: PluginWorkspaceSnapshot;
    agent: PluginAgentSnapshot;
    openPanel(id: string): void;
  }

  export type PluginCommandCenterItemContribution =
    | {
        id: string;
        title: string;
        icon: string;
        keywords?: readonly string[];
        context: "global";
        onSelect(context: PluginGlobalCommandContext): void | Promise<void>;
      }
    | {
        id: string;
        title: string;
        icon: string;
        keywords?: readonly string[];
        context: "workspace";
        onSelect(context: PluginWorkspaceCommandContext): void | Promise<void>;
      }
    | {
        id: string;
        title: string;
        icon: string;
        keywords?: readonly string[];
        context: "agent";
        onSelect(context: PluginAgentCommandContext): void | Promise<void>;
      };

  export interface PluginContext {
    handle<InputSchema extends ZodType, OutputSchema extends ZodType>(
      contract: PluginRpcContract<InputSchema, OutputSchema>,
      handler: (
        input: ZodOutput<InputSchema>,
        context: PluginHandlerContext,
      ) => ZodInput<OutputSchema> | Promise<ZodInput<OutputSchema>>,
    ): void;
    addSurface(
      id: string,
      Component: ComponentType<PluginSurfaceProps>,
      options?: { title?: string },
    ): void;
    addSidebarItem(contribution: PluginSidebarContribution): void;
    addWorkspacePanel(contribution: PluginWorkspacePanelContribution): void;
    addCommandCenterItem(contribution: PluginCommandCenterItemContribution): void;
    addAttachmentSource(contribution: PluginAttachmentSourceContribution): void;
  }

  export type PluginCleanup = () => void | Promise<void>;
  export type PluginContribution = (plugin: PluginContext) => PluginCleanup;

  export function useRpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
  ): (input: ZodInput<InputSchema>) => Promise<ZodOutput<OutputSchema>>;

  export function useopenKals(): openKalsApi;

  export function useWorkspace<Selection>(
    workspaceId: string,
    selector: (workspace: PluginWorkspaceSnapshot) => Selection,
  ): Selection | null;

  export function useAgent<Selection>(
    agentId: string,
    selector: (agent: PluginAgentSnapshot) => Selection,
  ): Selection | null;

  export interface FactoryFloorStartComposerSlot {
    value: string;
    disabled: boolean;
    isSubmitLoading?: boolean;
    onChangeText: (value: string) => void;
    onSubmit: (input?: {
      attachments?: Array<{ fileName: string; sourcePath?: string; body?: string }>;
    }) => void;
  }

  export function bindFactoryFloorStartComposer(slot: FactoryFloorStartComposerSlot | null): void;
}
