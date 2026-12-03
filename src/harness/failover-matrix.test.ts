import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "../engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "../engine/native-engine.server";
import {
  classifyProviderFailure,
  providerExhaustion,
  sanitizeProviderFailure,
} from "./failure-class.shared";
import { nextBinding } from "./failover.server";
import { loadProviderCapabilities } from "./provider-capabilities.server";
import { createProviderHealthTracker } from "./provider-health.server";

describe("failover matrix", () => {
  test("a recorded model quota leaves a sibling model eligible", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1000 });
    health.observeFailure({
      binding: "codex/gpt-5.4-mini",
      independenceClass: "openai-codex",
      category: "quota",
      source: "turn",
      evidenceRef: "model-quota",
      quotaScope: "model",
    });
    expect(health.isEligible("codex/gpt-5.4-mini")).toBe(false);
    expect(health.isEligible("codex/gpt-6-luna")).toBe(true);
  });

  test("a source quota receipt narrows its own failure without refreshing its deadline", () => {
    let at = 1000;
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => at });
    const receipt = health.observeFailure({
      binding: "codex/gpt-5.4-mini",
      independenceClass: "openai-codex",
      category: "quota",
      source: "turn",
      evidenceRef: "unknown-scope",
    });
    expect(health.isEligible("codex/gpt-6-luna")).toBe(false);
    at = 5000;
    expect(health.refineQuotaScope(receipt, "model")).toBe(true);
    expect(health.isEligible("codex/gpt-6-luna")).toBe(true);
    expect(health.lease("codex/gpt-5.4-mini", "openai-codex")).toMatchObject({
      observedAt: new Date(1000).toISOString(),
      circuitUntil: new Date(61000).toISOString(),
    });
    expect(health.isEligible("codex/gpt-5.4-mini")).toBe(false);
  });

  test("an older quota receipt cannot narrow a newer provider failure", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1000 });
    const earlier = health.observeFailure({
      binding: "codex/gpt-5.4-mini",
      independenceClass: "openai-codex",
      category: "quota",
      source: "turn",
      evidenceRef: "earlier",
    });
    health.observeFailure({
      binding: "codex/gpt-5.4-mini",
      independenceClass: "openai-codex",
      category: "quota",
      source: "turn",
      evidenceRef: "newer",
    });
    expect(health.refineQuotaScope(earlier, "model")).toBe(false);
    expect(health.isEligible("codex/gpt-6-luna")).toBe(false);
  });

  test("a quota receipt cannot change authentication or successful observations", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1000 });
    const failure = {
      binding: "codex/gpt-5.4-mini" as const,
      independenceClass: "openai-codex",
      source: "turn" as const,
      evidenceRef: "scope",
    };
    const auth = health.observeFailure({ ...failure, category: "authentication" });
    expect(health.refineQuotaScope(auth, "model")).toBe(false);
    const quota = health.observeFailure({ ...failure, category: "quota" });
    health.observeSuccess(failure.binding, failure.independenceClass);
    expect(health.refineQuotaScope(quota, "model")).toBe(false);
  });

  test("quota recovery skips sibling models on the exhausted account", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "claude/claude-haiku-4-5",
      independenceClass: "anthropic-claude",
      category: "quota",
      source: "turn",
      evidenceRef: "turn:haiku-quota",
    });
    expect(health.isEligible("claude/claude-opus-5")).toBe(false);
    expect(
      nextBinding({
        pool: ["claude/claude-opus-5", "codex/gpt-6-luna"],
        attempted: [],
        health,
        capabilities: loadProviderCapabilities(),
      }),
    ).toBe("codex/gpt-6-luna");
  });

  test("quota recovery leaves another aggregator account eligible", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "pi/minimax/flash",
      independenceClass: "minimax",
      category: "quota",
      source: "turn",
      evidenceRef: "turn:minimax-quota",
    });
    expect(health.isEligible("pi/minimax/mini")).toBe(false);
    expect(health.isEligible("pi/openai/gpt-6-luna")).toBe(true);
    expect(health.isEligible("opencode/minimax/flash")).toBe(true);
  });

  test("an exhausted pool waits instead of selecting a cooling model", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    for (const binding of ["claude/claude-haiku-4-5", "codex/gpt-6-luna"] as const)
      health.observeFailure({
        binding,
        independenceClass: "fixture",
        category: "quota",
        source: "turn",
        evidenceRef: "turn:quota",
      });
    expect(
      nextBinding({
        pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
        attempted: [],
        health,
        capabilities: loadProviderCapabilities(),
      }),
    ).toBeNull();
  });

  test.each(["quota", "authentication"] as const)(
    "an account %s circuit retains its evidence until expiry",
    (category) => {
      let timestamp = 1_000;
      const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => timestamp });
      health.observeFailure({
        binding: "opencode/first/flash",
        independenceClass: "first",
        category,
        source: "turn",
        evidenceRef: "turn:first",
      });
      health.observeSuccess("opencode/first/mini", "first");
      expect(health.lease("opencode/first/mini", "first")).toMatchObject({
        state: "cooldown",
        lastFailure: { category, evidenceRef: "turn:first" },
      });
      expect(health.isEligible("opencode/other/flash")).toBe(true);
      timestamp = 61_001;
      expect(health.isEligible("opencode/first/mini")).toBe(true);
    },
  );

  test("a model failure does not cool down its account's other models", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "claude/haiku",
      independenceClass: "anthropic",
      category: "model_unavailable",
      source: "turn",
      evidenceRef: "turn:model",
    });
    expect(health.isEligible("claude/haiku")).toBe(false);
    expect(health.isEligible("claude/another-model")).toBe(true);
  });

  test("a bare aggregator binding cannot invent an account boundary", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "pi/minimax/flash",
      independenceClass: "minimax",
      category: "quota",
      source: "turn",
      evidenceRef: "turn:account",
    });
    expect(health.isEligible("pi/unscoped-flash")).toBe(false);
  });

  test("native model namespaces do not create another login", () => {
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "claude/vendor/haiku",
      independenceClass: "anthropic",
      category: "quota",
      source: "turn",
      evidenceRef: "turn:account",
    });
    expect(health.isEligible("claude/other-vendor/mini")).toBe(false);
  });
  test("recognizes a model capacity failure without treating ordinary discussion as an outage", () => {
    for (const error of [
      "[System Error] Selected model is at capacity. Please try a different model.",
      "The requested model is temporarily overloaded. Try again later.",
    ]) {
      expect(classifyProviderFailure({ status: "error", error, source: "turn" })).toBe("service");
    }
    for (const error of [
      "We should monitor whether the selected model is at capacity.",
      "The model is at capacity planning review, and implementation is complete.",
      "No available model matches the requested context capacity.",
    ]) {
      expect(classifyProviderFailure({ status: "error", error, source: "turn" })).toBe("unknown");
    }
  });

  test("actual quota and unsupported-model responses classify without leaking raw provider text", () => {
    expect(
      classifyProviderFailure({
        status: "idle",
        error:
          "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "idle",
        error:
          "YOU’RE OUT OF USAGE CREDITS. SWITCH TO ANOTHER MODEL, OR MANAGE USAGE CREDITS AT CLAUDE.AI/SETTINGS/USAGE?FROM=CC_CLI_LIMIT_MESSAGE, TO CONTINUE.",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "permission",
        error:
          "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
        source: "turn",
      }),
    ).toBe("permission");
    expect(
      classifyProviderFailure({
        status: "timeout",
        error:
          "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
        source: "turn",
      }),
    ).toBe("timeout");
    expect(
      classifyProviderFailure({
        status:
          "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
        error: null,
        source: "turn",
      }),
    ).toBe("unknown");
    expect(
      classifyProviderFailure({
        status: "error",
        error:
          "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 7th, 2026 8:48 AM.",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "Balance is too low",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "idle",
        error: "Error: insufficient balance to continue",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "insufficient credits for this model",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "Provider retry (attempt 1): Free usage exceeded, subscribe to Go",
        source: "turn",
      }),
    ).toBe("quota");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.",
        source: "launch",
      }),
    ).toBe("model_unavailable");
    expect(
      classifyProviderFailure({
        status: "idle",
        error: "Not logged in · Please run /login",
        source: "turn",
      }),
    ).toBe("authentication");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "service unavailable 503",
        source: "turn",
      }),
    ).toBe("service");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "Transport closed",
        source: "turn",
      }),
    ).toBe("service");
    expect(
      classifyProviderFailure({
        status: "idle",
        error: "WebSocket connection closed unexpectedly",
        source: "turn",
      }),
    ).toBe("service");
    expect(
      classifyProviderFailure({
        status: "error",
        error: "socket hang up",
        source: "turn",
      }),
    ).toBe("service");

    const quota = sanitizeProviderFailure({
      category: "quota",
      error:
        "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 7th, 2026 8:48 AM.",
    });
    expect(quota).toEqual({
      category: "quota",
      detail: "The provider usage limit was reached.",
      retryAt: null,
      retryHint: "Sep 7th, 2026 8:48 AM",
    });
    expect(JSON.stringify(quota)).not.toContain("chatgpt.com");
  });

  test("provider exhaustion keeps each safe attempt and selects the latest reason", () => {
    expect(
      providerExhaustion([
        {
          binding: "codex/gpt-5.4",
          category: "quota",
          detail: "The provider usage limit was reached.",
          retryAt: null,
          retryHint: "9:48 PM",
        },
        {
          binding: "claude/opus",
          category: "model_unavailable",
          detail: "The selected model is not available for this provider account.",
          retryAt: null,
          retryHint: null,
        },
      ]),
    ).toMatchObject({
      category: "model_unavailable",
      attempts: [{ binding: "codex/gpt-5.4" }, { binding: "claude/opus" }],
    });
  });

  test("quota and logout open a circuit so the next binding skips that provider", () => {
    const capabilities = loadProviderCapabilities();
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      category: "quota",
      source: "turn",
      evidenceRef: "turn:quota",
    });
    expect(
      nextBinding({
        pool: ["codex/gpt-5.4", "claude/opus"],
        attempted: [],
        health,
        capabilities,
      }),
    ).toBe("claude/opus");
    health.observeFailure({
      binding: "claude/opus",
      independenceClass: "anthropic-claude",
      category: "authentication",
      source: "launch",
      evidenceRef: "launch:logout",
    });
    expect(
      nextBinding({
        pool: ["codex/gpt-5.4", "claude/opus"],
        attempted: [],
        health,
        capabilities,
      }),
    ).toBeNull();
  });

  test("one protocol failure does not remove the provider from the later pool", () => {
    const capabilities = loadProviderCapabilities();
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      category: "protocol",
      source: "turn",
      evidenceRef: "turn:fragment",
    });
    expect(health.isEligible("codex/gpt-5.4")).toBe(true);
    expect(
      nextBinding({
        pool: ["codex/gpt-5.4", "claude/opus"],
        attempted: ["claude/opus"],
        health,
        capabilities,
      }),
    ).toBe("codex/gpt-5.4");
    health.observeFailure({
      binding: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      category: "protocol",
      source: "turn",
      evidenceRef: "turn:fragment-2",
    });
    expect(
      nextBinding({
        pool: ["codex/gpt-5.4", "claude/opus"],
        attempted: [],
        health,
        capabilities,
      }),
    ).toBe("claude/opus");
  });

  test("a snapshot quota circuit excludes the account's other model variants", () => {
    const capabilities = loadProviderCapabilities();
    const health = createProviderHealthTracker({ cooldownMs: 60_000, now: () => 1_000 });
    health.observeFailure({
      binding: "claude/claude-fable-5",
      independenceClass: "anthropic-claude",
      category: "quota",
      source: "snapshot",
      evidenceRef: "provider_preflight",
    });
    expect(
      nextBinding({
        pool: [
          "codex/gpt-5.4",
          "claude/claude-fable-5",
          "claude/claude-haiku-4-5",
          "claude/claude-opus-5",
        ],
        attempted: ["claude/claude-fable-5"],
        health,
        capabilities,
      }),
    ).toBe("codex/gpt-5.4");
  });

  test("a disk checkpoint survives a new process-looking load after reboot", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-reboot-"));
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_reboot01",
      epoch: 1,
      revision: 2,
      assembly: softwareApplicationPreset({
        packDigest: `sha256:${"cd".repeat(32)}`,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4"],
        resolvedProviderClasses: { codex: "openai-codex" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      plan: {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [
          {
            stationId: "station_discovery",
            role: "discovery",
            skillId: "product-discovery",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            providerPin: "preferred",
            authority: "read",
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
      goal: "Build an app",
      cwd: root,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "codex/gpt-5.4",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "started",
          generation: 1,
          attempts: 1,
        },
      ],
      commandIds: [],
      engineFacts: ["accepted", "queued", "started", "checkpointed"],
    };
    persistNativeCheckpointSync(root, checkpoint);
    const loaded = await loadNativeCheckpoint(root);
    expect(loaded?.factoryId).toBe("factory_reboot01");
    expect(loaded?.tasks[0]?.status).toBe("started");
    // Software application runs one writer at a time; the reloaded run keeps that limit.
    expect(loaded?.assembly.limits.maxConcurrentWriters).toBe(1);
    expect(loaded?.assembly.limits).toEqual(checkpoint.assembly.limits);
    const raw = await readFile(path.join(root, "engine-checkpoint.json"), "utf8");
    expect(raw).toContain("factory_reboot01");
  });
});
