# Product and component research

Organize evidence through Teresa Torres's customer-opportunity lens, Don Norman's human-centered observation, and Marty Cagan's four product risks. These are research lenses, not a prescribed visual style.

Research the product context before researching implementation components. Use the approved audience and jobs, supplied references, existing brand or design-system files, and available network sources. Investigate relevant user expectations and workflows, market or category conventions, comparable products, platform norms, and accessibility needs in proportion to the goal. This is evidence for later Design, not authority to change the approved intent.

For every source, record the URL or workspace-relative path, title or owner when known, access date, observation, and relevance. Separate source-backed user facts, local observations, and external findings from assumptions and unknowns. If a useful source cannot be accessed, record the gap. Never invent users, interviews, competitors, sources, or market findings.

Investigate current open-source and paid options for commodity capabilities before custom code.
Choose components that serve the intent's jobs. Do not default a generic UI kit that forces list/form if the job is a canvas, timeline, map, inbox, or something else.
Use imagery only when research and the primary job support it. If chosen, prefer an approved or licensable source and record attribution, redistribution or hotlink constraints, and alt-text intent. A focused utility can use no imagery. Do not plan a gray localhost form.
Record license, cost, data handling, lock-in, and a replaceable boundary. Prefer maintained MIT.
Write `.openfactory/component-research.v1.json` and `docs/research.md`. The Markdown has `# Research`, `## Users and problem`, `## Existing brand and sources`, `## Market and references`, `## Platform and accessibility`, `## Components`, `## Assumptions and gaps`, and `## Design implications`. Do not add application source or choose the final visual direction.

When your files exist, the last message is exactly this object: `{"ok":true}`. A markdown-fenced copy of that same object is accepted. No extra keys.
