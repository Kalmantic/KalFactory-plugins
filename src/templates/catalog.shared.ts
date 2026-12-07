import type {
  FactoryDependencyV1,
  FactoryTemplateCatalogEntry,
  FactoryTemplateStationV1,
  FactoryTemplateV1,
} from "./template.shared";
import { validateFactoryTemplate } from "./validate.shared";
import { withBuiltinStationLens } from "./station-lenses.shared";

type StationInput = Omit<FactoryTemplateStationV1, "binding" | "checks" | "modelChoice"> & {
  packRole?: string;
  checks?: string[];
};

function station(input: StationInput): FactoryTemplateStationV1 {
  return {
    id: input.id,
    name: input.name,
    role: input.role,
    instructions: withBuiltinStationLens(input.instructions, input.packRole),
    authority: input.authority,
    binding: input.packRole ? { kind: "pack_role", role: input.packRole } : { kind: "general" },
    checks: input.checks ?? [],
  };
}

function withVisibleChecklist(instruction: string, pages: string): string {
  return `${instruction} Tick the ## Checklist on ${pages} as items land.`;
}

function chain(ids: readonly string[]): FactoryDependencyV1[] {
  return ids.slice(1).map((to, index) => ({ from: ids[index], to, condition: "success" }));
}

function layout(ids: readonly string[]): FactoryTemplateV1["layout"] {
  return Object.fromEntries(ids.map((id, column) => [id, { column, order: 0 }]));
}

const SOFTWARE_IDS = [
  "discovery",
  "research",
  "design",
  "approach",
  "approach_review",
  "architecture",
  "architecture_review",
  "implementation",
  "integration",
  "checking",
  "documentation",
  "handoff",
] as const;

