import { z } from "zod";
import { SHAPE_WIKI_PAGE_PATHS, SHAPE_WIKI_READ_PATHS } from "../factory-wiki-path.shared";
import {
  briefLinks,
  KNOWLEDGE_LINK_LIMIT,
  KnowledgeLinkSchema,
  type KnowledgeLink,
} from "./factory-brief-links.shared";

const KNOWLEDGE_OUTCOME_LIMIT = 12;

export const WikiSectionIdSchema = z.enum([
  "gamePlan",
  "design",
  "requirements",
  "tech",
  "tests",
  "todo",
  "plan",
  "docs",
]);

export const WikiBlockSchema = z
  .object({
    heading: z.string().min(1),
    body: z.string().min(1),
    path: z.string().min(1),
  })
  .strict();

export const WikiSectionSchema = z
  .object({
    id: WikiSectionIdSchema,
    title: z.string().min(1),
    status: z.enum(["ready", "missing", "gap"]),
    summary: z.string().min(1),
    blocks: z.array(WikiBlockSchema),
  })
  .strict();

export const DesignShippedBridgeSchema = z
  .object({
    designed: z.string().min(1),
    shipped: z.string().min(1),
    gap: z.string().min(1),
  })
  .strict();

export const KnowledgeContinueTargetSchema = z.enum([
  "floor",
  "verification",
  "wiki",
  "output",
  "prototype",
]);

/** A reviewed acceptance outcome: the job a user can do, by its contract id. */
export const KnowledgeOutcomeSchema = z
  .object({
    id: z.string().min(1).max(80),
    statement: z.string().min(1).max(240),
  })
  .strict();

export const FactoryKnowledgeSchema = z
  .object({
    requirementTitle: z.string().min(1),
    requirementBody: z.string().min(1),
    proofLabel: z.string().min(1),
    proofDetail: z.string().min(1),
    nextDecisionTitle: z.string().min(1),
    nextDecisionDetail: z.string().min(1),
    nextDecisionTarget: KnowledgeContinueTargetSchema,
    insights: z.array(z.string().min(1)),
    designVsShipped: DesignShippedBridgeSchema.nullable(),
    wiki: z.array(WikiSectionSchema),
    documentNotice: z.string().min(1).optional(),
    /** Project repository, pull request and tickets the brief names. Never fetched. */
    links: z.array(KnowledgeLinkSchema).max(KNOWLEDGE_LINK_LIMIT).optional(),
    outcomes: z.array(KnowledgeOutcomeSchema).max(KNOWLEDGE_OUTCOME_LIMIT).optional(),
  })
  .strict();

export type WikiSectionId = z.infer<typeof WikiSectionIdSchema>;
export type WikiBlock = z.infer<typeof WikiBlockSchema>;
export type WikiSection = z.infer<typeof WikiSectionSchema>;
export type DesignShippedBridge = z.infer<typeof DesignShippedBridgeSchema>;
export type KnowledgeContinueTarget = z.infer<typeof KnowledgeContinueTargetSchema>;
export type FactoryKnowledge = z.infer<typeof FactoryKnowledgeSchema>;
export type KnowledgeOutcome = z.infer<typeof KnowledgeOutcomeSchema>;
export type { KnowledgeLink };

export interface FactoryWikiDoc {
  path: string;
  body: string;
}

export interface ProjectKnowledgeInput {
  goal: string;
  status: string;
  deliveryLabel: string | null;
  error: string | null;
  pendingQuestion: string | null;
  pendingDecisionId: string | null;
  lastBuilt: string | null;
  stationsDone: number;
  stationsTotal: number;
  unfinishedLabels: string[];
  humanTabTitles: string[];
  verifiedCount: number;
  humanCount: number;
  catchCount: number;
  intent: unknown;
  experience: unknown;
  approach: unknown;
  architecture: unknown;
  architectureReview: unknown;
  productFiles: string[];
  evidencePresent: string[];
  wikiDocs: readonly FactoryWikiDoc[];
  /** Explicit run-bound publication, never inferred from an author-owned filename. */
  gamePlan?: FactoryWikiDoc | null;
  documentNotice?: string;
  /** The `origin` remote of the run's folder, as git reports it. */
  repositoryUrl?: string | null;
}

