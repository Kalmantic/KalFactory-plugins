import type { FactoryImpactResult } from "./factory-impact.shared";

export type FactoryImpactAudience = "developer" | "cto" | "ceo" | "sources";
export type FactoryImpactCoverage = FactoryImpactResult["current"]["coverage"];

export const FACTORY_IMPACT_SCOPE_LABEL = "Selected host";

export interface FactoryImpactAudienceCopy {
  label: string;
  description: string;
}

export const factoryImpactAudienceCopy: Record<FactoryImpactAudience, FactoryImpactAudienceCopy> = {
  developer: {
    label: "Developer",
    description:
      "Factory attention and review activity on the selected host, not individual productivity.",
  },
  cto: {
    label: "CTO",
    description:
      "Factory worker occupancy and review evidence on the selected host, not team-wide analytics.",
  },
  ceo: {
    label: "CEO",
    description:
      "Factory delivery and recorded review activity on the selected host, not company-wide results.",
  },
  sources: {
    label: "Sources",
    description:
      "What the selected host's Impact view observes and which records it does not collect.",
  },
};

export type FactoryImpactMetricId =
  | "needs_attention"
  | "provider_waits"
  | "delivered_runs"
  | "first_pass_accepted_gates"
  | "occupied_slots"
  | "accepted_gates"
  | "review_bounces"
  | "saved_factories"
  | "reported_runs";

interface MetricDefinition {
  label: string;
  detail: string;
}

interface CurrentMetricDefinition extends MetricDefinition {
  scope: "current";
  field: Exclude<keyof FactoryImpactResult["current"], "coverage">;
}

interface ReviewMetricDefinition extends MetricDefinition {
  scope: "review_window";
  field: Exclude<keyof FactoryImpactResult["reviews"], "coverage">;
}

const metricDefinitions: Record<
  FactoryImpactMetricId,
  CurrentMetricDefinition | ReviewMetricDefinition
> = {
  needs_attention: {
    label: "Factories needing attention",
    scope: "current",
    field: "needsAttention",
    detail: "Known Factories with a failed or waiting status, or an agent needing attention.",
  },
  provider_waits: {
    label: "Factories waiting for a provider",
    scope: "current",
    field: "providerWaits",
    detail: "A subset of attention counts; this counts waiting Factories, not waiting time.",
  },
  delivered_runs: {
    label: "Delivered Factory runs",
    scope: "current",
    field: "delivered",
    detail:
      "Known verified, verified-with-gaps, or single-path deliveries; these are not merged PRs.",
  },
  first_pass_accepted_gates: {
    label: "First-pass accepted Factory gates",
    scope: "review_window",
    field: "firstPassAcceptedGates",
    detail:
      "Accepted Factory review gates with no recorded bounce, not GitHub first-review acceptance.",
  },
  occupied_slots: {
    label: "Occupied Factory worker slots",
    scope: "current",
    field: "occupyingSlots",
    detail:
      "Known Factories currently occupying a worker slot; this does not measure team capacity.",
  },
  accepted_gates: {
    label: "Accepted Factory review gates",
    scope: "review_window",
    field: "acceptedGates",
    detail: "Accepted gates in readable run-bound reports, not human PR approvals.",
  },
  review_bounces: {
    label: "Factory review bounces",
    scope: "review_window",
    field: "reviewBounces",
    detail:
      "Recorded Factory review corrections, not a PR rejection rate or measured quality improvement.",
  },
  saved_factories: {
    label: "Saved Factories",
    scope: "current",
    field: "savedFactories",
    detail: "Known saved Factories on the selected host, not licensed or active developers.",
  },
  reported_runs: {
    label: "Factory runs with review reports",
    scope: "review_window",
    field: "reportedRuns",
    detail:
      "Eligible delivered runs with readable run-bound reports, not shipped features or merged PRs.",
  },
};

const audienceMetrics: Record<FactoryImpactAudience, readonly FactoryImpactMetricId[]> = {
  developer: ["needs_attention", "provider_waits", "delivered_runs", "first_pass_accepted_gates"],
  cto: ["occupied_slots", "needs_attention", "accepted_gates", "review_bounces"],
  ceo: ["saved_factories", "delivered_runs", "reported_runs", "needs_attention"],
  sources: [],
};

export interface FactoryImpactMetric {
  id: FactoryImpactMetricId;
  label: string;
  value: number | null;
  valueLabel: string;
  coverage: FactoryImpactCoverage;
  scope: "current" | "review_window";
  scopeLabel: string;
  detail: string;
}

export interface FactoryImpactCountInput {
  value: number;
  coverage: FactoryImpactCoverage;
}

export function formatFactoryImpactCount({ value, coverage }: FactoryImpactCountInput): string {
  if (coverage === "unavailable") return "Unavailable";
  if (coverage === "partial") return `At least ${value}`;
  return String(value);
}

