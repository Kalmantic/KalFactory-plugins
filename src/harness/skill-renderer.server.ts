import type { ProviderCapability } from "./provider-capabilities.server";
import type { EarlierStation, StationGoalScope } from "../ports.shared";
import { formatEarlierStations, MISSING_UPSTREAM_RULE } from "../execution/earlier-stations.shared";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "../execution/host-browser-verification.shared";
import {
  STATION_CONTRACT_FILES,
  stationContractOutputSchema,
} from "../execution/station-contracts.shared";
import {
  moduleOwnsStartable,
  moduleOwnsTests,
  moduleOwnsUi,
} from "../packs/module-write-scopes.shared";
import { stationChecklistPages } from "../knowledge/station-checklist.shared";
import { stationGoalHeading, stationRoleKeyword } from "./station-role.shared";
import { DEFAULT_VERIFICATION_GUIDANCE } from "../run-prompts/defaults.shared";
import { stationSkillsGuidance, type StationSkill } from "../skills/station-skills.shared";
import {
  CHECKER_ACCEPT_RECEIPT_JSON,
  CHECKER_REJECT_RECEIPT_JSON,
  WRITER_OK_RECEIPT_JSON,
} from "./station-receipts.shared";

/** Only a reviewer of a maker's output bounces it; other stations must not invent hosts. */
const MAKER_BOUNCE =
  "A maker who claimed done without this evidence missed the goal. Name that host (Claude, Codex, or Cursor) in blocking[] and bounce.";

const PRODUCT_USABILITY = [
  "Ship a usable software product a stranger can operate, not a decorative concept or a poster.",
  "Follow the named intent outcomes and their test cases. Do not replace them with a generic form.",
  "Named fields, visible labels, working primary actions, empty and error states — only as they serve those jobs.",
  "The primary journey must complete the stated evidence, a real state change.",
  "The visual direction must fit the user's audience, purpose, content, desired character, and explicit constraints; preserve an existing product's visual language and brand unless redesign is requested.",
  "Research the product context before choosing its design: inspect supplied references and existing brand or design-system files, then use available tools and sources to understand relevant user expectations, workflows, market or category conventions, comparable products, platform norms, and accessibility needs in proportion to the task.",
  "Record source URLs or local paths, observations, and their relevance in docs/design.md or openwiki/design.md. Separate supplied facts and observed evidence from assumptions and unknowns. If research access is unavailable, state the gap and use labeled assumptions; never invent users, sources, competitors, or findings.",
  "The design rationale in docs/design.md or openwiki/design.md should connect the primary job and success evidence to hierarchy, density, typography, semantic color roles, and responsive behavior. Follow your station's authority: reviewers evaluate this rationale, they do not author or overwrite it.",
  "Create a product-specific design system for the approved users and job, covering composition, density, typography, semantic color roles, components, interaction behavior, responsive behavior, and accessibility.",
  "Use deliberate type, color, spacing, focus states, and semantic regions. No fixed palette, font, hero, card grid, or illustration is required across products. Do not randomize colors to manufacture variety.",
  "Factory and OpenFactory quiet-factory styling stops at the orchestration UI. Do not treat its names, logos, Lemon or Tangerine roles, Young Serif, square geometry, layout patterns, an unrelated example, or a familiar combination of warm neutrals, display serif type, thin rules, and oversized whitespace as the product's default identity. Use any of those choices only when the approved brief, existing brand, or research independently supports them; no style is forbidden.",
  "A distinct direction changes composition, information density, typography, and interaction character as appropriate to the job, not only the accent color. Prefer useful, coherent differences over novelty. Keep an explicitly requested brand consistent across runs.",
  "Use imagery only when it serves the job; a focused utility can use no imagery. Respect requested branding, including monochrome or restrained palettes.",
  "A token stylesheet or a generic shell that does not serve the named job is not done.",
  "Cut features rather than ship dead buttons, unlabeled controls, or mock-only data.",
  "Health JSON is not the product UI.",
].join(" ");

const END_TO_END_DELIVERY = [
  "Deliver the complete outcome, not a frontend shell. If the approved outcome requires persistence, backend logic, API integration, authentication, jobs, files, or other non-UI behavior, implement and integrate that path too.",
  "Before choosing what to build, inspect the repository's existing stack, dependencies, conventions, and reusable modules. Prefer the smallest stack that can deliver the outcome reliably, and preserve an existing stack unless the approved brief requires changing it.",
  "For commodity capabilities, research maintained open-source options and reuse a suitable project when its license, security, maintenance, and integration cost fit. Do not hand-roll a well-solved capability merely to avoid a dependency, and do not adopt a heavy framework or service for a small outcome.",
  "Record material stack and reuse decisions in the station's required technical documentation, including dependency source and license when a new dependency is introduced.",
  "Prove the integrated path with the repository's automated tests and a real run or request flow. A visible page, mocked data, or an unconnected component is not completion when the outcome depends on the rest of the stack.",
].join(" ");