const INTENT_PATH = ".openfactory/intent-contract.v1.json";
const EXPERIENCE_PATH = ".openfactory/experience-receipt.v1.json";
const APPROACH_PATH = ".openfactory/approach.v1.json";
const ARCHITECTURE_PATH = ".openfactory/architecture-contract.v1.json";
const REVIEW_PATH = ".openfactory/architecture-review.v1.json";

const WIKI_CORE: ReadonlyArray<{ id: Exclude<WikiSectionId, "docs">; title: string }> = [
  { id: "gamePlan", title: "Game Plan" },
  { id: "design", title: "Recipe" },
  { id: "requirements", title: "Business requirements" },
  { id: "tech", title: "Technical design" },
  { id: "tests", title: "Test cases" },
  { id: "todo", title: "Todo" },
  { id: "plan", title: "Project plan" },
];

export function customerGoal(goal: string): string {
  return goal
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) {
        return false;
      }
      if (
        /^Build the app, then change it from (?:Floor|Agent Squad|Agent Factory)\.?$/i.test(line)
      ) {
        return false;
      }
      if (/^Who it's for:/i.test(line)) {
        return false;
      }
      return true;
    })
    .join("\n")
    .trim();
}

export function projectFactoryKnowledge(input: ProjectKnowledgeInput): FactoryKnowledge {
  const idea = productIdea(input);
  const asked = customerGoal(input.goal);
  const requirementTitle = idea ?? firstLine(asked) ?? "What should we build?";
  const requirementBody =
    outcomeBody(input.intent) ??
    paragraph(asked) ??
    "Share the outcome on Start, then Agent Squad runs.";
  const bridge = designVsShipped(input);
  const wiki = wikiSections(input, bridge);
  const next = nextDecision(input, wiki);
  const links = briefLinks({ repositoryUrl: input.repositoryUrl, text: input.goal });
  const outcomes = acceptanceOutcomes(input.intent);
  return {
    requirementTitle: clip(requirementTitle, 120),
    requirementBody: clip(requirementBody, 400),
    proofLabel: proofLabel(input),
    proofDetail: proofDetail(input, bridge),
    nextDecisionTitle: next.title,
    nextDecisionDetail: next.detail,
    nextDecisionTarget: next.target,
    insights: insights(input, bridge),
    designVsShipped: bridge,
    wiki,
    ...(input.documentNotice ? { documentNotice: input.documentNotice } : {}),
    ...(links.length > 0 ? { links } : {}),
    ...(outcomes.length > 0 ? { outcomes } : {}),
  };
}

function acceptanceOutcomes(intent: unknown): KnowledgeOutcome[] {
  const outcomes: KnowledgeOutcome[] = [];
  const seen = new Set<string>();
  for (const outcome of records(at(intent, ["outcomes"]))) {
    const id = textAt(outcome, ["id", "name"]);
    const statement = textAt(outcome, ["statement", "outcomeStatement", "title"]);
    if (!id || id.length > 80 || !statement || seen.has(id)) continue;
    seen.add(id);
    // `clip` appends three dots to a cut statement; 237 keeps it inside the schema's 240.
    outcomes.push({ id, statement: clip(statement, 237) });
    if (outcomes.length >= KNOWLEDGE_OUTCOME_LIMIT) break;
  }
  return outcomes;
}

export function briefGreeting(now: Date): string {
  const hour = now.getHours();
  if (hour < 5) {
    return "Hello.";
  }
  if (hour < 12) {
    return "Good morning.";
  }
  if (hour < 18) {
    return "Good afternoon.";
  }
  return "Good evening.";
}

