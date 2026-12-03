import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import type { ApprovedIntentV1 } from "./approved-intent.server";
import type { HostBrowserVerificationResult } from "./host-browser-verification.server";
import { materializeHostScenarioEvidence } from "./host-scenario-presentation.server";
import { readArtifactImage } from "./read-artifact-image.server";

const directories: string[] = [];
const captureDigest = "a".repeat(40);
const checkerOne = "station_checker_one";

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("materializeHostScenarioEvidence", () => {
  test.each(["changed bytes", "symlink"] as const)(
    "image RPC rejects %s after materialization",
    async (condition) => {
      const fixture = await scenarioFixture();
      const result = await materializeHostScenarioEvidence(fixture.input);
      const relative = result[0]!.visual[0]!.path!;
      const original = fixture.pngByScenario.get("reload_compact")!;
      await expect(readArtifactImage({ cwd: fixture.cwd, path: relative })).resolves.toEqual({
        uri: `data:image/png;base64,${original.toString("base64")}`,
      });
      const target = path.join(fixture.cwd, relative);
      if (condition === "changed bytes") await writeFile(target, validPng(390, 844, 92));
      else {
        await rm(target);
        await symlink(fixture.sourceByScenario.get("reload_compact")!, target);
      }
      await expect(readArtifactImage({ cwd: fixture.cwd, path: relative })).rejects.toMatchObject({
        code: "artifact_missing",
      });
    },
  );

  test("copies full PNG evidence idempotently in approved outcome order", async () => {
    const fixture = await scenarioFixture();

    const first = await materializeHostScenarioEvidence(fixture.input);
    const second = await materializeHostScenarioEvidence(fixture.input);

    expect(second).toEqual(first);
    expect(first[0]?.acceptedOutcomeIds).toEqual(["add_task", "persist_reload"]);
    expect(first[0]?.visual.map((item) => item.id)).toEqual([
      `host:${checkerOne}:reload_compact`,
      `host:${checkerOne}:add_wide`,
    ]);
    expect(first[0]?.visual.every((item) => item.status === "verified" && item.path)).toBe(true);
    for (const item of first[0]?.visual ?? []) {
      const copied = await readFile(path.join(fixture.cwd, item.path!));
      expect(copied).toEqual(
        fixture.pngByScenario.get(item.id.slice(`host:${checkerOne}:`.length)),
      );
      expect(path.basename(item.path!)).toMatch(/^[A-Za-z0-9._-]+\.png$/);
    }
  });

  test.each(["changed source", "source symlink", "invalid full-size PNG"] as const)(
    "retains accepted IDs but marks %s presentation unavailable",
    async (condition) => {
      const fixture = await scenarioFixture();
      const source = fixture.sourceByScenario.get("reload_compact")!;
      if (condition === "changed source") {
        await writeFile(source, validPng(390, 844, 91));
      } else if (condition === "source symlink") {
        const outside = path.join(await temporary("host-scenario-outside-"), "outside.png");
        await writeFile(outside, fixture.pngByScenario.get("reload_compact")!);
        await rm(source);
        await symlink(outside, source);
      } else {
        await writeFile(source, Buffer.alloc(2_048, 17));
      }

      const output = await materializeHostScenarioEvidence(fixture.input);

      expect(output[0]?.acceptedOutcomeIds).toEqual(["add_task", "persist_reload"]);
      expect(
        output[0]?.visual.find((item) => item.id === `host:${checkerOne}:reload_compact`),
      ).toMatchObject({ status: "failed", path: null });
      expect(
        output[0]?.visual.find((item) => item.id === `host:${checkerOne}:add_wide`),
      ).toMatchObject({ status: "verified" });
    },
  );

  test.each(["conflicting file", "target symlink", "artifact-directory symlink"] as const)(
    "never overwrites through a %s",
    async (condition) => {
      const fixture = await scenarioFixture();
      const baseline = await materializeHostScenarioEvidence(fixture.input);
      const relative = baseline[0]!.visual.find(
        (item) => item.id === `host:${checkerOne}:reload_compact`,
      )!.path!;
      const target = path.join(fixture.cwd, relative);
      const sentinel = Buffer.from(`sentinel:${condition}`);
      const outside = path.join(await temporary("host-scenario-sentinel-"), "outside.bin");
      await writeFile(outside, sentinel);

      if (condition === "conflicting file") {
        await writeFile(target, sentinel);
      } else if (condition === "target symlink") {
        await rm(target);
        await symlink(outside, target);
      } else {
        const artifactDirectory = path.join(
          fixture.cwd,
          ".openfactory",
          "artifacts",
          captureDigest,
        );
        await rm(artifactDirectory, { recursive: true });
        await symlink(path.dirname(outside), artifactDirectory);
      }

      const output = await materializeHostScenarioEvidence(fixture.input);

      expect(output[0]?.acceptedOutcomeIds).toEqual(["add_task", "persist_reload"]);
      expect(
        output[0]?.visual.find((item) => item.id === `host:${checkerOne}:reload_compact`),
      ).toMatchObject({ status: "failed", path: null });
      await expect(readFile(outside)).resolves.toEqual(sentinel);
      if (condition === "conflicting file")
        await expect(readFile(target)).resolves.toEqual(sentinel);
    },
  );

  test("uses distinct rows and files for two Checkers with the same scenario IDs", async () => {
    const fixture = await scenarioFixture();
    const secondResult = structuredClone(fixture.input.checks[0]!.result);
    secondResult.receipt.stationId = "station_checker_two";
    fixture.input.checks = [
      ...fixture.input.checks,
      {
        checkerStationId: "station_checker_two",
        result: secondResult,
      },
    ];

    const output = await materializeHostScenarioEvidence(fixture.input);

    expect(output).toHaveLength(2);
    const firstPaths = output[0]!.visual.map((item) => item.path);
    const secondPaths = output[1]!.visual.map((item) => item.path);
    expect(firstPaths).not.toEqual(secondPaths);
    expect(new Set([...firstPaths, ...secondPaths]).size).toBe(4);
    for (const relative of [...firstPaths, ...secondPaths]) {
      await expect(readFile(path.join(fixture.cwd, relative!))).resolves.toBeInstanceOf(Buffer);
    }
  });
});