function intentCheck(goalScope: StationGoalScope = "station", guidance?: string): string {
  let inspection = [
    "When the product has a UI, start the real app and inspect it in a browser at a wide desktop viewport and a compact mobile viewport.",
    "Exercise the primary interaction and inspect at least one empty or error state; capture screenshots that show the observed result.",
    "Browser inspection is a required UI gate. If no browser can be used, report visual_inspection_unavailable in blocking[] instead of accepting from source, tests, or HTTP responses alone.",
  ];
  if (goalScope === "app_checker_phase_1") {
    inspection = [
      "Inspect the captured implementation, tests and required documentation with read or shell tools before returning a verdict.",
      "The Host owns app startup, browser scenarios, screenshots and wide/compact inspection after your request. Review that evidence in Phase 2.",
      "Do not launch a browser, CDP, Playwright, or desktop automation in Phase 1.",
      "Host-owned checks are pending evidence, not Maker defects. Apply rendered-screen and missing-browser guidance to the later Host receipt, not its expected absence now.",
    ];
  } else if (goalScope === "app_checker_phase_2") {
    inspection = [
      "Review the supplied Host receipt, screenshots, and existing source, test, and documentation evidence.",
      "Do not start or restart the app, launch a browser, CDP, or Playwright, or rerun UI scenarios.",
      "Reject if the retained evidence is incomplete or contradicts an approved outcome; a Host pass does not require acceptance.",
    ];
  }
  return [
    "Check the work against the user's stated outcomes and docs/test-cases.md or openwiki/test-cases.md.",
    "A green host check that misses those jobs is a fail.",
    ...inspection,
    // Settings → Agents → Factory prompts edits this part. The phase rules above, the host
    // request contract and the receipt JSON stay fixed because the runtime parses them.
    guidance?.trim() || DEFAULT_VERIFICATION_GUIDANCE,
  ].join(" ");
}

const CHECKLIST_GUIDANCE = [
  "A visible ## Checklist for this role is already on the docs/ page this station owns.",
  "Tick items as they land. Do not hide the checklist under .openfactory.",
  "After the checked work exists, the last message is the receipt — not the checklist.",
].join(" ");