export function productSummary(files: readonly string[]): string {
  const hasFeatures = files.some(
    (file) => file === "src/features" || file.startsWith("src/features/"),
  );
  const hasHtml = files.includes("index.html");
  const hasServer = files.includes("server.js") || files.includes("server.mjs");
  if (hasFeatures) {
    return "Feature modules under src/features.";
  }
  if (hasHtml && hasServer) {
    return "One HTML page served by a local Node server.";
  }
  if (hasHtml) {
    return "A single HTML page.";
  }
  if (files.length === 0) {
    return "No product files yet.";
  }
  return files.slice(0, 6).join(", ");
}

function wikiSections(
  input: ProjectKnowledgeInput,
  bridge: DesignShippedBridge | null,
): WikiSection[] {
  const designBlocks = ownedWikiBlocks(input, SHAPE_WIKI_READ_PATHS.design, () =>
    designBlocksFor(input, bridge),
  );
  const requirementBlocks = ownedWikiBlocks(input, SHAPE_WIKI_READ_PATHS.requirements, () =>
    requirementBlocksFor(input),
  );
  const techBlocks = ownedWikiBlocks(input, SHAPE_WIKI_READ_PATHS.tech, () => techBlocksFor(input));
  const testBlocks = ownedWikiBlocks(input, SHAPE_WIKI_READ_PATHS.tests, () =>
    testBlocksFor(input),
  );
  const todoBlocks = todoBlocksFor(input);
  const planBlocks = ownedWikiBlocks(input, SHAPE_WIKI_READ_PATHS.plan, () => planBlocksFor(input));
  const docsBlocks = input.wikiDocs
    .filter((doc) => !SHAPE_WIKI_PAGE_PATHS.includes(doc.path) && doc.path !== input.gamePlan?.path)
    .map((doc) => ({
      heading: docTitle(doc),
      body: doc.body,
      path: doc.path,
    }));
  const byId: Record<Exclude<WikiSectionId, "docs">, WikiBlock[]> = {
    gamePlan: input.gamePlan
      ? [{ heading: "Game Plan", body: input.gamePlan.body, path: input.gamePlan.path }]
      : [],
    design: designBlocks,
    requirements: requirementBlocks,
    tech: techBlocks,
    tests: testBlocks,
    todo: todoBlocks,
    plan: planBlocks,
  };
  const sections = WIKI_CORE.map((section) =>
    wikiSection(
      section.id,
      section.title,
      byId[section.id],
      summaryFor(section.id, byId[section.id], bridge),
    ),
  );
  if (docsBlocks.length > 0) {
    sections.push(wikiSection("docs", "Docs", docsBlocks, "OpenWiki pages in the workspace."));
  }
  return sections;
}

function wikiSection(
  id: WikiSectionId,
  title: string,
  blocks: WikiBlock[],
  summary: string,
): WikiSection {
  if (blocks.length === 0) {
    return { id, title, status: "missing", summary: "Nothing recorded yet.", blocks };
  }
  const status = summary.startsWith("Gap") ? "gap" : "ready";
  return { id, title, status, summary, blocks };
}

function summaryFor(
  id: Exclude<WikiSectionId, "docs">,
  blocks: WikiBlock[],
  bridge: DesignShippedBridge | null,
): string {
  if (id === "design" && bridge) {
    return `Gap: ${bridge.gap}`;
  }
  if (blocks.length === 0) {
    return "Nothing recorded yet.";
  }
  return blocks[0]?.heading ?? "Recorded.";
}

function ownedWikiBlocks(
  input: ProjectKnowledgeInput,
  relatives: readonly string[],
  fallback: () => WikiBlock[],
): WikiBlock[] {
  const doc = relatives
    .map((relative) => input.wikiDocs.find((item) => item.path === relative))
    .find((item) => item !== undefined);
  if (!doc) {
    return fallback();
  }
  if (
    relatives.includes(SHAPE_WIKI_READ_PATHS.tests[0]) ||
    relatives.includes(SHAPE_WIKI_READ_PATHS.tests[1])
  ) {
    const cases = markdownH2Blocks(doc);
    if (cases.length > 0) {
      return cases;
    }
  }
  return [{ heading: docTitle(doc), body: doc.body, path: doc.path }];
}

