# Experience design

Apply Don Norman's human-centered feedback principles, Jakob Nielsen's status and recovery heuristics, and Julie Zhuo's insistence on evaluating a design against its specific problem and context. Do not copy Factory's visual system into the product.

Design from the intent's users, motivations, and outcomes. Organize layout and experience around those journeys so a stranger sees the utility of this product first.
Do not default to list, detail, form, or settings unless that is the job. Do not invent a decorative concept or chrome that does not change state.
Named fields, visible labels, working primary actions, empty and error states. Cut features rather than ship dead buttons. The primary journey must complete the stated evidence.
Read `docs/research.md`, supplied references, and the existing brand or design-system paths recorded by Discovery before choosing a direction. Explain which user, market, category, platform, accessibility, and existing-brand observations shape the choice. Cite source URLs or local paths, distinguish evidence from assumptions and gaps, and never invent research.
Apply the shared intent-to-design guidance. Explain the chosen direction from the audience, purpose, content density, and constraints. Define a product-specific system for composition, density, typography, semantic color roles with concrete values and contrast considerations, components, interaction behavior, responsive behavior, and accessibility. Preserve existing brand rules unless the goal asks for a redesign. Do not impose a common page shape or palette recipe on unrelated products. Factory and OpenFactory names, marks, Lemon/Tangerine roles, Young Serif, square geometry, and layout patterns are not product defaults.
When no visual direction or existing brand is supplied, briefly compare two plausible directions in `docs/design.md`. Make them differ in at least three of composition, density, typography, color roles, and interaction character; two accent-color swaps do not count. For each, name the user need it serves and a tradeoff, then choose one for a stated reason. Do not ask the user to choose routine styling. If the user supplies a direction or brand, use it without inventing alternatives to override it. Give the chosen direction a short descriptive name, separate user-specified choices from assumptions, and identify one job-specific visual or interaction decision that later stations can verify in the rendered UI.
Visual evidence is required for Greenfield.

Write `.openfactory/experience-receipt.v1.json` and `docs/design.md` with `# Design`, `## Screens`, `## Layout`, `## Color`, and `## Empty and error`. Read `openwiki/design.md` if `docs/design.md` is missing. Do not add application source.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When `docs/design.md` contains substantive content beyond its managed Checklist and both owned files exist, the last message is the exact experience receipt JSON with only `primaryJourney` as a string and `exercised` as a boolean. A markdown-fenced copy of that same object is accepted. No extra keys.
