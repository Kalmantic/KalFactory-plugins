import type { FactoryAssemblyV1 } from "../contracts.shared";
import type { PackDigest, ProviderModelRef } from "../ids.shared";
import { greenfieldLimits } from "../modes/greenfield-product.shared";
import { pullRequestLimits } from "../modes/pull-request.shared";

export interface AssemblyPresetInput {
  packDigest: PackDigest;
  defaultMakerProvider: ProviderModelRef;
  documentationProvider: ProviderModelRef;
  providerPool: ProviderModelRef[];
  providerSelection?: FactoryAssemblyV1["providerSelection"];
  resolvedProviderClasses: Record<string, string>;
  governorModeId: string;
  makerModeId: string;
  checkerModeId: string;
}

function sharedAssembly(
  input: AssemblyPresetInput,
): Omit<FactoryAssemblyV1, "id" | "mode" | "pack" | "limits"> {
  return {
    schemaVersion: 1,
    executionPolicyVersion: 1,
    packDigest: input.packDigest,
    workflow: "adaptive-software.v1",
    engine: "native.v1",
    governor: "adaptive-governor.v1",
    governorProvider: "auto",
    verification: "verified-delivery.v1",
    knowledge: "openwiki.v1",
    dependencyPolicy: "mit-first-reuse.v1",
    providerPool: input.providerPool,
    ...(input.providerSelection ? { providerSelection: input.providerSelection } : {}),
    defaultMakerProvider: input.defaultMakerProvider,
    documentationProvider: input.documentationProvider,
    resolvedProviderClasses: input.resolvedProviderClasses,
    formation: { mode: "hybrid", pinnedStations: [] },
    assurance: { mode: "auto", allowSinglePathFallback: true },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 3,
      providerCooldownSeconds: 300,
    },
    recoveryStore: "local-fs.v1",
    authority: {
      governorModeId: input.governorModeId,
      makerModeId: input.makerModeId,
      checkerModeId: input.checkerModeId,
    },
  };
}

export function softwareApplicationPreset(input: AssemblyPresetInput): FactoryAssemblyV1 {
  return {
    ...sharedAssembly(input),
    id: "software-application.v1",
    mode: "greenfield_product",
    pack: "software-application.v1",
    limits: {
      ...greenfieldLimits(),
      // One writer at a time reduces worktree pile-up and transport races on long graphs.
      maxConcurrentWriters: 1,
      maxConcurrentStations: 2,
    },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 4,
      providerCooldownSeconds: 180,
    },
  };
}

export function appMakerCheckerPreset(input: AssemblyPresetInput): FactoryAssemblyV1 {
  return {
    ...sharedAssembly(input),
    id: "app-maker-checker.v1",
    mode: "greenfield_product",
    pack: "app-maker-checker.v1",
    limits: { ...greenfieldLimits(), maxConcurrentWriters: 3 },
  };
}

export function softwarePrPreset(input: AssemblyPresetInput): FactoryAssemblyV1 {
  return {
    ...sharedAssembly(input),
    id: "software-pr.v1",
    mode: "pull_request",
    pack: "pull-request.v1",
    limits: pullRequestLimits(),
  };
}

export function softwarePrShapedPreset(input: AssemblyPresetInput): FactoryAssemblyV1 {
  return {
    ...sharedAssembly(input),
    id: "software-pr-shaped.v1",
    mode: "pull_request",
    pack: "pull-request-shaped.v1",
    limits: pullRequestLimits(),
  };
}
