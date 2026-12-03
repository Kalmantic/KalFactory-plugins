import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { loadProviderCapabilities } from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { AgentHost, AgentSendOptions, HostedAgent } from "./agent-host.shared";
import { createBoundStationExecutor } from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import { createOpenKalsStationExecutor } from "./openkals-station.server";

const execFileAsync = promisify(execFile);

test("an incomplete writer handoff preserves partial Git work without accepting it", async () => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-handoff-preservation-"));
  try {
    await initEmptyGitDirectory(repoRoot);
    await writeFile(path.join(repoRoot, "README.md"), "Existing project instructions.\n");
    const sends: AgentSendOptions[] = [];
    const agents: HostedAgent[] = [];
    const host: AgentHost = {
      async create(request) {
        const snapshot = {
          id: "writer-one",
          workspaceId: "workspace-one",
          status: "idle" as const,
          labels: request.labels,
          provider: request.provider,
          attentionReason: null,
        };
        const agent: HostedAgent = {
          id: snapshot.id,
          async send(_text, options) {
            sends.push(options);
            await writeFile(path.join(request.cwd, "partial.js"), "export const retained = 42;\n");
          },
          async waitForFinish() {
            return {
              status: "idle",
              error: null,
              lastMessage: "Background verification is still running; the receipt is not ready.",
              usage: null,
            };
          },
          async cancel() {
            throw new Error("A format-only failure must not cancel the writer.");
          },
          async archive() {},
          async refresh() {
            return snapshot;
          },
          current() {
            return snapshot;
          },
        };
        agents.push(agent);
        return agent;
      },
      async list() {
        return [];
      },
      ref(id) {
        const agent = agents.find((candidate) => candidate.id === id);
        if (!agent) throw new Error(`Unknown test agent ${id}`);
        return agent;
      },
    };
    const inner = createOpenKalsStationExecutor({
      host,
      capabilities: loadProviderCapabilities(),
      health: createProviderHealthTracker({ cooldownMs: 0 }),
      pool: ["codex/gpt-5.4"],
      factoryId: "factory_handoff",
      cwd: repoRoot,
      workspaceId: "workspace-one",
      maxProviderAttempts: 1,
    });
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const options = {
      inner,
      artifacts: await createGitArtifactStore({ repoRoot }),
      knowledge: {
        async generate() {
          throw new Error("No documentation agent belongs in this test.");
        },
        async list() {
          return [];
        },
        async read() {
          return { body: "" };
        },
      },
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_handoff",
      repoRoot,
    };
    const bound = createBoundStationExecutor(options);
    const result = await bound.run(
      {
        stationId: "station_maker",
        skillId: "app-maker",
        provider: "codex/gpt-5.4",
        prompt: "Implement the approved local project.",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
        commandId: "handoff-preservation",
      },
      new AbortController().signal,
    );

    expect(result.exitStatus).toBe("failed");
    expect(JSON.parse(result.rawText)).toMatchObject({ ok: false, code: "incomplete_handoff" });
    expect(result.resolvedBinding).toBeUndefined();
    expect(agents).toHaveLength(1);
    expect(sends.map((send) => send.messageId)).toEqual([
      "handoff-preservation",
      "handoff-preservation:completion-receipt",
    ]);
    const saved = bound.lastCapture();
    expect(saved?.commit).toMatch(/^[a-f0-9]{40}$/);
    if (!saved) throw new Error("The failed handoff did not preserve partial work.");
    const { stdout } = await execFileAsync("git", ["show", `${saved.commit}:partial.js`], {
      cwd: repoRoot,
    });
    expect(stdout).toBe("export const retained = 42;\n");
    expect(await readFile(path.join(repoRoot, "README.md"), "utf8")).toBe(
      "Existing project instructions.\n",
    );
    const reopened = createBoundStationExecutor(options);
    await reopened.restoreCaptures();
    expect(reopened.lastCapture()).toMatchObject({ commit: saved.commit, digest: saved.digest });
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
}, 30_000);