export const SOFTWARE_APPLICATION_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "software-application.v1",
  revision: 3,
  name: "Software application",
  description: "Shape, build, visually inspect, verify, document, and hand off a working app.",
  origin: { kind: "builtin" },
  executionProfile: "software-delivery.v1",
  target: "new_workspace",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "discovery",
      name: "Product discovery",
      role: "maker",
      authority: "read",
      packRole: "discovery",
      instructions: withVisibleChecklist(
        "Decipher the Factory goal into audience, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md. Do not write app source, design, or architecture.",
        "docs/requirements.md and docs/test-cases.md",
      ),
    }),
    station({
      id: "research",
      name: "Research",
      role: "maker",
      authority: "network_read",
      packRole: "research",
      instructions:
        "Research the users, problem, market or category, comparable products, platform and accessibility norms, existing brand sources, and suitable components for those jobs. Cite sources, separate observations from assumptions, and record gaps. Do not choose the final visual direction or write app source.",
    }),
    station({
      id: "design",
      name: "Experience design",
      role: "maker",
      authority: "read",
      packRole: "design",
      instructions: withVisibleChecklist(
        "Write docs/design.md for the primary journey, states, and visual direction. Do not rewrite requirements or implement the app.",
        "docs/design.md",
      ),
    }),
    station({
      id: "approach",
      name: "Approach",
      role: "maker",
      authority: "read",
      packRole: "approach",
      instructions: withVisibleChecklist(
        "Write docs/plan.md as an implementation-ready sequence tied to the named tests. Do not code or redesign.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "approach_review",
      name: "Approach check",
      role: "checker",
      authority: "verify",
      packRole: "approachReview",
      checks: ["approach"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently check the approach. Bounce on missing outcomes or unverifiable checks. Do not author product files.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "architecture",
      name: "Architecture",
      role: "maker",
      authority: "read",
      packRole: "architecture",
      instructions: withVisibleChecklist(
        "Write architecture notes and the existing contract file: boundaries, ownership, interfaces, and verification. Do not rewrite UI or invent a new product.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "architecture_review",
      name: "Architecture check",
      role: "checker",
      authority: "verify",
      packRole: "architectureReview",
      checks: ["architecture"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently verify the architecture is safe to build. Bounce on missing seams or unverifiable contracts. Do not author product files.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "implementation",
      name: "Implementation",
      role: "maker",
      authority: "write",
      packRole: "implementation",
      instructions: withVisibleChecklist(
        "Build the app and tests/ for the current slice. Do not re-plan or replace the reviewed design.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "integration",
      name: "Integration",
      role: "maker",
      authority: "write",
      packRole: "integration",
      instructions: withVisibleChecklist(
        "Wire a runnable app with a start command. Do not add new features.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "checking",
      name: "Product check",
      role: "checker",
      authority: "verify",
      packRole: "checking",
      checks: ["integration"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently run the app, inspect wide and compact UI, and reject missing evidence. Do not author product files. Prefer host-browser verification; if Chrome is missing, name that blocker.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "documentation",
      name: "Documentation",
      role: "maker",
      authority: "write",
      packRole: "documentation",
      instructions: withVisibleChecklist(
        "Write docs/verification.md for the delivered product, operation, and verified behavior. Do not rebuild the app.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "handoff",
      name: "Handoff",
      role: "maker",
      authority: "read",
      packRole: "handoff",
      instructions: withVisibleChecklist(
        "Write docs/handoff.md with runnable actions and the final evidence summary. Do not rebuild the app.",
        "docs/handoff.md",
      ),
    }),
  ],
  dependencies: chain(SOFTWARE_IDS),
  layout: layout(SOFTWARE_IDS),
  // Prefer serial writers on this long graph so a transport drop does not orphan parallel worktrees.
  limits: { maxConcurrentStations: 2, stationTimeoutMinutes: null },
};

const PULL_REQUEST_IDS = [
  "scope",
  "design",
  "approach",
  "approach_review",
  "implementation",
  "product_check",
] as const;

export const PULL_REQUEST_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "pull-request-template.v1",
  revision: 3,
  name: "Pull request",
  description: "Scope a pull request, implement the change, and independently verify it.",
  origin: { kind: "builtin" },
  executionProfile: "software-delivery.v1",
  target: "pull_request",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "scope",
      name: "Scope",
      role: "maker",
      authority: "read",
      packRole: "discovery",
      instructions: withVisibleChecklist(
        "Inspect the pull request and decipher intended behavior, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md for that scoped change. Do not write app source.",
        "docs/requirements.md and docs/test-cases.md",
      ),
    }),
    station({
      id: "design",
      name: "Experience design",
      role: "maker",
      authority: "read",
      packRole: "design",
      instructions: withVisibleChecklist(
        "Write docs/design.md for the scoped journey and states, preserving the current product identity unless the approved goal explicitly requests redesign. Own no product source.",
        "docs/design.md",
      ),
    }),
    station({
      id: "approach",
      name: "Approach",
      role: "maker",
      authority: "read",
      packRole: "approach",
      instructions: withVisibleChecklist(
        "Consume the approved docs/design.md and write docs/plan.md for the change and the evidence needed to prove it. Do not code or redesign.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "approach_review",
      name: "Approach check",
      role: "checker",
      authority: "verify",
      packRole: "approachReview",
      checks: ["approach"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently evaluate whether the approach implements the approved design before implementation. Do not author or replace the design or product files.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "implementation",
      name: "Implementation",
      role: "maker",
      authority: "write",
      packRole: "implementation",
      instructions: withVisibleChecklist(
        "Implement the reviewed approach and design, with regression coverage in tests/. Do not re-plan or replace the reviewed design.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "product_check",
      name: "Product check",
      role: "checker",
      authority: "verify",
      packRole: "checking",
      checks: ["implementation"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently exercise the changed behavior, run regression tests, and inspect user-facing changes. Do not author product files.",
        "docs/verification.md",
      ),
    }),
  ],
  dependencies: chain(PULL_REQUEST_IDS),
  layout: layout(PULL_REQUEST_IDS),
  limits: { maxConcurrentStations: 3, stationTimeoutMinutes: null },
};

export const PULL_REQUEST_SHAPED_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "intake-recommended-pr.v1",
  revision: 1,
  name: "Planner-shaped pull request",
  description: "A planner-sized Maker and Checker team for an approved pull request.",
  origin: { kind: "user", basedOn: "pull-request-shaped.v1" },
  executionProfile: "software-delivery.v1",
  target: "pull_request",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "maker",
      name: "Maker",
      role: "maker",
      authority: "write",
      packRole: "implementation",
      instructions:
        "Implement the approved pull-request brief in the checked-out branch, with regression coverage. Stay inside the reviewed scope and keep the branch review-ready.",
    }),
    station({
      id: "checker",
      name: "Checker",
      role: "checker",
      authority: "verify",
      packRole: "checking",
      checks: ["maker"],
      instructions:
        "Verdict only. Independently verify the approved pull-request behavior, run regression tests, and inspect user-facing changes. Do not author product files.",
    }),
  ],
  dependencies: chain(["maker", "checker"]),
  layout: layout(["maker", "checker"]),
  limits: { maxConcurrentStations: 1, stationTimeoutMinutes: null },
};

export const REQUIREMENT_PR_TEMPLATE: FactoryTemplateV1 = {
  ...PULL_REQUEST_TEMPLATE,
  id: "requirement-pr-template.v1",
  revision: 3,
  name: "Requirement change",
  description:
    "Turn a requirement into a review-ready change with independent Maker and Checker review.",
  target: "existing_workspace",
  stations: [
    station({
      id: "scope",
      name: "Scope",
      role: "maker",
      authority: "read",
      packRole: "discovery",
      instructions: withVisibleChecklist(
        "Read the requirement and the current folder. Decipher intended behavior, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md. There may be no GitHub pull request yet. Do not write app source.",
        "docs/requirements.md and docs/test-cases.md",
      ),
    }),
    station({
      id: "design",
      name: "Experience design",
      role: "maker",
      authority: "read",
      packRole: "design",
      instructions: withVisibleChecklist(
        "Write docs/design.md for the requirement's journey and states, preserving the current product identity unless the approved goal explicitly requests redesign. Own no product source.",
        "docs/design.md",
      ),
    }),
    station({
      id: "approach",
      name: "Approach",
      role: "maker",
      authority: "read",
      packRole: "approach",
      instructions: withVisibleChecklist(
        "Consume the approved docs/design.md and write docs/plan.md for the change and the evidence needed to prove it. Do not code or redesign.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "approach_review",
      name: "Approach check",
      role: "checker",
      authority: "verify",
      packRole: "approachReview",
      checks: ["approach"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently evaluate whether the approach implements the approved design before implementation. Do not author or replace the design or product files.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "implementation",
      name: "Implementation",
      role: "maker",
      authority: "write",
      packRole: "implementation",
      instructions: withVisibleChecklist(
        "Implement the reviewed approach and design, with regression coverage in tests/. Do not re-plan or replace the reviewed design.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "product_check",
      name: "Product check",
      role: "checker",
      authority: "verify",
      packRole: "checking",
      checks: ["implementation"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently exercise the changed behavior, run regression tests, and inspect user-facing changes. Do not author product files.",
        "docs/verification.md",
      ),
    }),
  ],
};

const MAINTENANCE_IDS = [
  "inspect",
  "design",
  "plan",
  "plan_check",
  "fix",
  "product_check",
] as const;

export const MAINTENANCE_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "maintenance.v1",
  revision: 3,
  name: "Maintenance",
  description: "Inspect an existing codebase, make a bounded fix, and independently verify it.",
  origin: { kind: "builtin" },
  executionProfile: "software-delivery.v1",
  target: "existing_workspace",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "inspect",
      name: "Inspect",
      role: "maker",
      authority: "read",
      packRole: "discovery",
      instructions: withVisibleChecklist(
        "Inspect the existing project and decipher the smallest bounded maintenance outcome into jobs, constraints, and evidence. Write docs/requirements.md and docs/test-cases.md. Do not write app source.",
        "docs/requirements.md and docs/test-cases.md",
      ),
    }),
    station({
      id: "design",
      name: "Experience design",
      role: "maker",
      authority: "read",
      packRole: "design",
      instructions: withVisibleChecklist(
        "Write docs/design.md for the bounded maintenance journey and states, preserving the current product identity unless the approved goal explicitly requests redesign. Own no product source.",
        "docs/design.md",
      ),
    }),
    station({
      id: "plan",
      name: "Plan",
      role: "maker",
      authority: "read",
      packRole: "approach",
      instructions: withVisibleChecklist(
        "Consume the approved docs/design.md and write docs/plan.md for the change, regression coverage, and proof. Do not code or redesign.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "plan_check",
      name: "Plan check",
      role: "checker",
      authority: "verify",
      packRole: "approachReview",
      checks: ["plan"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently evaluate whether the maintenance plan implements the approved design before files are changed. Do not author or replace the design or product files.",
        "docs/verification.md",
      ),
    }),
    station({
      id: "fix",
      name: "Fix",
      role: "maker",
      authority: "write",
      packRole: "implementation",
      instructions: withVisibleChecklist(
        "Implement the bounded fix from the reviewed plan and design, with its regression tests. Do not re-plan or replace the reviewed design.",
        "docs/plan.md",
      ),
    }),
    station({
      id: "product_check",
      name: "Product check",
      role: "checker",
      authority: "verify",
      packRole: "checking",
      checks: ["fix"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently reproduce the original issue, verify the fix and regressions, and inspect user-facing changes. Do not author product files.",
        "docs/verification.md",
      ),
    }),
  ],
  dependencies: chain(MAINTENANCE_IDS),
  layout: layout(MAINTENANCE_IDS),
  limits: { maxConcurrentStations: 3, stationTimeoutMinutes: null },
};

const APP_MAKER_CHECKER_IDS = ["maker", "checker"] as const;

export const APP_MAKER_CHECKER_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "app-maker-checker.v1",
  revision: 3,
  name: "Simple app",
  description: "Build, test, visually inspect, document, and independently check a working app.",
  origin: { kind: "builtin" },
  executionProfile: "app-maker-checker.v1",
  target: "new_workspace",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "maker",
      name: "Maker",
      role: "maker",
      authority: "write",
      packRole: "implementation",
      instructions: withVisibleChecklist(
        "Build the app and tests/ for this slice. Do not re-plan or replace an existing design.",
        "docs/plan.md, docs/design.md, and docs/test-cases.md",
      ),
    }),
    station({
      id: "checker",
      name: "Checker",
      role: "checker",
      authority: "verify",
      packRole: "checking",
      checks: ["maker"],
      instructions: withVisibleChecklist(
        "Verdict only. Independently verify the original user intent, run the app and tests, and inspect design fit. Do not author product files. Prefer host-browser verification; if Chrome is missing, name that blocker.",
        "docs/verification.md",
      ),
    }),
  ],
  dependencies: chain(APP_MAKER_CHECKER_IDS),
  layout: layout(APP_MAKER_CHECKER_IDS),
  limits: { maxConcurrentStations: 1, stationTimeoutMinutes: null },
};

