import { deflateSync } from "node:zlib";
import { expect } from "vitest";
import type { HostBrowserVerificationService } from "./bound-executor.server";
import { createFileHostBrowserEvidenceStore } from "./host-browser-evidence-store.server";
import { parseHostBrowserVerificationRequest } from "./host-browser-verification.server";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function createFixtureHostBrowserVerification(
  options: {
    statuses?: readonly ("passed" | "failed" | "unavailable")[];
    forceFreshRun?: boolean;
  } = {},
): HostBrowserVerificationService {
  const statuses = options.statuses ?? ["passed"];
  let runCount = 0;
  const store = createFileHostBrowserEvidenceStore();
  return {
    parse: parseHostBrowserVerificationRequest,
    async load(input) {
      if (options.forceFreshRun) return null;
      const stored = await store.load(input);
      return stored ? { ...stored, receiptPath: stored.evidence.receipt.path } : null;
    },
    async run(input) {
      const status = statuses[runCount] ?? statuses.at(-1) ?? "failed";
      runCount += 1;
      expect(await input.verifyUnchanged()).toBe(true);
      const stored = await store.persist({
        identity: {
          repoRoot: input.repoRoot,
          cwd: input.cwd,
          factoryId: input.factoryId,
          stationId: input.stationId,
          captureDigest: input.captureDigest,
          requestDigest: input.requestDigest,
          ...(input.provenanceDigest ? { provenanceDigest: input.provenanceDigest } : {}),
        },
        request: input.request,
        draft: {
          value: {
            schemaVersion: 1,
            kind: "host_browser_receipt",
            factoryId: input.factoryId,
            stationId: input.stationId,
            captureDigest: input.captureDigest,
            requestDigest: input.requestDigest,
            runner: "chrome-cdp",
            status,
            start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: 200 },
            scenarios: input.request.scenarios.map((scenario) => ({
              id: scenario.id,
              outcomeId: scenario.outcomeId,
              viewport:
                scenario.viewport === "wide"
                  ? { width: 1280, height: 800 }
                  : { width: 390, height: 844 },
              status: status === "passed" ? "passed" : "failed",
              observations: [
                { step: 0, passed: status === "passed", detail: "Simulated fixture observation." },
              ],
            })),
            artifactUnchanged: true,
            findings: status === "passed" ? [] : ["Simulated host browser unavailability."],
            appBaseline: {
              profile: "app-maker-checker.v1",
              status: status === "passed" ? "passed" : "failed",
              tests: {
                status: status === "passed" ? "passed" : "failed",
                command: ["npm", "test"],
                detail: "Simulated fixture test result.",
              },
              docs: {
                status: status === "passed" ? "passed" : "failed",
                paths: ["README.md", "openwiki/overview.md"],
                findings: [],
                ...(input.provenanceDigest ? { provenanceDigest: input.provenanceDigest } : {}),
              },
              productLook: {
                status: status === "passed" ? "passed" : "failed",
                detail: "Simulated fixture product look.",
              },
            },
          },
          screenshots:
            status === "passed"
              ? input.request.scenarios.map((scenario) => {
                  const viewport =
                    scenario.viewport === "wide"
                      ? { width: 1280, height: 800 }
                      : { width: 390, height: 844 };
                  return {
                    scenarioId: scenario.id,
                    ...viewport,
                    png: simulatedPng(viewport.width, viewport.height),
                  };
                })
              : [],
        },
      });
      return { ...stored, receiptPath: stored.evidence.receipt.path };
    },
    async validate(result) {
      return store.validate(result.evidence, result.receipt);
    },
  };
}

function simulatedPng(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      rows[offset] = (x * 17 + y * 3) % 256;
      rows[offset + 1] = (x * 5 + y * 13) % 256;
      rows[offset + 2] = (x * 11 + y * 7) % 256;
      rows[offset + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return chunk;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
