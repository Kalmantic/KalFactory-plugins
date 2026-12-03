import type { PluginHost, PluginRepoInsightsResult } from "@openkals/plugin";
import React from "react";
import { useFactoryAidaSession } from "../factory-aida-session.client";

interface ProbeInput {
  scope: string;
  factoryId?: string | null;
  strictMode?: boolean;
  sourceReady: boolean;
  checkpointToken: string | null;
  checkpointLabel: string;
  supported: boolean;
}

interface PortCall {
  id: number;
  scope: string;
  operation: "start" | "status";
  options: { refresh?: boolean } | null;
}

interface PendingResult {
  resolve: (report: PluginRepoInsightsResult) => void;
  reject: (error: Error) => void;
}

interface LifecycleProbe {
  render: (input: ProbeInput) => void;
  calls: () => PortCall[];
  resolve: (id: number, report: PluginRepoInsightsResult) => void;
  reject: (id: number, message: string) => void;
  unmount: () => void;
}

declare global {
  interface Window {
    factoryAidaLifecycleProbe: LifecycleProbe;
  }
}

const calls: PortCall[] = [];
const pending = new Map<number, PendingResult>();
const hosts = new Map<string, PluginHost>();

function request(
  scope: string,
  operation: PortCall["operation"],
  options: PortCall["options"],
): Promise<PluginRepoInsightsResult> {
  const id = calls.length + 1;
  calls.push({ id, scope, operation, options });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function unexpectedHostAction(): never {
  throw new Error("The controlled lifecycle probe cannot perform workspace or provider actions.");
}

function host(scope: string, supported: boolean): PluginHost {
  const key = `${scope}:${supported}`;
  const existing = hosts.get(key);
  if (existing) return existing;
  const repoInsights: NonNullable<PluginHost["repoInsights"]> = {
    start: (options) => request(scope, "start", options ?? null),
    status: () => request(scope, "status", null),
  };
  const selected: PluginHost = {
    id: `controlled-${scope}`,
    label: "Controlled analysis port — no real repository scan",
    repoInsights: supported ? repoInsights : undefined,
    openWorkspace: unexpectedHostAction,
    openAgent: unexpectedHostAction,
    reportUsage: unexpectedHostAction,
  };
  hosts.set(key, selected);
  return selected;
}

function Probe(input: ProbeInput) {
  const session = useFactoryAidaSession({
    host: host(input.scope, input.supported),
    scope: input.scope,
    factoryId: input.factoryId ?? null,
    sourceReady: input.sourceReady,
    checkpoint: input.checkpointToken
      ? { token: input.checkpointToken, label: input.checkpointLabel }
      : null,
  });
  return (
    <main>
      <h1>Inspector lifecycle — controlled port, real React and Chromium</h1>
      <p>This probe does not prove a real repository scan or packaged RPC integration.</p>
      <output data-testid="lifecycle-state">{session.state.kind}</output>
      <pre data-testid="lifecycle-report">{JSON.stringify(session.state)}</pre>
      <output data-testid="lifecycle-refreshing">
        {session.refreshing ? "refreshing" : "idle"}
      </output>
      <output data-testid="lifecycle-reason">{session.scanReason}</output>
      <button
        type="button"
        disabled={session.refreshing || session.state.kind === "analyzing"}
        onClick={session.refresh}
      >
        Run inspection
      </button>
    </main>
  );
}

function takePending(id: number): PendingResult {
  const result = pending.get(id);
  if (!result) throw new Error(`No unresolved controlled-port call ${id}.`);
  pending.delete(id);
  return result;
}

interface ProbeRoot {
  render: (children: React.ReactNode) => void;
  unmount: () => void;
}

interface ProbeRenderer {
  createRoot: (element: HTMLElement) => ProbeRoot;
  flushSync: (action: () => void) => void;
}

/** The standalone harness supplies the real host ReactDOM, never a renderer stub. */
export function mountLifecycleProbe({ createRoot, flushSync }: ProbeRenderer): void {
  const element = document.getElementById("root");
  if (!element) throw new Error("The lifecycle probe requires its own root.");
  const root = createRoot(element);
  window.factoryAidaLifecycleProbe = {
    render(input) {
      flushSync(() =>
        root.render(
          input.strictMode ? (
            <React.StrictMode>
              <Probe {...input} />
            </React.StrictMode>
          ) : (
            <Probe {...input} />
          ),
        ),
      );
    },
    calls: () => calls.map((call) => ({ ...call })),
    resolve: (id, report) => takePending(id).resolve(report),
    reject: (id, message) => takePending(id).reject(new Error(message)),
    unmount: () => flushSync(() => root.unmount()),
  };
}
