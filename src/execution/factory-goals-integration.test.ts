import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { softwareApplicationPreset, softwarePrPreset } from "../assemblies/presets.shared";
import {
  loadProviderCapabilities,
  withBindingCapabilities,
} from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import type { ProviderModelRef } from "../ids.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { PULL_REQUEST_TEMPLATE, SOFTWARE_APPLICATION_TEMPLATE } from "../templates/catalog.shared";
import { compileFactoryTemplate } from "../templates/compiler.server";
import { createOpenKalsAgentHost } from "./openkals-agent-host.server";
import { createOpenKalsStationExecutor } from "./openkals-station.server";

type CreateInput = Parameters<openKalsApi["agents"]["create"]>[0];
const execFileAsync = promisify(execFile);

async function createSyntheticRepo(home: string, name: string): Promise<string> {
  const cwd = path.join(home, name);
  await mkdir(cwd);
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const git = (...args: string[]) => execFileAsync("/usr/bin/git", args, { cwd, env });
  await git("init", "--quiet");
  await writeFile(path.join(cwd, "login.txt"), "original login behavior\n");
  await git("add", "login.txt");
  await git(
    "-c",
    "user.name=Factory Test",
    "-c",
    "user.email=factory@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "Initial version",
  );
  await git("checkout", "--quiet", "-b", "fix/login");
  await writeFile(path.join(cwd, "login.txt"), "corrected login behavior\n");
  await git("add", "login.txt");
  await git(
    "-c",
    "user.name=Factory Test",
    "-c",
    "user.email=factory@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "Fix login",
  );
  expect((await git("diff", "HEAD~1", "HEAD", "--", "login.txt")).stdout).toContain(
    "corrected login behavior",
  );
  expect((await git("remote")).stdout.trim()).toBe("");
  return cwd;
}

describe("Factory goals at the host boundary", () => {
  test.each([
    ["Pi", "pi/anthropic/claude-sonnet-5", "anthropic-claude"],
    ["OpenCode", "opencode/opencode/big-pickle", "opencode-agent"],
  ] as const)(
    "%s receives the product and station objectives for a PR and a Factory build",
    async (_name, provider, independenceClass) => {
      const home = await mkdtemp(path.join(tmpdir(), "factory-goal-host-"));
      vi.stubEnv("OPENKALS_HOME", home);
      try {
        const creates: CreateInput[] = [];
        const sends: Array<{ agentId: string; text: string; messageId?: string }> = [];
        const handles = new Map<string, unknown>();
        const api = {
          agents: {
            async listHistory() {
              return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
            },
            async create(input: CreateInput) {
              creates.push(input);
              const id = `agent_${creates.length}`;
              const [family, ...model] = provider.split("/");
              const snapshot = {
                id,
                provider: family,
                model: model.join("/"),
                labels: input.labels,
                workspaceId: input.workspaceId,
                status: "idle",
                attentionReason: null,
              };
              const handle = {
                id,
                async send(text: string, options: { messageId?: string }) {
                  sends.push({ agentId: id, text, messageId: options.messageId });
                },
                async waitForFinish() {
                  return { status: "idle", error: null, lastMessage: '{"ok":true}' };
                },
                async cancel() {},
                async archive() {},
                async refresh() {
                  return { agent: snapshot };
                },
                current() {
                  return snapshot;
                },
              };
              handles.set(id, handle);
              return handle;
            },
            ref(id: string) {
              return handles.get(id);
            },
          },
        } as unknown as openKalsApi;
        const host = createOpenKalsAgentHost(api);
        const scenarios = [
          {
            id: "pr",
            template: PULL_REQUEST_TEMPLATE,
            packId: "pull-request.v1",
            cwd: await createSyntheticRepo(home, "pr-repo"),
            goal: "Prepare PR 42: fix the login bug and keep its tests green.",
          },
          {
            id: "build",
            template: SOFTWARE_APPLICATION_TEMPLATE,
            packId: "software-application.v1",
            cwd: await createSyntheticRepo(home, "build-repo"),
            goal: "Build a task list that saves items after reload.",
          },
        ];
        const expected = [];
        for (const scenario of scenarios) {
          const pack = await loadPackFromDir(bundledPackRoot(scenario.packId));
          const preset = scenario.id === "pr" ? softwarePrPreset : softwareApplicationPreset;
          const assembly = preset({
            packDigest: pack.digest,
            defaultMakerProvider: provider,
            documentationProvider: provider,
            providerPool: [provider],
            resolvedProviderClasses: { [provider.split("/")[0]!]: independenceClass },
            governorModeId: "read",
            makerModeId: "write",
            checkerModeId: "verify",
          });
          const compiled = compileFactoryTemplate({
            template: scenario.template,
            pack: pack.pack,
            assembly,
            bindings: [{ provider, independenceClass, healthy: true }],
          });
          const station = compiled.plan.stations.find(
            (item) => item.sourceRole === "implementation",
          );
          expect(station).toBeDefined();
          if (!station) throw new Error("Compiled template did not contain implementation");
          const skill = await readFile(
            path.join(pack.root, "skills", `${station.skillId}.md`),
            "utf8",
          );
          const executor = createOpenKalsStationExecutor({
            host,
            capabilities: withBindingCapabilities(loadProviderCapabilities(), {
              [provider]: independenceClass,
            }),
            health: createProviderHealthTracker({ cooldownMs: 60_000 }),
            pool: [provider as ProviderModelRef],
            factoryId: `factory_goal_${scenario.id}`,
            cwd: scenario.cwd,
            workspaceId: "wks_goal_test",
            maxProviderAttempts: 1,
            resultSchema: z.object({ ok: z.boolean() }).strict(),
          });
          const result = await executor.run(
            {
              stationId: station.stationId,
              skillId: station.skillId,
              provider,
              prompt: skill,
              outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
              commandId: `run_${scenario.id}`,
              role: station.role,
              sourceRole: station.sourceRole,
              authority: station.authority,
              goal: scenario.goal,
              instructions: station.instructions,
            },
            new AbortController().signal,
          );
          expect(result.exitStatus).toBe("completed");
          expected.push({ ...scenario, station });
        }

        expect(creates).toHaveLength(2);
        expect(sends).toHaveLength(2);
        for (const [index, scenario] of expected.entries()) {
          expect(creates[index]?.config.provider).toBe(provider);
          expect(creates[index]?.cwd).toBe(scenario.cwd);
          expect(sends[index]?.text).toContain(`Factory goal: ${scenario.goal}`);
          expect(sends[index]?.text).toContain(scenario.station.instructions);
          expect(sends[index]?.text).toContain("Implementation goal:");
          if (provider.startsWith("pi/")) {
            expect(creates[index]?.config.options).toMatchObject({
              factoryManagedGoalContext: true,
            });
            expect(creates[index]?.config.systemPrompt).toContain(
              "Factory alone controls continuation",
            );
            expect(creates[index]?.config.systemPrompt).not.toContain(scenario.goal);
            expect(creates[index]?.config.systemPrompt).not.toContain(
              scenario.station.instructions,
            );
          }
        }
        if (provider.startsWith("pi/")) {
          expect(creates[0]?.config.systemPrompt).not.toContain(scenarios[1]!.goal);
          expect(creates[1]?.config.systemPrompt).not.toContain(scenarios[0]!.goal);
        }
      } finally {
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});