function markdownH2Blocks(doc: FactoryWikiDoc): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  let fence: { marker: string; length: number } | null = null;
  let section: { heading: string; bodyStart: number; headingOnly: boolean } | null = null;
  let offset = 0;
  const finish = (end: number) => {
    if (!section) return;
    // Authored specifications are source documents, not clipped machine summaries.
    const body = section.headingOnly ? section.heading : doc.body.slice(section.bodyStart, end);
    if (body.trim()) blocks.push({ heading: section.heading, body, path: doc.path });
  };
  for (const rawLine of doc.body.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        delimiter &&
        delimiter[1]![0] === fence.marker &&
        delimiter[1]!.length >= fence.length &&
        !delimiter[2]!.trim()
      ) {
        fence = null;
      }
    } else if (delimiter && (delimiter[1]![0] !== "`" || !delimiter[2]!.includes("`"))) {
      fence = { marker: delimiter[1]![0]!, length: delimiter[1]!.length };
    } else {
      const heading = /^ {0,3}##[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*$/.exec(line)?.[1]?.trim();
      if (heading) {
        finish(offset);
        section = {
          heading,
          bodyStart: Math.min(offset + rawLine.length + 1, doc.body.length),
          headingOnly: offset + rawLine.length === doc.body.length,
        };
      }
    }
    offset += rawLine.length + 1;
  }
  finish(doc.body.length);
  return blocks;
}

function designBlocksFor(
  input: ProjectKnowledgeInput,
  bridge: DesignShippedBridge | null,
): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  const concept = textAt(at(input.experience, ["experience_direction"]), ["concept_name"]);
  const promise = textAt(at(input.experience, ["experience_direction"]), ["product_promise"]);
  if (concept || promise) {
    pushBlock(
      blocks,
      concept ?? "Experience",
      [promise, visualLanguage(input.experience)],
      EXPERIENCE_PATH,
    );
  }
  const journey =
    at(input.experience, ["primary_user_journey"]) ?? at(input.experience, ["primaryJourney"]);
  const journeyName = textAt(journey, ["name"]) ?? textAt(input.experience, ["primaryJourney"]);
  const journeyGoal = textAt(journey, ["user_goal"]);
  if (journeyName || journeyGoal) {
    pushBlock(blocks, journeyName ?? "Primary journey", [journeyGoal], EXPERIENCE_PATH);
  }
  if (bridge) {
    pushBlock(
      blocks,
      "Design vs shipped",
      [bridge.designed, bridge.shipped, bridge.gap],
      EXPERIENCE_PATH,
    );
  }
  return blocks;
}

function requirementBlocksFor(input: ProjectKnowledgeInput): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  const idea = productIdea(input);
  const audience = textAt(at(input.intent, ["user_intent"]), ["audience"]);
  if (idea) {
    pushBlock(
      blocks,
      idea,
      [audience ? `For ${audience}` : null, paragraph(input.goal)],
      INTENT_PATH,
    );
  }
  for (const outcome of records(at(input.intent, ["outcomes"]))) {
    pushBlock(
      blocks,
      textAt(outcome, ["name", "title", "id"]) ?? "Outcome",
      [
        textAt(outcome, ["statement", "outcomeStatement", "title"]),
        firstString(at(outcome, ["observable_evidence", "observableEvidence"])),
      ],
      INTENT_PATH,
    );
  }
  if (blocks.length === 0 && customerGoal(input.goal)) {
    const asked = customerGoal(input.goal);
    pushBlock(blocks, firstLine(asked) ?? "Goal", [paragraph(asked)], "goal");
  }
  return blocks.slice(0, 6);
}