function receiptSuffix(
  keyword: string | null,
  authority?: string,
  role?: string,
  goalScope: StationGoalScope = "station",
): string {
  if (role === "design") {
    return [
      "When docs/design.md has substantive non-checklist content and the experience receipt exists, the last message is exactly one JSON object with only primaryJourney as a string and exercised as a boolean.",
      'For example: {"primaryJourney":"Complete the primary journey","exercised":true}',
      "A markdown-fenced copy of that same object is accepted. No extra keys.",
    ].join("\n");
  }
  if (authority === "verify" && role === "checking" && goalScope === "app_checker_phase_1") {
    return [
      "Complete Phase 1 only with either a requirement-backed reject receipt or a valid needs_host_verification envelope.",
      "For a requirement-backed product defect, the last message is exactly this object:",
      CHECKER_REJECT_RECEIPT_JSON,
      "A native output format may also require hostVerificationRequest: null on a reject. Never invent a browser request for a product rejection.",
      `Otherwise, the last message is the Phase 1 envelope: verdict needs_host_verification, blocking exactly ${JSON.stringify([HOST_BROWSER_PHASE_1_BLOCKER])}, and hostVerificationRequest.`,
      "Judge outcome evidence from the Then lines in docs/test-cases.md. Hidden intent JSON keeps the outcome ids. A fat statement body is not required when those Then lines exist.",
      "Leave every receipt-dependent verification checklist item pending. Do not send the accept receipt in Phase 1.",
      "Host/browser and independent-review checklist rows in docs/verification.md stay pending until their owning evidence exists. Their pending state alone is not a product defect before Host verification. Do not ask the Maker to tick those rows or treat unavailable future receipts as missing implementation. Reject unsupported claims that these checks already passed; still reject observed source, test and documentation defects.",
      "A markdown-fenced copy of that same object is accepted.",
    ].join("\n");
  }
  if (authority === "verify" && role === "checking" && goalScope === "app_checker_phase_2") {
    return [
      "The supplied host receipt is immutable evidence. Review it without changing or replacing it.",
      "Tick only verification checklist items supported by that receipt and the supplied retained product evidence.",
      "Never request host verification again. Return a fresh final accept or reject.",
      "The last message is exactly this object:",
      CHECKER_ACCEPT_RECEIPT_JSON,
      "or this object:",
      CHECKER_REJECT_RECEIPT_JSON,
      "A markdown-fenced copy of that same object is accepted. No extra keys.",
    ].join("\n");
  }
  if (authority === "verify" && role === "checking") {
    return [
      `When requesting host evidence, the last message is the Phase 1 envelope: verdict needs_host_verification, blocking exactly ${JSON.stringify([HOST_BROWSER_PHASE_1_BLOCKER])}, and hostVerificationRequest.`,
      "Judge outcome evidence from the Then lines in docs/test-cases.md. Hidden intent JSON keeps the outcome ids. A fat statement body is not required when those Then lines exist.",
      "When the work is done, the last message is exactly this object:",
      CHECKER_ACCEPT_RECEIPT_JSON,
      "or this object:",
      CHECKER_REJECT_RECEIPT_JSON,
      "A markdown-fenced copy of that same object is accepted. No extra keys.",
    ].join("\n");
  }
  if (authority === "verify" || keyword === "Check") {
    return [
      "When the work is done, the last message is exactly this object:",
      CHECKER_ACCEPT_RECEIPT_JSON,
      "or this object:",
      CHECKER_REJECT_RECEIPT_JSON,
      "A markdown-fenced copy of that same object is accepted. No extra keys.",
    ].join("\n");
  }
  return [
    "When your files exist, the last message is exactly this object:",
    WRITER_OK_RECEIPT_JSON,
    "A markdown-fenced copy of that same object is accepted. No extra keys.",
  ].join("\n");
}

function stationContractGuidance(role: string | undefined): string | null {
  if (!role) return null;
  const file = STATION_CONTRACT_FILES[role];
  const schema = stationContractOutputSchema(role);
  if (role === "approach") {
    return [
      `Write the canonical approach record to ${file}.`,
      "Its final JSON object records a positive revision_number, implementation_sequence entries with name and result, verification_strategy.required_checks, and blocking.",
    ].join(" ");
  }
  if (role === "design") {
    return [
      `Write the canonical experience receipt to ${file} after docs/design.md has substantive non-checklist content.`,
      "Its final JSON object has only primaryJourney as a string and exercised as a boolean.",
      "The receipt does not replace docs/design.md.",
    ].join(" ");
  }
  if (!file || !schema) return null;
  return [
    `Write the canonical station contract to ${file}.`,
    "Its final JSON object has only revision, originalGoal, and outcomes; each outcome has id, statement, and observableEvidence.",
    "Keep audience, jobs, constraints, assumptions, and richer research in the existing docs/ and openwiki/ pages and specifications, not as extra contract keys.",
  ].join("\n");
}

