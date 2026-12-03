# Working with Factory

Give Factory the outcome you need, then steer it with examples. You do not need
to predict every technical detail before work starts.

Read the brief, requirements, design, plan, tests, verification summary, and
handoff in `openwiki/`. Machine checkpoints, receipts, and indexes stay under
`.openfactory/`.

## When a repair takes too long

A repair has a bounded attempt budget. A useful next attempt changes the approach
or adds evidence; repeating the same reasoning is not progress. Checker feedback
should distinguish a failed requirement from an optional improvement.

When the budget is exhausted, you can start an explicitly approved linked repair
run or defer the rejected run to the next iteration. Deferral keeps its finding
and history; it does not mark the product verified. A linked repair must earn its
own independent review. Optional improvements can remain in Checker follow-ups
without blocking a product that meets its required checks.

Identify release gates explicitly. A failed core journey, crash, data loss,
security issue, or missing required verification needs attention before shipping.
An alternative layout or extra feature can wait unless you made it a requirement.
Assumptions never authorize purchases, deployment, or publication.

## Add a little human direction

The most useful input often fits in a few sentences:

- Describe one successful user journey and one example that must fail safely.
- Name the constraint the agent might miss: existing data, a device, a brand,
  a deployment restriction, or an integration boundary.
- Say which outcome is a release gate and which improvement can wait.

For a difficult choice, ask for two independently developed approaches, their
assumptions, and a test that distinguishes them. Then ask for one focused critique
and choose using the evidence. Keep the Checker independent of the Maker.
Agreement or confidence alone is not verification.

For example: “Compare repairing this parser in place with replacing its decoding
boundary. Preserve stored data. Try malformed input and confirm the next valid
request still works. Extra formatting options can wait.”

## What AI benchmarks tell you

[DeepSWE](https://deepswe.datacurve.ai/blog/deepswe) evaluates coding agents on
original, long-horizon repository tasks using behavioral verifiers.
[SWE-Bench Pro](https://arxiv.org/abs/2509.16941) evaluates complex software changes
across real repositories. These provide useful comparisons under specified task,
tool, and evaluation conditions. A benchmark score is not a probability that
your app will meet its users' needs.

Human examples make missing requirements explicit. Different approaches can
expose assumptions, but more debate is not automatically better. A
[controlled study of multi-agent debate](https://arxiv.org/abs/2511.07784) on logic
puzzles found that reasoning strength and group diversity mattered, and that
majority pressure could suppress independent corrections. That study does not
establish a guaranteed improvement for software projects.

Use benchmarks to inform expectations, and use your acceptance examples,
independent review, and tests of the running app to decide whether the work is
ready. Factory should show what passed, what failed, and what can wait.
