import type { RunPromptKind } from "./contracts.shared";

/**
 * Editable run prompts are guidance slots inside fixed Factory contracts.
 *
 * The planner prompt keeps the Brief headings, the `**Persona** — job — help` rows, the
 * `### Minimum lovable product` / `### Release N — name` / `### How the run works` parts and the
 * `— owner: <name>` suffix outside this text, because `projections/factory-brief-reading` parses
 * them. The Checker keeps its phase rules, the host-verification request contract and the
 * receipt JSON outside this text, because the runtime parses those replies. Keeping the parsed
 * skeleton out of the editable part means no edit can break a projection, so a save needs only a
 * length check instead of a structural validator that would have to track every parser.
 */
export const DEFAULT_BRIEF_GUIDANCE = [
  "Collect the full requirements before execution.",
  "Ask one to three focused questions at a time.",
  "Preserve the user's jobs, audience, constraints, visual direction, source context, and acceptance criteria; do not substitute a generic product idea.",
].join(" ");

export const DEFAULT_VERIFICATION_GUIDANCE = [
  "Name the Maker provider when it claimed an outcome without that evidence.",
  "Put each miss in blocking[] or findings[] so the correction loop runs. Do not accept.",
  "Compare the delivered journey with the original goal, not only the Maker's interpretation. Reject a polished result that solves the wrong job or omits an explicit constraint.",
  "Check docs/design.md or openwiki/design.md against the rendered screens: audience fit, hierarchy, legibility and contrast, purposeful color, density, focus states, and compact composition. Report concrete mismatches; personal palette preferences are not blockers.",
  "Verify that the rationale cites supplied or observed evidence, labels assumptions and research gaps, and defines a product-specific system. Reject invented research, a generic template, or unexplained Factory, OpenFactory, or quiet-factory identity leakage.",
  "Check that the actual composition, typography, density, and state feedback implement the documented direction. A different accent on a reused shell is not evidence of a distinct direction. Tie a rejection to the approved brief, a visible mismatch, or a usability defect; never fail an otherwise fitting design merely for using a familiar color or font.",
  "Reject a generic shell that is not the designed journey. Do not require decorative imagery, a hero, or a particular palette. A form is appropriate when that is the user's job.",
  "You are a different model from the maker. Catch what they missed. Do not merge.",
].join(" ");

export const DEFAULT_HANDOFF_GUIDANCE = [
  "Write for the person who runs this next.",
  "Lead with how to start the product and finish the primary job, then say what was verified, with its evidence, and what was not.",
  "Do not claim anything the run did not test.",
  "Keep it short enough to skim.",
].join(" ");

export const RUN_PROMPT_DEFAULTS: Record<RunPromptKind, string> = {
  brief: DEFAULT_BRIEF_GUIDANCE,
  verification: DEFAULT_VERIFICATION_GUIDANCE,
  handoff: DEFAULT_HANDOFF_GUIDANCE,
};