const HOST_BROWSER_REQUEST = [
  "When requesting host visual verification, return one JSON object. This is a request contract, not the schema for a final accept/reject verdict.",
  `The object has only verdict needs_host_verification, blocking exactly ${JSON.stringify([HOST_BROWSER_PHASE_1_BLOCKER])}, and hostVerificationRequest. Do not append to or replace that issue text. hostVerificationRequest has schemaVersion 1, kind host_browser_request, and scenarios.`,
  'Each scenario has id, outcomeId, title, viewport, and steps. Actions are fill, click, reload, expect_visible, expect_text, expect_value, expect_enabled, expect_checked, or expect_url_path — not expect. Put locators in target ({ by: test_id, value }, { by: id, value }, { by: text, value }, or { by: role, role, name }). Flattened by/role/name on the step is accepted. Alert and status may omit name when that landmark has no accessible name. Roles are button, link, textbox, combobox, spinbutton, checkbox, radio, alert, status, heading, or region — not generic or list. fill carries value; expect_text carries contains; expect_value, expect_enabled, and expect_checked carry equals. For a path check, use exactly {"action":"expect_url_path","equals":"/"}. Do not use a "path" key; strict validation requires "equals". Do not put value on expect_text or expect_checked.',
  'Field types depend on the action: fill value, expect_text contains, expect_value equals, and expect_url_path equals are strings; expect_checked and expect_enabled require a JSON boolean in equals. Example: {"action":"expect_checked","target":{"by":"role","role":"checkbox","name":"<observed checkbox name>"},"equals":true}; replace the example name with an observed accessible name. Use "equals":true or "equals":false, not "equals":"true" or "equals":"false".',
  "IDs and test_id values are 1 to 80 characters, start with a letter or digit, and use only letters, digits, _, ., :, or -. Scenario titles, role names, and expect_text contains are 1 to 160 characters. fill values, expected values, and URL paths are at most 256 characters.",
  "test_id matches only an observed data-testid attribute; an HTML id requires by: id. Use by: text for an observed exact visible sentence or number when no role or identifier exists; text values are at most 160 characters. ID values follow the same bounded identifier rules. Never invent a data-testid, use a CSS selector, or claim text belongs to a different element.",
  "Use wide or compact, not pixel dimensions, and one approved outcomeId per scenario. Read exact outcome IDs from the intent contract; do not invent IDs or use an outcomes array. Use structured action objects, never prose steps.",
  "Every scenario starts at / in a fresh isolated browser page. No DOM or browser storage from another scenario is available. Create every prerequisite inside that scenario; do not rely on earlier scenarios. Repeat setup when checking another viewport.",
  "For reload persistence, create data, assert its saved value or state, reload, and assert it again within the same scenario. Never split this sequence across scenarios.",
  "Match assertions to the approved observable evidence: use value, checked, enabled, text, path or presence as appropriate. Visibility proves presence, not that a checkbox changed or data persisted. Use observed alert/status text for validation errors. Do not fabricate targets or interactions for documentation or other noninteractive outcomes; the host baseline separately checks tests and documentation.",
  "Use 2 to 6 scenarios, include both viewport classes, keep scenario IDs unique, use at most 16 steps per scenario, and use at most 32 steps across the entire request. For Simple app, cover every browser-observable approved outcome. Documentation, local-only delivery, command-test, HTTP-only, and checker-process outcomes belong to the independent review and host baseline; mixed UI promises still need browser coverage; do not invent UI steps for them.",
  `Target only observed accessible roles/names, literal HTML ids, data-testid values, or exact visible text. Do not supply arbitrary URLs, shell commands, ports, raw selectors or scripts. Missing host visual evidence is the only blocker allowed in this request; use exactly ${JSON.stringify(HOST_BROWSER_PHASE_1_BLOCKER)}. A workflow can require a host-controlled receipt even after your own browser inspection succeeds; do not claim your browser was unavailable if it worked. Report product defects in a reject verdict instead.`,
  "A host receipt is evidence, not acceptance. After receiving it, inspect the recorded screenshots and results and return a fresh final accept/reject verdict; do not submit the same host request again.",
].join("\n\n");

const WRITE_FILES_SUFFIX = [
  "Write the required files to this working directory first.",
  "The JSON object is a receipt after those files exist, not a substitute.",
  "A JSON reply with an empty directory fails.",
].join(" ");

const TESTABILITY = [
  "Write the automated tests named in docs/test-cases.md or openwiki/test-cases.md under tests/.",
  "The captured primary page is visual evidence; unstyled chrome is not done.",
  "Test the stated user outcomes, not just the implementation's happy path. Screenshots must show the actual designed journey and readable state feedback.",
].join(" ");

const APP_MAKER_TESTABILITY = [
  "Write and run the automated tests for Maker-owned outcomes named in docs/test-cases.md or openwiki/test-cases.md under tests/.",
  "Keep the requirement that each Then names a workspace-relative tests/ file. For Host-owned browser outcomes, write the planned scenario definitions in a workspace tests/ file and name that file in the Then clause. This file is a test plan, not execution evidence: the Host must still execute the required scenarios and supply its receipt. Do not delete or relabel an unmet test-mapping item.",
  "The Host executes the real browser and viewport checks after this handoff, and the Checker reviews their evidence. Keep those requirements and their checklist rows pending; source inspection, request checks and scenario plans do not prove browser behavior.",
].join(" ");

function approvedIntentDigestGuidance(
  role: string | undefined,
  intentDigest: string | undefined,
): string | null {
  if (!intentDigest || (role !== "architecture" && role !== "architectureReview")) {
    return null;
  }
  return [
    `Approved intent digest: ${intentDigest}.`,
    role === "architecture"
      ? "Copy this exact value into architecture-contract.v1.json. Do not hash the formatted workspace file."
      : "Compare architecture-contract.v1.json with this exact value. Do not derive the expected digest from formatted workspace-file bytes.",
  ].join(" ");
}