const MARKETING_IDS = ["market_research", "campaign", "campaign_check"] as const;

export const MARKETING_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "marketing.v1",
  revision: 1,
  name: "Marketing",
  description: "Research an audience, create a campaign, and independently review it.",
  origin: { kind: "builtin" },
  executionProfile: "general.v1",
  target: "new_workspace",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "market_research",
      name: "Market research",
      role: "maker",
      authority: "read",
      instructions: "Research the audience, positioning, channels, and source evidence.",
    }),
    station({
      id: "campaign",
      name: "Campaign maker",
      role: "maker",
      authority: "write",
      instructions: "Create campaign assets against the approved research and brief.",
    }),
    station({
      id: "campaign_check",
      name: "Campaign check",
      role: "checker",
      authority: "verify",
      checks: ["campaign"],
      instructions:
        "Verdict only. Independently check the campaign against the brief and evidence. Do not author campaign files.",
    }),
  ],
  dependencies: chain(MARKETING_IDS),
  layout: layout(MARKETING_IDS),
  limits: { maxConcurrentStations: 3, stationTimeoutMinutes: null },
};

const BLANK_IDS = ["maker", "checker"] as const;

export const BLANK_TEMPLATE: FactoryTemplateV1 = {
  schemaVersion: 1,
  executionPolicyVersion: 1,
  id: "blank.v1",
  revision: 1,
  name: "Blank",
  description: "A Maker and Checker starting point for a purpose you define.",
  origin: { kind: "builtin" },
  executionProfile: "general.v1",
  target: "new_workspace",
  defaultModelChoice: { mode: "auto" },
  stations: [
    station({
      id: "maker",
      name: "Maker",
      role: "maker",
      authority: "write",
      instructions: "Produce the requested outcome and evidence.",
    }),
    station({
      id: "checker",
      name: "Checker",
      role: "checker",
      authority: "verify",
      checks: ["maker"],
      instructions:
        "Verdict only. Independently check the outcome and return concrete findings. Do not author product files.",
    }),
  ],
  dependencies: chain(BLANK_IDS),
  layout: layout(BLANK_IDS),
  limits: { maxConcurrentStations: 2, stationTimeoutMinutes: null },
};

export const BUILTIN_FACTORY_TEMPLATES: readonly FactoryTemplateV1[] = [
  APP_MAKER_CHECKER_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  MARKETING_TEMPLATE,
  BLANK_TEMPLATE,
];

export function builtinFactoryTemplate(id: string): FactoryTemplateV1 | null {
  return BUILTIN_FACTORY_TEMPLATES.find((template) => template.id === id) ?? null;
}

export function catalogEntry(template: FactoryTemplateV1): FactoryTemplateCatalogEntry {
  const validation = validateFactoryTemplate(template);
  const runnable = validation.runnable;
  const firstError = validation.issues.find((issue) => issue.severity === "error");
  return {
    template,
    readonly: template.origin.kind === "builtin",
    runnable,
    previewReason: runnable
      ? null
      : (firstError?.message ?? "This execution profile is available as a preview."),
  };
}