export function factoryImpactMetrics(
  result: FactoryImpactResult,
  audience: FactoryImpactAudience,
): FactoryImpactMetric[] {
  return audienceMetrics[audience].map((id) => {
    const definition = metricDefinitions[id];
    let count: number;
    let coverage: FactoryImpactCoverage;
    let scopeLabel: string;
    if (definition.scope === "current") {
      count = result.current[definition.field];
      coverage = result.current.coverage;
      scopeLabel = "Current snapshot";
    } else {
      count = result.reviews[definition.field];
      coverage = result.reviews.coverage;
      scopeLabel = "30-day run-start window";
    }
    const value = coverage === "unavailable" ? null : count;
    return {
      id,
      label: definition.label,
      value,
      valueLabel: formatFactoryImpactCount({ value: count, coverage }),
      coverage,
      scope: definition.scope,
      scopeLabel,
      detail: definition.detail,
    };
  });
}

export interface FactoryImpactShareInput {
  numerator: number;
  denominator: number;
  coverage: FactoryImpactCoverage;
}

export interface FactoryImpactShare {
  numerator: number;
  denominator: number;
  fraction: number;
  label: string;
}

export function factoryImpactShare({
  numerator,
  denominator,
  coverage,
}: FactoryImpactShareInput): FactoryImpactShare | null {
  if (coverage !== "complete") return null;
  const validCounts = Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator);
  const validDenominator = denominator > 0 && numerator >= 0 && numerator <= denominator;
  if (!validCounts || !validDenominator) return null;
  return {
    numerator,
    denominator,
    fraction: numerator / denominator,
    label: `${numerator} of ${denominator}`,
  };
}

export type FactoryImpactSourceId =
  | "factory_inventory"
  | "factory_reviews"
  | "token_ledger"
  | "github_history"
  | "evals_learning"
  | "organization"
  | "billing";

export interface FactoryImpactSourceDescriptor {
  id: FactoryImpactSourceId;
  label: string;
  status: "observed" | "partial" | "unavailable" | "not_collected" | "not_connected";
  statusLabel: string;
  coverage: FactoryImpactCoverage | null;
  detail: string;
}

const sourceCoverage: Record<
  FactoryImpactCoverage,
  Pick<FactoryImpactSourceDescriptor, "status" | "statusLabel">
> = {
  complete: { status: "observed", statusLabel: "Observed" },
  partial: { status: "partial", statusLabel: "Partial" },
  unavailable: { status: "unavailable", statusLabel: "Unavailable" },
};

export function factoryImpactSources(result: FactoryImpactResult): FactoryImpactSourceDescriptor[] {
  return [
    {
      id: "factory_inventory",
      label: "Factory inventory",
      ...sourceCoverage[result.current.coverage],
      coverage: result.current.coverage,
      detail:
        "Current saved Factory status, worker occupancy, attention, and provider-wait counts on the selected host. Incomplete reads remain qualified counts.",
    },
    {
      id: "factory_reviews",
      label: "Factory review reports",
      ...sourceCoverage[result.reviews.coverage],
      coverage: result.reviews.coverage,
      detail:
        "Run-bound reports for eligible delivered Factories started in the past 30 days. Legacy runs without reliable start metadata are excluded. Factory review gates are not GitHub first-review acceptance.",
    },
    {
      id: "token_ledger",
      label: "Agent token usage",
      status: "not_collected",
      statusLabel: "Not collected",
      coverage: null,
      detail:
        "Impact does not collect a durable, attributed token ledger. Provider usage hints do not establish historical totals, cost, or tokens per PR.",
    },
    {
      id: "github_history",
      label: "GitHub merged-PR history",
      status: "not_collected",
      statusLabel: "Not collected",
      coverage: null,
      detail:
        "Impact does not collect merged-PR history, developer baselines, or review-wait intervals. This is not a GitHub authentication check; PR intake access does not establish analytics coverage.",
    },
    {
      id: "evals_learning",
      label: "Evals and learning reuse",
      status: "not_collected",
      statusLabel: "Not collected",
      coverage: null,
      detail:
        "Factory review and context-handoff receipts are not an eval registry or cross-run knowledge-reuse log. Impact does not measure learned-item reuse or time and quality uplift.",
    },
    {
      id: "organization",
      label: "Developer and organization identities",
      status: "not_collected",
      statusLabel: "Not collected",
      coverage: null,
      detail:
        "Impact does not collect confirmed developer identities, licenses, team membership, or organization analytics permissions. Every perspective uses the same selected host.",
    },
    {
      id: "billing",
      label: "Billing and spend",
      status: "not_connected",
      statusLabel: "Not connected",
      coverage: null,
      detail:
        "No billing connector or spend records are exposed to Impact. Cost per delivered run or merged PR is not calculated or estimated.",
    },
  ];
}