function roleGoalText(goalScope: StationGoalScope | undefined): string | null {
  if (goalScope === "app_maker") {
    return [
      "Complete the Maker handoff when the approved code and Maker-owned documentation changes exist in the assigned directory, every Maker-owned checklist item is actually satisfied, the required local checks pass with their actual results recorded, and the last message is the required writer receipt.",
      "Preserve all approved constraints. If Checker findings are supplied, address them. An initial build does not require Checker findings.",
      "Host/browser receipts are not prerequisites for this handoff. Host/browser verification and independent review happen after it; leave their checklist rows explicitly pending.",
      "Do not claim, delete or relabel those checks to complete the Maker goal. Factory alone schedules the Host and Checker.",
    ].join(" ");
  }
  if (goalScope === "app_checker_phase_1") {
    return [
      "Complete the Phase 1 review when the last message is one valid requirement-backed reject receipt or one valid needs_host_verification request covering the approved outcomes.",
      "Either result completes the review; the product does not have to pass.",
      "Read the captured files with available tools before returning a verdict, without authoring product files. Only observed requirement failures justify rejection.",
      "Leave receipt-dependent verification items pending.",
    ].join(" ");
  }
  if (goalScope === "app_checker_phase_2") {
    return [
      "Complete the Phase 2 review when the last message is one fresh evidence-backed final accept or reject receipt.",
      "A justified rejection completes the review even when the Host receipt failed or product outcomes remain unmet.",
      "Review the supplied immutable Host receipt, screenshots, and retained source, tests, and documentation without authoring product files.",
      "Do not start or restart the app or launch a browser, CDP, or Playwright.",
      "Never request Host verification again.",
      "Do not keep reviewing merely to obtain a passing product. Never mark unsupported product checks passed.",
    ].join(" ");
  }
  return null;
}

/** Codex and Claude show this in the native goal slot. `/goal` is handled out of band. */
export function nativeStationGoalCommand(input: {
  provider: string;
  goal: string;
  instructions?: string;
  role?: string;
  stationId?: string;
  goalScope?: StationGoalScope;
}): string | null {
  if (!input.provider.startsWith("codex/") && !input.provider.startsWith("claude/")) {
    return null;
  }
  const body = (input.instructions?.trim() || input.goal.trim()).replace(/\s+/g, " ");
  if (!body) {
    return null;
  }
  const heading = stationGoalHeading(input.role, input.stationId);
  // Native goal hooks judge completion. Role guidance, Game Plan context, and
  // product-success checklists remain in the station prompt, not the review guard.
  const scopedBody = roleGoalText(input.goalScope) ?? body;
  return `/goal ${heading ? `${heading}: ${scopedBody}` : scopedBody}`;
}

