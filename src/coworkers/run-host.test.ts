import { execFile } from "node:child_process";
import { mkdir, mkdtemp, lstat, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, expect, test, vi } from "vitest";
import { defaultMachineSettings } from "../harness/machine-instances.shared";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import { defaultCoworkerLibrary } from "./defaults.shared";
import { CoworkerRunEvidence, coworkerCompletionGaps } from "./run-evidence.server";
import { coworkerRunHost } from "./run-host.server";
import { newCoworkerRun } from "./run-record.server";

vi.mock("../templates/providers.server", () => ({
  loadInteractiveHostProviderCatalog: async () => ({
    providers: [{ id: "codex", ready: true, enabled: true }],
    bindings: ["codex/gpt-6-luna"],
    message: null,
  }),
}));
vi.mock("../harness/machine-instances.server", () => ({
  loadMachineSettings: async () => defaultMachineSettings(),
}));

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("relative coworker outputs stay in separate run folders while retaining the project owner and context", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-host-"));
  roots.push(root);
  const project = path.join(root, "project"),
    saveFolder = path.join(root, "documents");
  await mkdir(path.join(project, "Outputs"), { recursive: true });
  await writeFile(path.join(project, "README.md"), "Selected project context");
  const projectOutput = path.join(project, "Outputs", "report.md");
  await writeFile(projectOutput, "Existing project file must remain unchanged");
  const configuration = {
    ...defaultCoworkerLibrary(defaultRolePromptConfiguration(), saveFolder).coworkers[0]!,
    checklist: [{ id: "report", text: "Read the project and write the report", required: true }],
    deliverables: [
      {
        id: "report",
        title: "Report",
        filename: "report.md",
        format: "markdown" as const,
        required: true,
      },
    ],
  };
  const { createopenKalsClient } = await vi.importActual<{
    createopenKalsClient(config: unknown): openKalsApi;
  }>("@openkals/client");
  const api = createopenKalsClient({ url: "ws://unused.test", clientId: "coworker-host-test" });
  vi.spyOn(api.providers, "listModes").mockResolvedValue({ modes: [] });
  const create = vi.spyOn(api.agents, "create").mockImplementation(async (input) => {
    await promisify(execFile)(
      process.execPath,
      [
        "-e",
        `
      const fs = require("node:fs");
      const path = require("node:path");
      const context = fs.readFileSync(path.join(process.argv[1], "README.md"), "utf8");
      fs.mkdirSync("Outputs", { recursive: true });
      fs.writeFileSync("Outputs/report.md", "# Report\\n" + context + "\\n" + process.argv[2]);
      fs.writeFileSync("progress.tmp", JSON.stringify({version:1,status:"done",summary:"Read project and wrote report",steps:[{id:"report",status:"done",note:"Read README and wrote Outputs/report.md"}]}));
      fs.renameSync("progress.tmp", "progress.json");
    `,
        project,
        input.prompt!,
      ],
      { cwd: input.cwd },
    );
    return api.agents.ref(`agent_${create.mock.calls.length}`);
  });
  const host = coworkerRunHost(api),
    evidence = new CoworkerRunEvidence();
  const reports: string[] = [];
  for (const requestId of ["first", "second"]) {
    const run = newCoworkerRun(
      {
        requestId,
        originWorkspaceId: "selected-project",
        coworkerId: configuration.id,
        expectedRevision: 0,
        task: requestId,
        saveFolder,
        model: "codex/gpt-6-luna",
        additionalReferences: [],
      },
      { sourceRevision: 0, configuration, assets: [] },
      [],
      new Date("2026-11-17T07:00:00Z"),
      project,
    );
    for (const folder of ["Inputs", "Templates", "Outputs"])
      await mkdir(path.join(run.directory, folder), { recursive: true });
    const info = await lstat(run.directory);
    run.rootIdentity = {
      realPath: await realpath(run.directory),
      device: String(info.dev),
      inode: String(info.ino),
    };
    expect((await evidence.document(run, "report")).output.state).toBe("missing");
    await host.createAgent(run);
    const inspected = await evidence.inspect(run);
    expect(inspected.outputs[0]!.state).toBe("verified");
    expect(coworkerCompletionGaps({ ...run, ...inspected })).toEqual([]);
    const document = await evidence.document(run, "report");
    expect(document.bytes!.toString()).toContain(`Selected project context\n${requestId}`);
    reports.push(document.output.filePath);
    expect(create.mock.calls.at(-1)![0]).toMatchObject({
      cwd: run.directory,
      workspaceId: "selected-project",
      config: { provider: run.model, systemPrompt: run.systemPrompt },
      prompt: requestId,
      labels: { "openkals.coworker.origin-workspace": "selected-project" },
    });
    expect(run.systemPrompt).toContain(JSON.stringify(project));
    expect(run.systemPrompt).toContain(
      `Your working directory is ${JSON.stringify(run.directory)}`,
    );
  }
  expect(new Set(reports).size).toBe(2);
  expect(await readFile(reports[0]!, "utf8")).toContain("first");
  expect(await readFile(reports[1]!, "utf8")).toContain("second");
  expect(await readFile(projectOutput, "utf8")).toBe("Existing project file must remain unchanged");
});
