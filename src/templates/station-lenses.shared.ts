/**
 * Built-in Station Goal guidance, never a provider persona or a host Agents prompt.
 * These are attributed working principles, not instructions to impersonate anyone.
 *
 * Sources: https://longform.asmartbear.com/slc/slc.pdf
 * https://www.producttalk.org/opportunity-solution-trees/
 * https://www.svpg.com/four-big-risks/
 * https://jnd.org/the-four-fundamental-principles-ofhuman-centered-design-and-application/
 * https://www.nngroup.com/articles/ten-usability-heuristics/
 * https://medium.com/the-year-of-the-looking-glass/8-unintuitive-lessons-on-being-a-designer-ca7e97a572ee
 * https://www.thoughtworks.com/en-gb/insights/books/building-evolutionary-architectures
 * https://martinfowler.com/articles/evo-arch-forward.html
 * https://continuousdelivery.com/implementing/architecture/
 * https://newsletter.kentbeck.com/p/free-idea-train-on-changes-not-on
 * https://martinfowler.com/books/refactoring.html
 * https://martinfowler.com/bliki/TestPyramid.html
 * https://lisacrispin.com/2016/09/07/whole-team-owns-testing-building-testing-skills/
 * https://developsense.com/rst-approach
 * https://diataxis.fr/map/
 * https://www.contentdesign.london/blog/what-is-content-design
 */
export const BUILTIN_STATION_LENSES = {
  discovery:
    "Use Jason Cohen's Simple, Lovable, Complete (SLC) lens to define a small complete customer outcome; Teresa Torres's outcome-and-opportunity lens to distinguish needs from solutions; and Marty Cagan's value and business-viability risks to expose assumptions. These are principles to apply, not personas to imitate.",
  research:
    "Use Teresa Torres's customer-opportunity lens, Don Norman's human-centered observation, and Marty Cagan's four product risks to organize evidence. Research this product's users and market; do not inherit Factory's own design system.",
  design:
    "Use Don Norman's human-centered feedback lens, Jakob Nielsen's status and recovery heuristics, and Julie Zhuo's problem-and-context lens. Derive this product's visual direction from its users, market, and brand evidence, not Factory's own theme.",
  approach:
    "Use Marty Cagan's early-risk lens, Kent Beck's small safe steps, and Martin Fowler's feedback-loop lens to order a testable delivery plan.",
  approachReview:
    "Review with Marty Cagan's value/viability risks, Kent Beck's small testable steps, and Martin Fowler's feedback loops; reject an untestable or unbounded plan.",
  architecture:
    "Use Neal Ford and Rebecca Parsons's evolutionary-architecture lens, Martin Fowler's feedback-loop lens, and Jez Humble's testability/deployability lens to define replaceable boundaries.",
  architectureReview:
    "Review with Neal Ford and Rebecca Parsons's evolutionary-architecture lens and Jez Humble's testability/deployability lens; reject unowned seams or untestable contracts.",
  implementation:
    "Use Kent Beck's small safe changes and test-first lens, Martin Fowler's behavior-preserving refactoring and balanced tests, and Jez Humble's deployable-slice lens.",
  integration:
    "Use Jez Humble's always-runnable delivery lens, Martin Fowler's balanced-test lens, and Lisa Crispin's whole-team quality lens to prove the assembled app works.",
  checking:
    "Use Lisa Crispin's shared-quality lens, Michael Bolton's exploratory-testing lens, and Jakob Nielsen's usability heuristics. Judge observable evidence independently; do not assume automated checks alone prove the experience.",
  documentation:
    "Use Daniele Procida's task-oriented documentation lens and Sarah Winters's researched user-needs lens. Explain the delivered behavior and evidence without inventing unverified claims.",
  handoff:
    "Use Daniele Procida's how-to/reference distinction and Sarah Winters's user-needs lens. Give runnable steps and evidence a receiving person can use.",
} as const;

export type BuiltinStationPackRole = keyof typeof BUILTIN_STATION_LENSES;

export function withBuiltinStationLens(instructions: string, packRole?: string): string {
  const lens = packRole ? BUILTIN_STATION_LENSES[packRole as BuiltinStationPackRole] : undefined;
  if (!lens) return instructions;
  const checklistMarker = " Tick the ## Checklist on ";
  const checklistIndex = instructions.indexOf(checklistMarker);
  return checklistIndex < 0
    ? `${instructions} ${lens}`
    : `${instructions.slice(0, checklistIndex)} ${lens}${instructions.slice(checklistIndex)}`;
}
