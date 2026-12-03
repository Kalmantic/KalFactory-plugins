import { describe, expect, test } from "vitest";
import { softwarePrPreset } from "../assemblies/presets.shared";
import type { ProviderModelRef } from "../ids.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { formTeam } from "./form-team.shared";

describe("formTeam OpenCode independence", () => {
  test.each([
    ["claude/opus", "anthropic-claude"],
    ["cursor/composer-2.5", "cursor-agent"],
  ] as const)("forms an independent OpenCode + %s maker/checker team", async (peer, peerClass) => {
    const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const capabilities = loadProviderCapabilities();
    const classes = resolveProviderClasses(capabilities);
    const opencode = "opencode/anthropic/claude-sonnet-4" as ProviderModelRef;
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: opencode,
      documentationProvider: opencode,
      providerPool: [opencode, peer],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });

    const result = formTeam({
      pack: loaded.pack,
      assembly,
      bindings: [
        { provider: opencode, independenceClass: classes.opencode, healthy: true },
        { provider: peer, independenceClass: peerClass, healthy: true },
      ],
    });

    expect(result.plan.resolvedAssurance).toBe("independent");
    expect(result.plan.stations.find((station) => station.role === "implementation")).toMatchObject(
      { provider: opencode, independenceClass: "opencode-agent" },
    );
    expect(result.plan.stations.find((station) => station.role === "checking")).toMatchObject({
      provider: peer,
      independenceClass: peerClass,
      reviewsOutput: "implementation",
    });
  });

  test("does not pick Codex GPT 5.4 as checker just because it is first in the pool", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const capabilities = loadProviderCapabilities();
    const classes = resolveProviderClasses(capabilities);
    const fable = "claude/claude-fable-5" as ProviderModelRef;
    const gpt54 = "codex/gpt-5.4" as ProviderModelRef;
    const gpt55 = "codex/gpt-5.5" as ProviderModelRef;
    const spark = "codex/gpt-5.3-codex-spark" as ProviderModelRef;
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: fable,
      documentationProvider: fable,
      providerPool: [gpt54, fable, spark, gpt55],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const result = formTeam({
      pack: loaded.pack,
      assembly,
      bindings: [
        { provider: gpt54, independenceClass: classes.codex, healthy: true },
        { provider: fable, independenceClass: classes.claude, healthy: true },
        { provider: spark, independenceClass: classes.codex, healthy: true },
        { provider: gpt55, independenceClass: classes.codex, healthy: true },
      ],
    });
    expect(result.plan.stations.find((station) => station.role === "checking")?.provider).toBe(
      gpt55,
    );
  });

  test("uses a preferred checker when it is a different class", async () => {
    const loaded = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const capabilities = loadProviderCapabilities();
    const classes = resolveProviderClasses(capabilities);
    const fable = "claude/claude-fable-5" as ProviderModelRef;
    const gpt55 = "codex/gpt-5.5" as ProviderModelRef;
    const spark = "codex/gpt-5.3-codex-spark" as ProviderModelRef;
    const assembly = softwarePrPreset({
      packDigest: loaded.digest,
      defaultMakerProvider: fable,
      documentationProvider: fable,
      providerPool: [fable, spark, gpt55],
      resolvedProviderClasses: classes,
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const bindings = [
      { provider: fable, independenceClass: classes.claude, healthy: true },
      { provider: spark, independenceClass: classes.codex, healthy: true },
      { provider: gpt55, independenceClass: classes.codex, healthy: true },
    ];
    const preferred = formTeam({
      pack: loaded.pack,
      assembly,
      bindings,
      preferredCheckerProvider: spark,
    });
    expect(preferred.plan.stations.find((station) => station.role === "checking")?.provider).toBe(
      spark,
    );
    const ignored = formTeam({
      pack: loaded.pack,
      assembly,
      bindings,
      preferredCheckerProvider: fable,
    });
    expect(ignored.plan.stations.find((station) => station.role === "checking")?.provider).toBe(
      gpt55,
    );
  });
});