function techBlocksFor(input: ProjectKnowledgeInput): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  const frame = at(input.architecture, ["productFrame"]);
  pushBlock(
    blocks,
    textAt(frame, ["experienceShape", "productIdea"]) ?? "Architecture",
    [
      textAt(input.architecture, ["summary"]),
      strings(at(input.architecture, ["architectureRules"]))
        .slice(0, 3)
        .join(" "),
    ],
    ARCHITECTURE_PATH,
  );
  for (const module of records(at(input.architecture, ["modules"])).slice(0, 4)) {
    pushBlock(
      blocks,
      textAt(module, ["id", "name"]) ?? "Module",
      [textAt(module, ["responsibility"])],
      ARCHITECTURE_PATH,
    );
  }
  for (const finding of records(at(input.architectureReview, ["blocking_findings"])).slice(0, 3)) {
    pushBlock(
      blocks,
      textAt(finding, ["title"]) ?? "Blocking finding",
      [textAt(finding, ["required_amendment", "why_it_blocks"])],
      REVIEW_PATH,
    );
  }
  if (input.productFiles.length > 0) {
    pushBlock(
      blocks,
      "Shipped tree",
      [productSummary(input.productFiles)],
      input.productFiles[0] ?? ".",
    );
  }
  return blocks.slice(0, 8);
}

function testBlocksFor(input: ProjectKnowledgeInput): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  const checks = strings(at(at(input.approach, ["verification_strategy"]), ["required_checks"]));
  if (checks.length > 0) {
    pushBlock(blocks, "Verification strategy", checks, APPROACH_PATH);
  }
  const acceptance = at(input.experience, ["prototype_acceptance"]);
  if (isRecord(acceptance)) {
    pushBlock(
      blocks,
      "Prototype acceptance",
      strings(Object.values(acceptance).flat()),
      EXPERIENCE_PATH,
    );
  }
  const criteria = strings(
    at(at(input.experience, ["primary_user_journey"]), ["success_criteria"]),
  );
  if (criteria.length > 0) {
    pushBlock(blocks, "Primary journey", criteria, EXPERIENCE_PATH);
  }
  for (const module of records(at(input.architecture, ["modules"])).slice(0, 4)) {
    const moduleChecks = strings(at(module, ["acceptanceChecks"]));
    if (moduleChecks.length > 0) {
      pushBlock(blocks, textAt(module, ["id"]) ?? "Module", moduleChecks, ARCHITECTURE_PATH);
    }
  }
  return blocks.slice(0, 8);
}

function todoBlocksFor(input: ProjectKnowledgeInput): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  if (input.pendingQuestion) {
    pushBlock(blocks, "Decision", [input.pendingQuestion], "floor");
  }
  if (input.unfinishedLabels.length > 0) {
    pushBlock(blocks, "Agent Squad", input.unfinishedLabels, "floor");
  }
  if (input.humanTabTitles.length > 0) {
    pushBlock(blocks, "For humans", input.humanTabTitles, "verification");
  }
  for (const finding of records(at(input.architectureReview, ["blocking_findings"])).slice(0, 4)) {
    pushBlock(
      blocks,
      textAt(finding, ["title"]) ?? "Finding",
      [textAt(finding, ["required_amendment"])],
      REVIEW_PATH,
    );
  }
  if (input.error) {
    pushBlock(blocks, "Error", [input.error], "floor");
  }
  return blocks.slice(0, 8);
}

function planBlocksFor(input: ProjectKnowledgeInput): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  for (const step of records(at(input.approach, ["implementation_sequence"]))) {
    pushBlock(
      blocks,
      textAt(step, ["name"]) ?? `Step ${String(step.step ?? "")}`.trim(),
      [textAt(step, ["result", "description"])],
      APPROACH_PATH,
    );
  }
  for (const stream of records(
    at(at(input.approach, ["detailed_design"]), ["planned_workstreams"]),
  )) {
    pushBlock(
      blocks,
      textAt(stream, ["name"]) ?? "Workstream",
      [textAt(stream, ["responsibility"])],
      APPROACH_PATH,
    );
  }
  const sequence = records(at(input.intent, ["delivery_sequence"]));
  for (const step of sequence) {
    pushBlock(
      blocks,
      textAt(step, ["name"]) ?? "Delivery",
      [textAt(step, ["description"])],
      INTENT_PATH,
    );
  }
  return blocks.slice(0, 8);
}