type MaterializeInput = Parameters<typeof materializeHostScenarioEvidence>[0];

async function scenarioFixture(): Promise<{
  cwd: string;
  input: MaterializeInput;
  pngByScenario: Map<string, Buffer>;
  sourceByScenario: Map<string, string>;
}> {
  const cwd = await temporary("host-scenario-project-");
  const sourceRoot = await temporary("host-scenario-source-");
  const scenarios = [
    { id: "reload_compact", outcomeId: "persist_reload", width: 390, height: 844, seed: 23 },
    { id: "add_wide", outcomeId: "add_task", width: 1280, height: 800, seed: 47 },
  ] as const;
  const pngByScenario = new Map<string, Buffer>();
  const sourceByScenario = new Map<string, string>();
  for (const scenario of scenarios) {
    const png = validPng(scenario.width, scenario.height, scenario.seed);
    const source = path.join(sourceRoot, `${scenario.id}.png`);
    await writeFile(source, png);
    pngByScenario.set(scenario.id, png);
    sourceByScenario.set(scenario.id, source);
  }
  const result: HostBrowserVerificationResult = {
    receipt: {
      schemaVersion: 1,
      kind: "host_browser_receipt",
      factoryId: "factory_scenario_fixture",
      stationId: checkerOne,
      captureDigest,
      requestDigest: "b".repeat(64),
      runner: "chrome-cdp",
      status: "passed",
      start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: 200 },
      scenarios: scenarios.map((scenario, index) => {
        const png = pngByScenario.get(scenario.id)!;
        const source = sourceByScenario.get(scenario.id)!;
        return {
          id: scenario.id,
          outcomeId: scenario.outcomeId,
          viewport: { width: scenario.width, height: scenario.height },
          status: "passed" as const,
          observations: [{ step: index, passed: true, detail: "Observed approved behavior." }],
          screenshot: {
            path: source,
            width: scenario.width,
            height: scenario.height,
            bytes: png.length,
            sha256: sha256(png),
          },
        };
      }),
      artifactUnchanged: true,
      findings: [],
      appBaseline: {
        profile: "app-maker-checker.v1",
        status: "passed",
        tests: { status: "passed", command: ["npm", "test"], detail: "29 tests passed." },
        docs: { status: "passed", paths: ["README.md"], findings: [] },
        productLook: { status: "passed", detail: "The rendered product is usable." },
      },
    },
    receiptPath: path.join(sourceRoot, "receipt.v1.json"),
    evidence: {
      schemaVersion: 1,
      storeKey: "c".repeat(64),
      request: {
        path: path.join(sourceRoot, "request.v1.json"),
        bytes: 2,
        sha256: "d".repeat(64),
      },
      receipt: {
        path: path.join(sourceRoot, "receipt.v1.json"),
        bytes: 2,
        sha256: "e".repeat(64),
      },
      screenshots: scenarios.map((scenario) => {
        const png = pngByScenario.get(scenario.id)!;
        return {
          scenarioId: scenario.id,
          path: sourceByScenario.get(scenario.id)!,
          width: scenario.width,
          height: scenario.height,
          bytes: png.length,
          sha256: sha256(png),
        };
      }),
    },
  };
  const approvedIntent: Pick<ApprovedIntentV1, "intent"> = {
    intent: {
      revision: 1,
      originalGoal: "Build a local task list.",
      outcomes: [
        {
          id: "add_task",
          statement: "A person can add a task.",
          observableEvidence: "The submitted task appears in the list.",
        },
        {
          id: "persist_reload",
          statement: "Tasks persist after reload.",
          observableEvidence: "Reloading preserves the task and completion state.",
        },
      ],
    },
  };
  return {
    cwd,
    input: {
      cwd,
      captureDigest,
      approvedIntent,
      checks: [{ checkerStationId: checkerOne, result }],
    },
    pngByScenario,
    sourceByScenario,
  };
}

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function validPng(width: number, height: number, seed: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const start = row * (width * 4 + 1);
    rows[start] = 0;
    for (let column = 0; column < width * 4; column += 1) {
      rows[start + column + 1] = (row * 31 + column * 17 + seed) % 256;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  if (png.length < 1_024) throw new Error("Fixture PNG does not meet the evidence size floor.");
  return png;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return result;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