export function renderStationPrompt(input: {
  skill: string;
  goal: string;
  structuredOutput: ProviderCapability["structuredOutput"];
  authority?: "read" | "network_read" | "write" | "verify";
  role?: string;
  stationId?: string;
  instructions?: string;
  intentDigest?: string;
  resumeNote?: string;
  contextHandoffNote?: string;
  earlierStations?: readonly EarlierStation[];
  intentBrief?: string;
  writeScopes?: string[];
  moduleBrief?: string;
  goalScope?: StationGoalScope;
  runContract?: {
    contractId: string;
    revision: number;
    stationId: string;
    generation: number;
    requestId: string;
  };
  authorStationId?: string;
  authorGeneration?: number;
  authorHost?: string;
  /** Saved Checker verification guidance; the Factory default when absent. */
  verificationGuidance?: string;
  /** Saved Output handoff guidance for the documentation and handoff stations. */
  handoffGuidance?: string;
  /** Enabled host skills from Settings → Skills. */
  skills?: readonly StationSkill[];
}): string {
  const parts = [input.skill.trim()];
  const product = input.goal.trim();
  if (product) {
    parts.push(`Factory goal: ${product}`);
  }
  const heading = stationGoalHeading(input.role, input.stationId);
  if (heading) {
    parts.push(`${heading}:`);
  }
  if (input.instructions?.trim()) {
    parts.push(input.instructions.trim());
  }
  if (
    input.handoffGuidance?.trim() &&
    (input.role === "handoff" || input.role === "documentation")
  ) {
    parts.push(`Handoff guidance: ${input.handoffGuidance.trim()}`);
  }
  if (stationChecklistPages({ role: input.role, stationId: input.stationId }).length > 0) {
    parts.push(CHECKLIST_GUIDANCE);
    if (input.goalScope === "app_maker")
      parts.push(
        "Preserve Host/browser and independent-review checklist rows and leave them pending until Factory supplies their evidence. Complete only Maker-owned implementation, documentation and local checks before your writer receipt. Do not delete, retick or relabel verification rows as documentation work to satisfy the native goal.",
      );
  }
  parts.push(MISSING_UPSTREAM_RULE);
  const skillsGuidance = stationSkillsGuidance(input.skills ?? []);
  if (skillsGuidance) {
    parts.push(skillsGuidance);
  }
  const intentDigestGuidance = approvedIntentDigestGuidance(input.role, input.intentDigest);
  if (intentDigestGuidance) {
    parts.push(intentDigestGuidance);
  }
  const contractGuidance = stationContractGuidance(input.role);
  if (contractGuidance) {
    parts.push(contractGuidance);
  }
  if (input.intentBrief) {
    parts.push(
      input.authority === "verify" && input.goalScope !== "app_checker_phase_1"
        ? `${input.intentBrief.trim()}\n${MAKER_BOUNCE}`
        : input.intentBrief.trim(),
    );
  }
  if (input.moduleBrief) {
    parts.push(input.moduleBrief.trim());
  }
  if (input.resumeNote) {
    parts.push(input.resumeNote.trim());
  }
  if (input.contextHandoffNote) {
    parts.push(input.contextHandoffNote.trim());
  }
  const earlierStations = formatEarlierStations(input.earlierStations);
  if (earlierStations) {
    parts.push(earlierStations);
  }
  if (input.runContract) {
    parts.push(
      [
        `Run contract ${input.runContract.contractId}, revision ${input.runContract.revision}.`,
        `This station is ${input.runContract.stationId}, generation ${input.runContract.generation}.`,
        `Its request id is ${input.runContract.requestId}.`,
        input.authorStationId
          ? `The artifact under review was authored by station ${input.authorStationId}, generation ${input.authorGeneration ?? 1}, on ${input.authorHost ?? "the recorded provider host"}. Do not ask the Governor to reconstruct that author.`
          : "Record authorship in the artifact metadata when the station format permits it.",
      ].join(" "),
    );
  }
  const scopes = input.writeScopes;
  const scoped = Boolean(scopes && scopes.length > 0);
  if (input.authority !== "network_read") {
    parts.push(END_TO_END_DELIVERY);
  }
  if (input.authority !== "network_read" && (!scoped || moduleOwnsUi(scopes ?? []))) {
    parts.push(PRODUCT_USABILITY);
  }
  if (input.authority === "write") {
    parts.push(WRITE_FILES_SUFFIX);
    if (!scoped || moduleOwnsTests(scopes ?? [])) {
      parts.push(input.goalScope === "app_maker" ? APP_MAKER_TESTABILITY : TESTABILITY);
    }
    const scopeNote = writeScopeGuidance(scopes);
    if (scopeNote) {
      parts.push(scopeNote);
    }
  }
  if (input.authority === "verify" && input.role === "checking") {
    parts.push(intentCheck(input.goalScope, input.verificationGuidance));
    if (input.goalScope !== "app_checker_phase_2") {
      parts.push(HOST_BROWSER_REQUEST);
    }
  }
  parts.push(
    receiptSuffix(
      stationRoleKeyword(input.role, input.stationId),
      input.authority,
      input.role,
      input.goalScope,
    ),
  );
  return parts.join("\n\n");
}

export function isStrictJsonPrompt(prompt: string): boolean {
  return prompt.includes("A markdown-fenced copy of that same object is accepted.");
}

function writeScopeGuidance(scopes: string[] | undefined): string | null {
  if (!scopes || scopes.length === 0) {
    return null;
  }
  const parts = [
    `Write only these paths: ${scopes.join(", ")}.`,
    "This working directory is this module. Sibling modules land later at Integration.",
  ];
  if (moduleOwnsStartable(scopes) && !moduleOwnsUi(scopes)) {
    parts.push(
      "Listen on PORT (default 8000) and serve GET /health now. Serve GET / from public/ when that tree exists; an empty public/ here is expected.",
    );
  }
  if (!moduleOwnsStartable(scopes) && moduleOwnsUi(scopes)) {
    parts.push("Leave the HTTP process to the backend module.");
  }
  if (!moduleOwnsTests(scopes)) {
    parts.push("Do not write tests/.");
  }
  return parts.join(" ");
}