function designVsShipped(input: ProjectKnowledgeInput): DesignShippedBridge | null {
  const concept = textAt(at(input.experience, ["experience_direction"]), ["concept_name"]);
  const promise = textAt(at(input.experience, ["experience_direction"]), ["product_promise"]);
  const modules = records(at(input.architecture, ["modules"]));
  const designedParts = [
    concept,
    promise,
    modules.length > 0
      ? `Architecture wants ${modules
          .map((module) => textAt(module, ["id"]))
          .filter((id): id is string => Boolean(id))
          .join(", ")}.`
      : null,
  ].filter((part): part is string => Boolean(part));
  if (designedParts.length === 0) {
    return null;
  }
  const shipped = productSummary(input.productFiles);
  const missingEvidence = claimedEvidence(input.experience).filter(
    (item) => item.claimedPresent && !input.evidencePresent.includes(item.path),
  );
  const wantsModules = modules.some((module) =>
    strings(at(module, ["writeScopes"])).some((scope) => scope.startsWith("src/features")),
  );
  const compactHtml = shipped.startsWith("One HTML") || shipped.startsWith("A single HTML");
  const gaps: string[] = [];
  if (wantsModules && compactHtml) {
    gaps.push("The architecture describes feature modules; the shipped tree is a compact page.");
  }
  if (missingEvidence.length > 0) {
    gaps.push(`Design board missing: ${missingEvidence.map((item) => item.path).join(", ")}.`);
  }
  if (gaps.length === 0) {
    return null;
  }
  return {
    designed: clip(designedParts.join(" "), 280),
    shipped: clip(shipped, 200),
    gap: clip(gaps.join(" "), 280),
  };
}

function nextDecision(
  input: ProjectKnowledgeInput,
  wiki: WikiSection[],
): { title: string; detail: string; target: KnowledgeContinueTarget } {
  if (input.pendingQuestion) {
    const target = input.pendingDecisionId === "accept_gap" ? "verification" : "floor";
    return {
      title: input.pendingQuestion,
      detail: "Agent Squad is waiting on this choice.",
      target,
    };
  }
  if (input.error) {
    return {
      title: clip(input.error, 120),
      detail: "Open Agent Squad to continue the run.",
      target: "floor",
    };
  }
  const todo = wiki.find((section) => section.id === "todo" && section.blocks.length > 0);
  if (todo?.blocks[0]) {
    const humanWiki = input.humanTabTitles.includes("Wiki");
    return {
      title: todo.blocks[0].heading,
      detail: clip(todo.blocks[0].body, 240),
      target: humanWiki && todo.blocks[0].heading === "For humans" ? "wiki" : "floor",
    };
  }
  if (input.deliveryLabel) {
    return {
      title: "Try the proven app",
      detail: "Output has the start command and next actions.",
      target: "output",
    };
  }
  return {
    title: "Nothing left on this Factory.",
    detail: "Open Wiki for the recorded plan.",
    target: "wiki",
  };
}

function proofLabel(input: ProjectKnowledgeInput): string {
  if (input.deliveryLabel) {
    return input.deliveryLabel.replaceAll("_", " ");
  }
  if (input.status === "running") {
    return "In progress";
  }
  if (input.status) {
    return input.status.replaceAll("_", " ");
  }
  return "No prove yet";
}

function proofDetail(input: ProjectKnowledgeInput, bridge: DesignShippedBridge | null): string {
  const parts = [
    input.verifiedCount > 0 ? `${String(input.verifiedCount)} verified` : null,
    input.humanCount > 0 ? `${String(input.humanCount)} for humans` : null,
    input.lastBuilt ? `Last built ${input.lastBuilt}` : null,
    bridge ? "Design and shipped product diverged." : null,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) {
    return "Proof appears after maker/checker chains and a crash-free prove.";
  }
  return parts.join(" · ");
}

