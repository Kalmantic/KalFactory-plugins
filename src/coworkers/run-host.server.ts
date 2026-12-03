import type { openKalsApi } from "@openkals/client";
import { createOpenKalsAgentHost } from "../execution/openkals-agent-host.server";
import { loadInteractiveHostProviderCatalog } from "../templates/providers.server";
import { loadMachineSettings } from "../harness/machine-instances.server";
import { resolveProviderModeIds, modeIdForAuthority } from "../execution/mode-ids.server";
import { factoryAgentCreateConfig } from "../factory-agent-create-config.server";
import { CoworkerStoreError } from "./store.server";
import { COWORKER_RUN_LABEL } from "./run-contracts.shared";
import type { CoworkerRunPorts, CoworkerAgentObservation } from "./run-service.server";
import type { HostedAgentSnapshot } from "../execution/agent-host.shared";

function observed(agent: HostedAgentSnapshot): CoworkerAgentObservation {
  return {
    id: agent.id,
    workspaceId: agent.workspaceId ?? null,
    model: agent.provider.includes("/") ? agent.provider : null,
    status: agent.status,
    attentionReason: agent.attentionReason,
    lastError: agent.lastError ?? null,
    ...(agent.workerCleanupUnconfirmed ? { workerCleanupUnconfirmed: true } : {}),
  };
}
export function coworkerRunHost(api: openKalsApi): CoworkerRunPorts {
  const ref = api.workspaces.ref?.bind(api.workspaces);
  if (!ref || !api.agents.listHistory)
    throw new CoworkerStoreError(
      "host_update_required",
      "Update the host to launch and restore coworker conversations.",
    );
  const agents = createOpenKalsAgentHost(api);
  const models = async (cwd: string) => {
    const catalog = await loadInteractiveHostProviderCatalog(api, { cwd });
    const ready = new Set(
      catalog.providers
        .filter(
          (provider) =>
            provider.ready && provider.enabled && provider.authStatus !== "unauthenticated",
        )
        .map((provider) => provider.id),
    );
    const excluded = new Set(catalog.excludedBindings ?? []);
    return {
      models: catalog.bindings.filter(
        (binding) => ready.has(binding.slice(0, binding.indexOf("/"))) && !excluded.has(binding),
      ),
      message: catalog.message,
    };
  };
  return {
    async workspace(id) {
      const workspace = ref(id);
      if (!(await workspace.refresh()) || !workspace.directory) return null;
      return { id: workspace.id, directory: workspace.directory };
    },
    models,
    async createWorkspace(run) {
      const workspace = await api.workspaces.create({
        source: { kind: "directory", path: run.directory },
        title: `${run.snapshot.configuration.name} · ${run.id.slice(-8)}`,
        requestId: `${run.id}_workspace`,
      });
      if (!workspace.directory)
        throw new Error("The host did not return the coworker workspace directory.");
      return { id: workspace.id, directory: workspace.directory };
    },
    async createAgent(run) {
      // Relative Inputs, Templates and Outputs must belong to this run, even when
      // the selected project owns the conversation.
      const cwd = run.directory;
      if (!(await models(cwd)).models.includes(run.model))
        throw new CoworkerStoreError(
          "unsupported_model",
          "The confirmed model is unavailable in this run folder. No alternative model was started.",
          "model",
        );
      if (!run.workspaceId) throw new Error("The run workspace has not been confirmed.");
      const access = (await loadMachineSettings()).agentAccess,
        provider = run.model.slice(0, run.model.indexOf("/")),
        modes = await resolveProviderModeIds(api, provider, cwd);
      const agent = await api.agents.create({
        config: {
          provider: run.model,
          modeId: modeIdForAuthority(modes, "write", access),
          systemPrompt: run.systemPrompt,
          ...factoryAgentCreateConfig(run.model, undefined, access),
          ...(provider === "pi" ? { options: { factoryManagedGoalContext: true } } : {}),
        },
        cwd,
        workspaceId: run.workspaceId,
        title: `${run.snapshot.configuration.name} · ${run.snapshot.configuration.role}`,
        labels: {
          [COWORKER_RUN_LABEL]: run.id,
          "openkals.coworker.plugin-id": "software-factory",
          "openkals.coworker.origin-workspace": run.originWorkspaceId,
        },
        openkalsTools: "none",
        autoArchive: false,
        prompt: run.task,
        clientMessageId: `${run.id}_initial`,
        requestId: `${run.id}_agent`,
      });
      return { id: agent.id };
    },
    async findAgents(runId) {
      return (await agents.list({ includeArchived: true, labels: { [COWORKER_RUN_LABEL]: runId } }))
        .filter((agent) => agent.labels[COWORKER_RUN_LABEL] === runId)
        .map(observed);
    },
    async agent(id) {
      const agent = await agents.ref(id).refresh();
      return agent ? observed(agent) : null;
    },
    async lastResult(id) {
      const result = await agents.ref(id).waitForFinish(1);
      return {
        status: result.status,
        error: result.error,
        ...(result.canceled ? { canceledTurnId: result.canceled.turnId } : {}),
      };
    },
    cancel: (id) => agents.ref(id).cancel(),
  };
}
