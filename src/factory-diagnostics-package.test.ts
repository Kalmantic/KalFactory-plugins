import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  collectHostBrowserDiagnostics,
  readLatestStatusTransitionKind,
} from "./factory-diagnostics-package.server";
import { describe, expect, test } from "vitest";
import {
  buildFactoryDiagnosticsEntries,
  buildFactoryDiagnosticsFailureSummary,
  FACTORY_DIAGNOSTICS_FAILURE_SUMMARY_NAME,
  FACTORY_DIAGNOSTICS_LOG_NAME,
  FACTORY_DIAGNOSTICS_OVERLAY_NAME,
  FACTORY_DIAGNOSTICS_SNAPSHOT_NAME,
  factoryDiagnosticsZipFileName,
  zipStoreEntries,
} from "./factory-diagnostics-package.shared";

describe("factory diagnostics package", () => {
  test("builds failure summary plus the three essential entries and a store-only zip", () => {
    const entries = buildFactoryDiagnosticsEntries({
      overlayJson:
        '{\n  "factoryId": "factory_0123456789abcdef", "tasks": [{"id":"station_checking","status":"failed"}]\n}\n',
      snapshotJson: '{\n  "factoryId": "factory_0123456789abcdef", "status": "running"\n}\n',
      factoryLogText: 'factory.diag {"event":"archive","cwdName":"Demo"}',
      failureSummaryJson: '{\n  "improvementHints": ["Install Chrome"]\n}\n',
    });
    expect(entries.map((entry) => entry.name)).toEqual([
      FACTORY_DIAGNOSTICS_FAILURE_SUMMARY_NAME,
      FACTORY_DIAGNOSTICS_OVERLAY_NAME,
      FACTORY_DIAGNOSTICS_SNAPSHOT_NAME,
      FACTORY_DIAGNOSTICS_LOG_NAME,
    ]);
    const zip = zipStoreEntries(entries);
    expect(zip.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(zip.includes(Buffer.from(FACTORY_DIAGNOSTICS_FAILURE_SUMMARY_NAME))).toBe(true);
    expect(zip.includes(Buffer.from("Chrome/Chromium binary was not found"))).toBe(true);
    expect(zip.includes(Buffer.from("factory_0123456789abcdef"))).toBe(true);
    expect(entries[1]?.body).toContain('"status": "failed"');
    expect(entries[2]?.body).toContain('"status": "running"');
  });

  test("stubs missing overlay and snapshot instead of omitting files", () => {
    const entries = buildFactoryDiagnosticsEntries({
      overlayJson: null,
      snapshotJson: null,
      factoryLogText: "",
      failureSummaryJson: "",
      missingOverlayReason: "overlay_not_found",
      missingSnapshotReason: "snapshot_read_failed",
    });
    expect(entries[0]?.body).toContain("failure_summary_unavailable");
    expect(entries[1]?.body).toContain("overlay_not_found");
    expect(entries[2]?.body).toContain("snapshot_read_failed");
    expect(entries[3]?.body).toBe("none in this tail\n");
  });

  test("names the zip without exposing the project basename", () => {
    expect(
      factoryDiagnosticsZipFileName({
        cwd: "/Users/k/Factories/factory-demo",
        factoryId: "factory_0123456789abcdef",
        collectedAt: "2026-09-16T17:00:00.000Z",
      }),
    ).toBe("open-Factory-diagnostics-factory_01234567-2026-09-16T17-00-00-000Z.zip");
  });

  test("failure summary names Chrome miss, host receipt findings, and review loops", () => {
    const summary = buildFactoryDiagnosticsFailureSummary({
      collectedAt: "2026-09-17T04:00:00.000Z",
      factoryId: "factory_demo",
      cwdName: "Demo",
      chromeBinary: null,
      overlay: {
        error: "Checker blocked",
        runReport: {
          catchCount: 1,
          catches: [
            {
              gate: "Integrated product",
              outcome: "bounce",
              summary: "Missing primary button",
              makerProvider: "claude",
              checkerProvider: "codex",
            },
          ],
          chains: [
            {
              id: "gate_product",
              label: "Integrated product",
              bounceCount: 2,
              verdict: "reject",
              excerpt: "Still missing the primary action.",
            },
          ],
        },
      },
      snapshot: {
        status: "needs_attention",
        watch: {
          routing: { why: "Waiting on Checker" },
          tasks: [
            {
              id: "station_checking",
              role: "checking",
              status: "needs_attention",
              attentionReason: "visual_inspection_unavailable",
            },
          ],
        },
      },
      latestStatusTransitionKind: "managed_pi_checkpoint_uncertain",
      hostReceipts: [
        {
          storeKey: "a".repeat(64),
          stationId: "station_checking",
          status: "unavailable",
          findings: ["PRIVATE_RECEIPT_FINDING_SENTINEL"],
          scenarioStatuses: [{ id: "PRIVATE_SCENARIO_SENTINEL", status: "failed" }],
          artifactUnchanged: true,
          startHttpStatus: null,
          mtimeMs: 100,
        },
      ],
    });
    expect(summary.chromeBinary).toBeNull();
    expect(summary.latestStatusTransitionKind).toBe("managed_pi_checkpoint_uncertain");
    expect(summary.loops.catchCount).toBe(1);
    expect(summary.loops.bouncedGates[0]?.bounceCount).toBe(2);
    expect(summary.hostBrowser.latestStatus).toBe("unavailable");
    expect(summary.improvementHints).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Chrome/Chromium binary was not found"),
        expect.stringContaining("status=unavailable"),
        expect.stringContaining("Review loop bounce"),
        expect.stringContaining("bounced 2 time(s)"),
        expect.stringContaining("status=needs_attention"),
      ]),
    );
    expect(JSON.stringify(summary)).not.toContain("PRIVATE_RECEIPT_FINDING_SENTINEL");
    expect(JSON.stringify(summary)).not.toContain("PRIVATE_SCENARIO_SENTINEL");
  });

  test("drops unknown status transition kinds instead of exporting journal text", () => {
    const summary = buildFactoryDiagnosticsFailureSummary({
      collectedAt: "2026-01-01T00:00:00.000Z",
      factoryId: "factory_safe",
      cwdName: "private-project",
      chromeBinary: null,
      overlay: null,
      snapshot: { status: "needs_attention" },
      latestStatusTransitionKind: "PRIVATE_FAILURE_DETAIL",
      hostReceipts: [],
    });
    expect(summary.latestStatusTransitionKind).toBeNull();
    expect(JSON.stringify(summary)).not.toContain("PRIVATE_FAILURE_DETAIL");
  });

  test("recovers the latest structured status transition from a bounded journal tail", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-diagnostics-events-"));
    try {
      const eventsPath = path.join(root, "events.ndjson");
      await writeFile(
        eventsPath,
        `${"x".repeat(300 * 1024)}\nnot-json\n${JSON.stringify({
          sequence: 7,
          kind: "managed_pi_checkpoint_uncertain",
          payload: { status: "needs_attention", raw: "PRIVATE_EVENT_PAYLOAD" },
        })}\n`,
      );
      const transitionKind = await readLatestStatusTransitionKind(eventsPath, {
        status: "needs_attention",
        sequence: 7,
      });
      expect(transitionKind).toBe("managed_pi_checkpoint_uncertain");
      const summary = buildFactoryDiagnosticsFailureSummary({
        collectedAt: "2026-01-01T00:00:00.000Z",
        factoryId: "factory_safe",
        cwdName: "redacted",
        chromeBinary: null,
        overlay: null,
        snapshot: { status: "needs_attention" },
        latestStatusTransitionKind: transitionKind,
        hostReceipts: [],
      });
      const entries = buildFactoryDiagnosticsEntries({
        overlayJson: null,
        snapshotJson: null,
        factoryLogText: "",
        failureSummaryJson: JSON.stringify(summary),
      });
      expect(entries[0]?.body).toContain("managed_pi_checkpoint_uncertain");
      expect(JSON.stringify(entries)).not.toContain("PRIVATE_EVENT_PAYLOAD");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("drops a stale transition when journal and snapshot statuses disagree", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-diagnostics-events-"));
    try {
      const eventsPath = path.join(root, "events.ndjson");
      await writeFile(
        eventsPath,
        `${JSON.stringify({
          sequence: 7,
          kind: "managed_pi_checkpoint_uncertain",
          payload: { status: "needs_attention" },
        })}\n`,
      );
      expect(
        await readLatestStatusTransitionKind(eventsPath, { status: "running", sequence: 7 }),
      ).toBeNull();
      expect(
        await readLatestStatusTransitionKind(eventsPath, {
          status: "needs_attention",
          sequence: 8,
        }),
      ).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("does not resurrect an uncertain transition after retry supersedes it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-diagnostics-events-"));
    try {
      const eventsPath = path.join(root, "events.ndjson");
      await writeFile(
        eventsPath,
        [
          JSON.stringify({
            sequence: 7,
            kind: "managed_pi_checkpoint_uncertain",
            payload: { status: "needs_attention" },
          }),
          JSON.stringify({
            sequence: 8,
            kind: "engine_started",
            payload: { status: "running" },
          }),
          "",
        ].join("\n"),
      );
      expect(
        await readLatestStatusTransitionKind(eventsPath, { status: "running", sequence: 8 }),
      ).toBe("engine_started");
      const summary = buildFactoryDiagnosticsFailureSummary({
        collectedAt: "2026-01-01T00:00:00.000Z",
        factoryId: "factory_safe",
        cwdName: "redacted",
        chromeBinary: null,
        overlay: null,
        snapshot: { status: "running" },
        latestStatusTransitionKind: "engine_started",
        hostReceipts: [],
      });
      expect(summary.latestStatusTransitionKind).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("exports allowlisted redacted projections and keeps only structured provider retry evidence", () => {
    const goal = "PRIVATE_GOAL_SENTINEL";
    const path = "/Users/person/PRIVATE_ABSOLUTE_PATH_SENTINEL/project";
    const prompt = "PRIVATE_INSTRUCTIONS_SENTINEL";
    const rawProviderError = "PRIVATE_PROVIDER_ERROR_SENTINEL token=PRIVATE_CREDENTIAL_SENTINEL";
    const entries = buildFactoryDiagnosticsEntries({
      overlayJson: JSON.stringify({
        factoryId: "factory_0123456789abcdef",
        goal,
        cwd: path,
        error: rawProviderError,
        pendingDecision: {
          id: "waiting_for_provider",
          question: goal,
          whyNow: prompt,
          options: [{ id: "retry", label: goal, tradeoff: prompt }],
          recommendation: "retry",
          allowsFreeText: true,
        },
        providerRetryIssue: {
          code: "authentication",
          phase: "station",
          providerId: "claude",
          rawError: rawProviderError,
        },
        lastStationProviderIssue: {
          code: "authentication",
          phase: "station",
          providerId: "claude",
          detail: rawProviderError,
        },
        tasks: [
          {
            id: "station_checking",
            status: "failed",
            instructions: prompt,
            timing: { activeMs: 45, completedAt: 123 },
          },
          { id: "station_PRIVATE_ID_SENTINEL", status: "failed", instructions: goal },
        ],
      }),
      snapshotJson: JSON.stringify({
        factoryId: "factory_0123456789abcdef",
        status: "waiting_for_provider",
        goal,
        cwd: path,
        gitCommonDir: path,
        launchFingerprint: "PRIVATE_FINGERPRINT_SENTINEL",
        assembly: {
          defaultMakerProvider: "claude/PRIVATE_MODEL_SENTINEL",
          providerPool: ["claude/PRIVATE_MODEL_SENTINEL"],
        },
        plan: {
          rolePromptSnapshot: prompt,
          stations: [
            {
              stationId: "station_checking",
              provider: "claude/PRIVATE_MODEL_SENTINEL",
              providerPin: "required",
              instructions: prompt,
            },
          ],
        },
      }),
      factoryLogText: [
        `daemonLog=${path}`,
        `factory.bind {"kind":"lookup_skipped","cause":"refresh_miss","op":"snapshot","cwdName":"${goal}","workspaceId":"${goal}","factoryId":"factory_0123456789abcdef","message":"${rawProviderError}"}`,
      ].join("\n"),
      hostReceiptEntries: [
        {
          name: "host-browser-receipts/01-failed-0123456789ab-receipt.v1.json",
          body: JSON.stringify({
            status: "failed",
            stationId: "station_checking",
            findings: [rawProviderError],
            scenarios: [{ id: prompt, status: "failed", detail: goal }],
            start: { command: [path], httpStatus: 503 },
            factoryId: "factory_0123456789abcdef",
          }),
        },
        {
          name: "host-browser-receipts/01-failed-0123456789ab-request.v1.json",
          body: JSON.stringify({ goal, instructions: prompt, cwd: path }),
        },
      ],
      failureSummaryJson: JSON.stringify({
        diagnosticSchemaVersion: 2,
        collectedAt: "2026-09-17T04:00:00.000Z",
        factoryId: "factory_0123456789abcdef",
        cwdName: goal,
        chromeBinary: path,
        overlayError: rawProviderError,
        providerRetryIssue: { code: "authentication", phase: "station", providerId: "claude" },
        improvementHints: [goal, path, prompt, rawProviderError],
      }),
    });
    const zip = zipStoreEntries(entries);
    const archiveText = zip.toString("utf8");
    for (const sentinel of [
      goal,
      path,
      prompt,
      rawProviderError,
      "PRIVATE_CREDENTIAL_SENTINEL",
      "PRIVATE_FINGERPRINT_SENTINEL",
      "PRIVATE_MODEL_SENTINEL",
      "PRIVATE_ID_SENTINEL",
    ]) {
      expect(archiveText).not.toContain(sentinel);
    }
    expect(entries[1]?.body).toContain('"id": "station_checking"');
    expect(entries[1]?.body).toContain('"status": "failed"');
    expect(entries[1]?.body).toContain('"code": "authentication"');
    expect(entries[1]?.body).toContain('"lastStationProviderIssue"');
    expect(entries[2]?.body).toContain('"status": "waiting_for_provider"');
    expect(entries[3]?.body).toContain('"kind":"lookup_skipped"');
    expect(entries[3]?.body).not.toContain("daemonLog");
    expect(entries.some((entry) => entry.name.endsWith("receipt.v1.json"))).toBe(true);
    expect(entries.some((entry) => entry.name.endsWith("request.v1.json"))).toBe(true);
  });

  test("does not infer a provider issue from old or unrecognized overlay data", () => {
    const summary = buildFactoryDiagnosticsFailureSummary({
      collectedAt: "2026-09-17T04:00:00.000Z",
      factoryId: "factory_0123456789abcdef",
      cwdName: "PRIVATE_PROJECT_NAME_SENTINEL",
      chromeBinary: "/Applications/PRIVATE_PATH_SENTINEL/Chrome",
      overlay: {
        error: "PRIVATE_RAW_ERROR_SENTINEL",
        providerRetryIssue: {
          code: "authentication",
          phase: "refresh",
          providerId: "PRIVATE_PROVIDER_SENTINEL",
        },
      },
      snapshot: { status: "waiting_for_provider" },
      hostReceipts: [],
    });
    expect(summary.providerRetryIssue).toMatchObject({ code: "authentication", phase: "refresh" });
    expect(summary.providerRetryIssue?.providerId).toBeUndefined();
    expect(summary.overlayError).toBeNull();
    expect(summary.chromeBinary).toBe("available");
    expect(summary.cwdName).toBe("redacted");
    expect(JSON.stringify(summary)).not.toContain("PRIVATE_");
  });
});

test("export preserves safe review and attention evidence after re-projection", () => {
  const summary = buildFactoryDiagnosticsFailureSummary({
    collectedAt: "2026-09-17T04:00:00.000Z",
    factoryId: "factory_0123456789abcdef",
    cwdName: "PRIVATE_PROJECT",
    chromeBinary: null,
    overlay: {
      runReport: {
        catchCount: 1,
        catches: [{ gate: "PRIVATE_GATE", outcome: "bounce", summary: "PRIVATE_SUMMARY" }],
        chains: [
          {
            id: "PRIVATE_ID",
            label: "PRIVATE_LABEL",
            bounceCount: 2,
            verdict: "reject",
            excerpt: "PRIVATE_EXCERPT",
          },
        ],
      },
    },
    snapshot: {
      status: "needs_attention",
      watch: {
        tasks: [
          {
            id: "station_checking",
            role: "checking",
            status: "started",
            attentionReason: "permission",
          },
        ],
      },
    },
    hostReceipts: [],
  });
  const entries = buildFactoryDiagnosticsEntries({
    overlayJson: null,
    snapshotJson: null,
    factoryLogText: "",
    failureSummaryJson: JSON.stringify(summary),
  });
  const result = JSON.parse(entries[0]!.body);
  expect(result.loops.catchCount).toBe(1);
  expect(result.loops.catches[0].outcome).toBe("bounce");
  expect(result.loops.bouncedGates[0]).toMatchObject({ bounceCount: 2, verdict: "reject" });
  expect(result.attentionTasks).toEqual([
    { id: "station_checking", role: "checking", status: "started", attentionReason: "permission" },
  ]);
  expect(entries[0]!.body).not.toContain("PRIVATE_");
});

test("host receipt export retains passed and failed scenario status without scenario text", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "diagnostics-browser-"));
  try {
    const evidence = path.join(root, "factory-host-evidence", "v1", "a".repeat(64));
    await mkdir(evidence, { recursive: true });
    await writeFile(
      path.join(evidence, "receipt.v1.json"),
      JSON.stringify({
        factoryId: "factory_0123456789abcdef",
        stationId: "station_checking",
        status: "failed",
        scenarios: [
          { id: "PRIVATE_SCENARIO", status: "passed" },
          { id: "PRIVATE_FAIL", status: "failed" },
          { id: "PRIVATE_BAD", status: "PRIVATE_STATUS" },
        ],
      }),
    );
    const host = await collectHostBrowserDiagnostics({
      openkalsHome: root,
      factoryId: "factory_0123456789abcdef",
    });
    expect(host.summaries[0]!.scenarioStatuses.map((item) => item.status)).toEqual([
      "passed",
      "failed",
      "unknown",
    ]);
    const summary = buildFactoryDiagnosticsFailureSummary({
      collectedAt: "2026-09-17T04:00:00.000Z",
      factoryId: "factory_0123456789abcdef",
      cwdName: "PRIVATE_PROJECT",
      chromeBinary: "available",
      overlay: {},
      snapshot: {},
      hostReceipts: host.summaries,
    });
    const entries = buildFactoryDiagnosticsEntries({
      overlayJson: null,
      snapshotJson: null,
      factoryLogText: "",
      failureSummaryJson: JSON.stringify(summary),
      hostReceiptEntries: host.entries,
    });
    const receipt = entries.find((entry) => entry.name.endsWith("-receipt.v1.json"))!;
    expect(
      JSON.parse(receipt.body).scenarios.map((item: { status: string }) => item.status),
    ).toEqual(["passed", "failed"]);
    expect(
      JSON.parse(entries[0]!.body).hostBrowser.receipts[0].scenarioStatuses.map(
        (item: { status: string }) => item.status,
      ),
    ).toEqual(["passed", "failed"]);
    expect(JSON.stringify(entries)).not.toContain("PRIVATE_");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