function insights(input: ProjectKnowledgeInput, bridge: DesignShippedBridge | null): string[] {
  const items: string[] = [];
  if (input.stationsTotal > 0) {
    items.push(
      `${String(input.stationsDone)} of ${String(input.stationsTotal)} Agent Squad stations done.`,
    );
  }
  if (input.catchCount > 0) {
    items.push(`${String(input.catchCount)} independent catches on this run.`);
  }
  if (input.lastBuilt) {
    items.push(`Last built ${input.lastBuilt}.`);
  }
  if (bridge) {
    items.push(bridge.gap);
  }
  return items.slice(0, 4);
}

function productIdea(input: ProjectKnowledgeInput): string | null {
  return (
    textAt(at(input.intent, ["user_intent"]), ["product_idea", "goal"]) ??
    textAt(at(input.experience, ["product_context"]), ["product_idea"]) ??
    textAt(at(input.experience, ["experience_direction"]), ["concept_name"])
  );
}

function outcomeBody(intent: unknown): string | null {
  const outcomes = records(at(intent, ["outcomes"]));
  const statements = outcomes
    .map((outcome) => textAt(outcome, ["statement", "outcomeStatement", "title"]))
    .filter((statement): statement is string => Boolean(statement));
  if (statements.length === 0) {
    return null;
  }
  return statements.slice(0, 3).join(" ");
}

function visualLanguage(experience: unknown): string | null {
  const colors = strings(
    at(at(experience, ["experience_direction", "visual_language"]), ["color_direction"]),
  );
  if (colors.length === 0) {
    return textAt(at(experience, ["experience_direction", "visual_language"]), ["tone"]);
  }
  return colors.join(", ");
}

function claimedEvidence(experience: unknown): Array<{ path: string; claimedPresent: boolean }> {
  return records(at(experience, ["greenfield_visual_evidence"]))
    .map((item) => {
      const path = textAt(item, ["path"]);
      if (!path) {
        return null;
      }
      return { path, claimedPresent: textAt(item, ["status"]) === "present" };
    })
    .filter((item): item is { path: string; claimedPresent: boolean } => item !== null);
}

function pushBlock(
  blocks: WikiBlock[],
  heading: string,
  parts: Array<string | null | undefined>,
  path: string,
): void {
  const body = clip(
    parts.filter((part): part is string => Boolean(part && part.trim())).join("\n"),
    500,
  );
  if (!heading.trim() || !body) {
    return;
  }
  blocks.push({ heading: clip(heading, 80), body, path });
}

function docTitle(doc: FactoryWikiDoc): string {
  const heading = doc.body.split(/\r?\n/).find((line) => line.startsWith("# "));
  if (heading) {
    return heading.replace(/^#\s+/, "").trim() || doc.path;
  }
  return doc.path.replace(/^(openwiki|docs)\//, "").replace(/\.md$/, "");
}

function at(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) {
      return null;
    }
    current = current[key];
  }
  return current;
}

function textAt(value: unknown, keys: readonly string[]): string | null {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (!isRecord(value)) {
    return null;
  }
  for (const key of keys) {
    const got = value[key];
    if (typeof got === "string" && got.trim()) {
      return got.trim();
    }
    if (typeof got === "number") {
      return String(got);
    }
  }
  return null;
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord);
}

function strings(value: unknown): string[] {
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (typeof item === "string" && item.trim()) {
      return [item.trim()];
    }
    if (isRecord(item)) {
      const named = textAt(item, ["statement", "title", "name", "responsibility", "description"]);
      return named ? [named] : [];
    }
    return [];
  });
}

function firstString(value: unknown): string | null {
  return strings(value)[0] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstLine(text: string): string | null {
  const line = text.split(/\r?\n/)[0]?.trim() ?? "";
  return line || null;
}

function paragraph(text: string): string | null {
  const body = text.trim();
  return body || null;
}

function clip(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) {
    return trimmed;
  }
  return `${trimmed.slice(0, max - 1)}...`;
}
