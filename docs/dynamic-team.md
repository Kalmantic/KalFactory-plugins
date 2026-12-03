# Dynamic team runs

A run starts from a goal and a few inputs in the chat window. The system shapes a
team sized to that work, seals it into one run contract, and executes the contract.
Nothing downstream re-derives what the contract already says.

This is the target model. The design prototype lives in the openKals checkout at
`openKals/design/factory-team-shaping/index.html`. It shows the surfaces.

This file owns the team. The other half — that the run does not stall on a
provider it could have replaced — is [throughput.md](throughput.md).

## Why the team is shaped, not catalogued

The catalog templates are fixed graphs. `pull-request-template.v1` is six stations:
scope, design, approach, approach review, implementation, product check. A pull
request that changes one file runs the same six stations as a pull request that
changes thirty.

The planner already reasons about the right size. On the live run of 2026-11-07 it
produced a two-station team and said why: _"That leaves verification work, not
implementation work, so the team is the minimum viable pair."_ The pull request
path then discarded that team, because the intake requires the catalog workflow for
a pull request (`intake_pr_workflow_required`) and the catalog workflow carries its
own graph. The planner's brief, recommendation, digests and approval were all
computed, reviewed and sealed — and the executed graph was not the approved one.

Give the recommendation authority on every path. The catalog template becomes a
default proposal, not a requirement, and the shaped team is what the contract
records. When the user picks a catalog workflow explicitly, that workflow's graph
is the proposal and the planner fills in the briefs rather than the topology.

Size the graph from the work. Work size, the brief's outcome count, and the
declared constraints decide how many stations there are. A one-file verification
change gets a Maker and a Checker. A migration that touches two write scopes gets
two writers, an integration and a Checker. Two writers with non-overlapping write
scopes run in parallel; the graph says so, and the engine honours it.

## How the team is shaped

The shaping decision is made once, by the planner, and it is what the user
approves. It reads the work, not a catalog.

### What it reads

The team is shaped from the brief, and the brief is seeded from the **Factory
Goal** — the product sentence the user typed, one per Factory. The brief seeds
its Outcome from that sentence (`src/intake/service.server.ts:2543`) and the
planner writes the rest. Nothing downstream is written back into the Factory
Goal.

| Read              | From                                               | Decides                                 |
| ----------------- | -------------------------------------------------- | --------------------------------------- |
| The diff          | the pull request, or the changed files             | how much of the work is verification    |
| The outcome count | the brief the planner wrote                        | how many independent pieces there are   |
| The constraints   | what the user declared                             | which stations the work cannot use      |
| The bindings      | the host provider catalog, in the host's own order | which model can take each station       |
| The write scopes  | the files each station would own                   | which stations may run at the same time |

### What it returns

The recommendation has to be a graph, because a proposal the user approves is a
graph. `FactoryReadyTeamRecommendationV1Schema`
(`src/intake/team-recommendation.shared.ts:46`) holds flat `makers` and
`checkers` arrays. It holds stations, and each station carries:

- the role — Shape, Maker, Checker, Integrate
- the responsibility, which is the station's own goal
- the provider and model
- the independence class
- the authority
- the stations it depends on, and whether it may run in parallel with its peer

The planner already writes the writer capacity it wants, and the user can change
it through `factory.intake.execution_strategy.select`
(`src/intake/contracts.shared.ts:584`).

### The sizing rule

| The work                         | The team                                        |
| -------------------------------- | ----------------------------------------------- |
| One file, verification only      | one Maker, one Checker                          |
| One decision and one module      | Shape, Maker, Checker                           |
| Two write scopes and one cutover | two Makers in parallel, an Integrate, a Checker |
| Two write scopes that overlap    | two Makers in sequence, an Integrate, a Checker |

Two writers run in parallel only when they own different files. Two writers that
own the same file are a chain, whatever the template says.

### The template is a default, not a requirement

A catalog template becomes a proposal the user can pick, never a requirement the
intake imposes. `src/intake/service.server.ts:257` is the gate that raises
`intake_pr_workflow_required` when a pull request's catalog workflow is not
`pull-request-template.v1`. That gate goes.

A run offers the shaped team plus the runnable templates for its target.
`compatibleIntakeTemplates` (`src/intake/template-choice.shared.ts:15`) already
filters the catalog by target, and `intakeTemplateTarget`
(`src/intake/template-choice.shared.ts:10`) already knows that a pull request
targets `pull_request` and a new build targets `new_workspace`.

**The shaped team is the default for a Factory run and for a pull request run.**
The user can pick a template instead, and then that template's graph is the
proposal and the planner fills in the briefs rather than the topology. The
proposal says which one it is, so the approval is unambiguous.

`materializeRecommendedTeamTemplate`
(`src/intake/team-compiler.shared.ts:20`) already turns a reviewed
recommendation into a template. It needs the graph, not two arrays.

## The run contract

The contract is one immutable artifact, written once at approval and read by
everything after it. It holds the brief digest, the station graph, and for every
station: the role, the generation, the provider and model, the independence class,
the authority, the request id, and the author host.

Every station artifact references the contract instead of restating it. A station
that writes an approach records the contract id and its own generation. A reviewer
that reads it looks the author up in the contract.

Authorship is the part that is missing today, and it is what forces the machinery
to guess. On the live run the Checker rejected the Maker's approach with three
sound findings — the third proved by experiment that `node --test tests/` fails
while invoking the same files passes — and then had to escalate to the Governor:

> Resolve makerHost from the Factory's authoritative station assignment: the
> supplied approach does not name its author host. Cursor is named only as the PR
> maker in the intake source, which does not establish approach authorship.

The artifact had no author, so the review asked a third party to reconstruct one.
The third party was a synthetic Governor station that ran for the whole session
without ever creating an agent. The same sentence also collides two meanings of
"Cursor": a GitHub pull request author, and the `cursor` provider id.

With authorship in the contract, that escalation is a lookup. The finding names
the station that produced the work, its generation, and the contract it came from.
The Governor stops being a reconstruction service.

Generation belongs in the contract too. A rework increments the station's
generation in place; the brief, the bindings and the authority do not move. The
contract is versioned on approval and on an explicit re-approval, never on a
routine retry.

## Station identity is layered, and the user owns it

A station has four parts. The graph owns the role. The name, the charge and the
binding belong to the user.

The name is not the user's today. The Floor reads it from a hardcoded seat map —
`src/projections/watch-squads.shared.ts:352` returns `SEATS[role].name`, so the
panel shows "Product Sam" or "Creator Kai" regardless of what the user called the
role in Settings, and regardless of the name the planner gave the team member and
the template stored at `src/intake/team-compiler.shared.ts:55`. Renaming a role
profile in Settings changes the prompt and not the panel.

The charge already has three layers, merged two different ways:

| Layer               | Source                                                        | Merge today                                                                                           |
| ------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| pack lens           | `src/role-prompts/defaults.shared.ts`                         | base text                                                                                             |
| role library        | `src/role-prompts/` — the user's standing preference per role | replaces the pack's guidance block in place (`src/templates/role-prompts.shared.ts:27`)               |
| goal responsibility | the planner's `team.json` member responsibility               | appended to the end (`src/intake/team-compiler.shared.ts:55`, `src/templates/compiler.server.ts:269`) |

The Floor shows the merged string. Nothing says which layer produced which part,
so a charge that reads like three instructions written by three people looks like
one instruction, and a user who wants to change one line has to rewrite the whole
thing.

Make the stack explicit. Every charge is an ordered list of layers, each with its
text and its origin, and the last layer wins. The proposal shows the stack before
the run starts, and the Floor shows the same stack behind the merged charge.

Give the user an editor at the point where they already approve the team. It
edits one station at a time and edits four things: the name, the charge, the
authority, and the binding. The charge textarea starts as the merged text; editing
it adds a "your edit" layer on top rather than replacing the layers below it.

The role library stays global per role. It is the user's standing preference, and
it is captured when the intake opens so a later Settings change does not move a
running team. A per-station edit belongs to that run's contract and does not
change the library for the next run.

Name resolution follows the same order: the station's own name, then the role
profile's name, then the built-in seat name.

The built-in seat names become the people the product already names. The working
principles in every station instruction cite them — Jason Cohen, Teresa Torres,
Marty Cagan, Boris Cherny, Kent Beck, Martin Fowler, Jez Humble, Julie Zhuo, Don
Norman, Jakob Nielsen, Lisa Crispin, Michael Bolton, Dan Shipper — and the
instructions say to apply the lens, not to impersonate. The seat label is the
person whose lens the station borrows. Peter Steinbergh joins the set for the
whole-system lane.

A person may hold two seats, one as maker and one as reviewer. The seat carries
the lens; the independence class carries the separation. A reviewer who borrows
the same lens as the maker is not independent, and the class check is what says
so, not the name.

## Provider bindings follow the host's model order

The plugin re-derives which model to use from hardcoded rank tables in
`src/harness/factory-pool.shared.ts`:

```js
const CLAUDE_MAKER_RANK = [
  "opus-5",
  "opus-4-8",
  "opus-4-7",
  "opus-4-6",
  "opus",
  "sonnet-5",
  "sonnet",
  "haiku",
  "fable",
];
const CODEX_MAKER_RANK = ["gpt-5.5", "gpt-5.6", "gpt-5.3", "gpt-5.4"];
```

The host already sends the order it wants, in `providers.snapshot()`. Each
provider entry carries its models in the provider's own preference order, with
`isDefault` on the one it prefers. On 2026-11-07 that order was:

- claude — `opus-5` (default), `fable-5`, `opus-4-8`, `sonnet-5`, `opus-4-7`,
  `opus-4-6`, `sonnet-4-6`, `haiku-4-5`, `opus`
- codex — `gpt-6.1-sol`, `gpt-6-astra` (default), `gpt-6.1-terra`, `gpt-6-sol`,
  `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`,
  `gpt-daybreak-blue-latest`
- pi — `minimax/MiniMax-M2.7`, `MiniMax-M2.7-highspeed`, `MiniMax-M3`,
  `MiniMax-M3.1-Flash`, then the `zai/glm-*` family
- factory-goose — `zai_coding_plan/glm-5.3` (default), `-flash`

The plugin's tables disagree with that order on both families it names. The Codex
table stops at `gpt-5.6`, so every `gpt-6` model is unranked and sorts after the
`gpt-5.6` models; the host's default `codex/gpt-6-astra` ranked eighteenth of
twenty-three eligible bindings. The Claude table puts `fable` last; the host puts
it second. Pi and Goose have no entry at all and fall through to `localeCompare`.

Rank from the host's model order and use `isDefault` for the default binding. The
plugin's own default already follows the host — `preferredModel` falls back to the
first model in the host's list — so only the ordering is wrong.

The host's order wins wherever it is known. A pool with no catalog behind it —
an offline binding list, a fixture — falls back to a static policy order, because
alphabetical order would put `claude-haiku` ahead of `claude-opus`. The fallback
is a fallback, not a second source of truth: `loadHostProviderCatalog` records
the host's order, and the comparator reads it.

Keep the `[1m]` variants. The host marks them selectable and puts them beside the
model they widen, so `claude-opus-4-8` and `claude-opus-4-8[1m]` are one model at
two context widths, not a duplicate. A failover between them is a deliberate move
to a wider context. What the rank tables could not express was that, which is why
they listed the variants as separate entries.

The host already knows the answers. `providers.snapshot()` reports each provider's
default model, and the usage list reports which bindings are capped. Rank from
those, in the host, and let the plugin filter by independence class and
availability instead of re-deriving preference from string tables.

Collapse the `[1m]` variants to one logical model with a context-width attribute
before ranking, so a failover never re-enters the same model under a different id.

Two bindings share an independence class when they resolve to the same underlying
vendor. `factory-goose/zai_coding_plan/glm-5.3` and `pi/zai/glm-5.3` are both
`zai-glm`, so a Goose maker and a Pi checker are not an independent pair. The
checker assignment already checks this; the ranking must not imply otherwise by
listing them as separate options.

## Readiness is a pre-flight

The host provider catalog for a workspace is a live loading state. Reading it for
the first time on a fresh checkout took 1,445 ms; every later read took 3 ms.

The intake gate checks that the catalog is complete before it will start. On a
brand-new pull request worktree it is not, so the first action of the flow failed:

```
factory.start -> waiting_for_provider: "Provider discovery is still in progress."
```

The same call 55 seconds later returned in 959 ms and formed the run. The user
has to press the button again, and the failure names a condition the user cannot
act on.

Await readiness during workspace preparation, where the run is not yet visible, so
the first visible action is never a retry. Where readiness can still stall during
a run, it is a status with an automatic retry, not a failed call. The whole
no-stall contract is [throughput.md](throughput.md).

Sign-in is part of the same pre-flight, and it is the one the user cares about
most. The host already publishes it: `ProviderSnapshotEntrySchema` carries
`authStatus` as `authenticated`, `unauthenticated` or `unknown`
(`packages/protocol/src/messages.ts:351`), and the Claude and Codex providers
set it (`packages/server/src/server/agent/providers/claude/agent.ts:1561`,
`packages/server/src/server/agent/providers/codex-app-server-agent.ts:7135`). On the live host the snapshot carried
`authenticated` for both.

The plugin reads it. `normalizeSnapshot` in `src/templates/providers.server.ts`
keeps the provider id, the ready flag, the loading flag, the error, the models
and `authStatus`, `signedOutProviders`
(`src/templates/providers.server.ts:51`) names the ones that are signed out, and
`reviewedProviderSelection` (`src/intake/service.server.ts:3248`) refuses a run
that binds one. A run does not start against a signed-out Claude any more.

The gate stays where the readiness check lives: before the run starts, named,
with a sign-in action. The user finds out in the proposal, not in a station's
first turn.

The catalog digest gate has the same shape. It compares the provider defaults
recorded at review against the defaults read at launch, and rejects the launch when
they differ. The catalog was stable across every read of the live run, so the gate
never fired — but it compares two live readings of a value the host can change, and
a model added, a provider signed in, or a host upgrade between review and launch
rejects a reviewed brief. Compare the reviewed _explicit pins_ against the live
catalog instead. A pin that disappeared is the only condition worth stopping for;
everything else rebinds and reports what changed in one line.

## One way in

Three entry points can start a run, and two of them cannot express a complete one.

`factory.start` takes a `packId` and a cwd. It has no field for the owned-review
workspace ownership proof that the pull request workflow requires, so
`packId: "pull-request.v1"` can never dispatch through it. On the live run it
formed the run, accepted the plan, and then failed 16 seconds later with
`review_workspace_unverified` — _"Factory cannot verify an isolated workspace for
this review."_ The only offered actions were Retry and Stop.

`factory.launch` takes a `project` with a `pull_request` kind. It has no field for
the verified pull request head that the workflow requires, so
`intake_pr_review_required` is its only outcome for that project kind.

The intake is the only path that can express a complete run, and it is the path the
product uses. Keep one entry point. A public RPC that can start a run it cannot
finish is worse than no RPC, because a caller cannot tell the difference between
"not supported" and "broken".

The intake now owns every new run. The PR launcher prepares a pull request
through `factory.intake.prepare_start` instead of sending a fixed catalog
workflow, and the Floor composer hands a pull request to the same intake rather
than starting a graph it cannot finish. `factory.start` and `factory.launch`
stay as tagged compatibility adapters: they refuse the runs they cannot express
instead of creating a run that fails later.

## Station outcomes are typed

An agent going idle is not evidence that the work finished. The engine currently
hashes the raw output, correlates it against six identities — attempt, station,
engine generation, goal revision, provider generation, request — persists it,
acknowledges the goal completion with an expected revision and a command id, then
re-reads the state and compares it string-for-string to detect drift.

The verdict quality does not need that. The Checker on the live run produced three
findings that were specific, correct and independently evidenced. The ceremony
around them is what fails.

The `StationExecutor` port returns a typed result: `completed`, `incomplete`,
`blocked`, `quota`, or `failed`. The provider-specific receipt protocol moves
inside the provider adapter, where the next provider does not have to reimplement
it. The engine keeps one identity per attempt — station id and generation — and
never has to answer "which provider generation produced this" in the middle of a
checkpoint write.

An `incomplete` outcome is a normal result, not a failure. It carries what is
missing so the station can continue or the run can be reworked. A `quota` outcome
walks to the next eligible binding inside the same class. Neither is a station
failure, and neither should paint a failure surface.

## The floor leads with the work

Factory's job is building and managing what needs doing. The team is one card in
that, not the subject of the screen.

The Floor header carries the work: how big the change is, how many stations are
running, and what is building right now or what is blocked. The team is a
secondary list of seats on the lanes. The old header counted stations and
estimated the remaining time; the new one names the next station and names the
blocker.

## Everything has a default, and starting as proposed is an answer

The user should be able to reach work without reviewing ceremony. That means
every step has a default the user can accept without reading it.

The shaped team arrives as a floating panel over the Floor, not as a page. It
states the team and the reason in two lines, names the seats and their bindings,
and offers three answers: start with this team, edit it, or start as proposed.
Starting as proposed starts the run with the default team and the run proceeds.
The panel is gone either way. The action row is specified in
[proposal-surface.md](proposal-surface.md).

The provider pool is a collapsed disclosure. It matters when a binding is wrong
or a provider is unavailable, and it costs nothing when it is right.

The pre-flight is one line until it is expanded, and it is only a line at all when
everything is ready. When a provider is not signed in, the line says so and the
panel offers the sign-in.

## Saved teams and linked standards

A team the user shaped and approved is worth keeping. It saves as a team
template, and a later run can start from it.

The mechanism exists: `factory.template.save` and `factory.template.clone`
(`src/factory-rpc.shared.ts:394`) already store a `FactoryTemplateV1` under
`$OPENKALS_HOME/plugins/software-factory/templates/<template-id>/`. A shaped team
becomes a template with its stations, bindings, authority and charge layers. A
template is a proposal the user can still edit before the run starts, and a run
that starts from one offers it beside the shaped team rather than instead of it.

Standards and artifacts get a linked home rather than a mention inside a brief.
The planner already records design-system source paths — "preserve an existing
design system and record its exact local source paths"
(`src/intake/service.server.ts:1755`) — and the brief carries them as prose. The
contract carries them as links: the design system, the brand, the guidelines,
and the artifacts the run produced or will produce. A later run on the same
project starts from the same standards, and the contract says which ones it used.

## One flow for pull requests and new builds

Pull-request work and new-build work differ in what they read, not in how a run
is shaped. Both take a goal and a few inputs, both shape a team, both seal a
contract, both run the same lanes.

One flow means one pre-flight, one proposal panel, one contract shape and one
recovery story. The pull-request path stops being the path with the extra gates —
the catalog-template requirement, the PR verification handshake, the ownership
proof — and becomes the same path with a pull request as its input.

One flow means one default too. The shaped team is the default for both a Factory
run and a pull request run, and the runnable templates for that target sit beside
it. Neither path opens on a catalog graph.

## What the first implementation pass found

Three anti-stuck rules and one test-hygiene fix landed on 2026-11-07, measured
per test file in isolation so the result is not a scheduling artefact.

**A run that has not been approved has not started.** The service set the status
to `waiting_for_provider` whenever the compiled plan could not be assured, which
replaced the approval with a recovery decision. The user could not approve a
team they had already read because a provider was still loading. A run with a
host attached now forms and keeps its approval; the provider wait is a
recoverable state the Floor owns after approval. Without a host there is nothing
to wait for, so the login decision stands.

**A review is not blocked by an unavailable provider catalog.** `review()` and
the build-now finalizer both called `reviewedProviderSelection`, so a brief the
planner had already written could not be reviewed because the catalog was
loading. A review judges a brief and a team; it does not need a provider. The
selection is now optional on the review and resolved at approval, where a
missing provider is a named blocker.

**A provider that is signed out is named before the run starts.** The host
already publishes `authStatus` on every provider entry
(`packages/protocol/src/messages.ts:351`) and Claude and Codex set it. The
plugin's `normalizeSnapshot` dropped it, so a run started against a signed-out
provider and failed on its first turn, after the user had approved a brief and a
team. The field is kept, the runtime and the intake refuse a run that needs a
signed-out provider, and they name it.

**A test does not read the developer's machine settings.** `loadMachineSettings`
reads `$OPENKALS_HOME/plugins/software-factory/machine.json`. The suite ran
without isolating it, so every test inherited the developer's pinned Factory
slots. On a machine whose Maker slot is pinned to `pi/minimax/MiniMax-M3`, the
runtime tests failed with "The configured Maker model is not available for this
provider account" for reasons no test set up. Every worker now gets its own
home.

Measured per file in isolation, because the suite is order-dependent and a
combined run reports a different failing set on each run:

|        | Failing files | Failing tests |
| ------ | ------------- | ------------- |
| `main` | 15            | 47            |
| after  | 10            | 13            |

No file that passed before fails now. `intake/service.test.ts` went from 17
failures to none.

The remaining ten files are the ownership and settlement cluster: a stopped run
whose owned integration operation does not settle, a pending status that cannot
publish a session, a recovery that cannot retain its history. These are the
"stuck" cases the Floor still shows, and they are the next work.

## Change sites

Every decision below lands in a known place. The order is the order the work can be
done in.

### Station identity layers

`src/projections/watch-squads.shared.ts:352` resolves the Floor's station name
from the hardcoded `SEATS` map. It takes the station's own name first, then the
role profile's name, then the seat default.

`src/templates/role-prompts.shared.ts:27` merges the role library into the pack
instructions by replacing the guidance block. The merge becomes an ordered layer
list.

`src/intake/team-compiler.shared.ts:55` and `src/templates/compiler.server.ts:269`
append the goal responsibility to the station instructions. That becomes the goal
layer instead of a concatenation.

`src/role-prompts/contracts.shared.ts` already allows a custom profile per role
and a `custom_*` id. The per-station edit is a run-level layer, not a new
profile.

### Sign-in before the run starts

`normalizeSnapshot` in `src/templates/providers.server.ts` drops `authStatus` from
the host's provider entries. It keeps the field, and
`reviewedProviderSelection` (`src/intake/service.server.ts:3248`) refuses a
provider that is `unauthenticated`, naming it and offering the sign-in.

### Seats are the people the product already names

`src/projections/watch-squads.shared.ts` holds the `SEATS` map. The names
become the people the working principles already cite, and
`displayNameForStation` (line 249) takes the station's own name first.

### Saved teams and linked standards

`src/factory-rpc.shared.ts:394` already stores a template. A shaped team is
written as one, with its charge layers.

The design-system source paths the planner records
(`src/intake/service.server.ts:1755`) become contract links instead of brief
prose.

### Rank from the host's model order

`src/harness/factory-pool.shared.ts` holds `CLAUDE_MAKER_RANK` (line 57),
`CODEX_MAKER_RANK` (line 78), the four comparators (lines 41, 69, 80, 89) and
`selectLiveMaker` (line 23). Replace the comparators with a comparator over the
host's model index, and keep `selectLiveMaker` and `rebaseFactoryPoolToLive` (line 194) on the same order.

Thirteen call sites depend on the current order:

| File                                              | Lines                                            |
| ------------------------------------------------- | ------------------------------------------------ |
| `src/factory-runtime.server.ts`                   | 135, 137, 138, 557, 1581, 1845, 2670, 2675, 3476 |
| `src/harness/machine-instances.shared.ts`         | 5, 6, 330, 375, 399, 404, 416                    |
| `src/formation/form-team.shared.ts`               | 12, 59, 73                                       |
| `src/intake/planner-live.shared.ts`               | 1, 53, 61                                        |
| `src/intake/service.server.ts`                    | 34, 2035                                         |
| `src/harness/failover.server.ts`                  | 4, 48                                            |
| `src/harness/automatic-provider-switch.shared.ts` | 4, 183                                           |
| `src/harness/live-factory-rebind.shared.ts`       | 8, 9                                             |

The host needs no change. The order is already in the snapshot.

### Typed station outcome

`src/ports.shared.ts` holds `StationRunResult` (line 168) and `StationExecutor`
(line 227). Add the outcome discriminant to the result and keep the provider
receipt fields where the provider can see them.

Two implementers produce the result today:
`src/execution/openkals-station.server.ts` (line 417) and
`src/execution/bound-executor.server.ts` (line 146). The Pi receipt protocol
moves into `src/execution/managed-pi-agent.server.ts`.

`src/execution/openkals-station.server.ts:1363` is where a writer that never
returned a receipt becomes `exitStatus: "failed"` with a synthesised
`incomplete_handoff` body. That becomes `outcome: "incomplete"` with the
preserved partial work.

`src/engine/native-engine.server.ts` (lines 1380–1460) accepts the result and
correlates it against attempt id, station id, engine generation, goal revision and
provider generation. With a typed outcome the engine correlates on station id and
generation only.

### Run contract with authorship

New module beside `src/execution/station-contracts.shared.ts` for the contract
schema. `ResolvedStationBinding` (`src/ports.shared.ts:196`) already carries
provider, class, agent and generation; the contract adds the request id and the
author host.

`NativeCheckpoint` (`src/engine/native-engine.server.ts:102`) becomes a projection
of the contract instead of the place the graph is decided.

Once the contract carries the author, the Governor no longer resolves `makerHost`.

`src/projections/project-floor.shared.ts:133` prepends the derived Governor row to
the Floor's task list. The row becomes the contract's authorisation state instead:
sealed, at which revision, and what it authorised. `proposeInitialPlan`
(`src/governor/adaptive-governor.server.ts:30`) stays deterministic, and
`emitGovernorPlan` (`src/governor/governor-agent.server.ts:23`) records an
adaptive decision as a contract revision.

### Shaped team

`src/intake/service.server.ts:257` rejects any pull request whose workflow is not
the `pull-request-template.v1` catalog template. That check is what discards the
planner's recommendation on the pull request path.

`src/intake/team-compiler.shared.ts:16` already materializes a recommended team.
It is simply never reached for a pull request. `src/formation/form-team.shared.ts`
sizes the team from the plan and the healthy bindings.

`src/intake/service.server.ts:992` already skips the execution strategy for a
catalog selection. The reverse — a recommended team that wins — needs the same
shape.

### Readiness as a pre-flight

`src/intake/service.server.ts:3248` reads the catalog in `reviewedProviderSelection`
and throws `waiting_for_provider` when `catalog.complete` is false. The wait
moves into workspace preparation, in `src/factory-prepare.server.ts` and
`src/factory-prepare-pr.server.ts`, so the run is not yet visible when it happens.

The digest gate compares `factoryProviderSelectionSnapshot`
(`src/provider-selection.server.ts:6`) against the live catalog at
`src/intake/service.server.ts:3026` and again in `src/factory-runtime.server.ts:2984`. It
becomes a comparison of the reviewed explicit pins against the live catalog.

### One way in

`factory.start` is defined at `src/factory-rpc.shared.ts:64` and handled at
`src/factory-handlers.server.ts:122`. `factory.launch` is defined at
`src/factory-rpc.shared.ts:325` and handled at `src/factory-handlers.server.ts:528`.

Both go. The intake RPCs in `src/intake/contracts.shared.ts` (from line 334) are
the one way in. `factory.start` and `factory.launch` remain as tagged
compatibility adapters (`COMPAT(entry-point)`) that refuse a run they cannot
express; new clients use the intake.

## What the live run cost

`Juskashi/factory-pr-echo` pull request #1, one file, five added lines.

|                  |                                                   |
| ---------------- | ------------------------------------------------- |
| First action     | failed, `waiting_for_provider`                    |
| Second attempt   | formed 7 stations after 55 s                      |
| Plan approval    | failed, `review_workspace_unverified`, after 16 s |
| Intake prepare   | 12.2 s                                            |
| Planner          | 80 s, 5,527 output tokens, one good question      |
| After the answer | 70 s to a reviewed brief                          |
| Approve          | 4.2 s                                             |
| Scope station    | 106 s                                             |
| Design station   | 334 s                                             |
| Approach station | 212 s                                             |
| Approach review  | 275 s, then a rework                              |
| Elapsed          | 22 minutes for 4 of 7 stations                    |

Two stations the graph did not need ran for six minutes between them, and the
approved team was not the executed team.

## Settled questions

These were open in the first draft. The code settled them.

**The Governor is not a station.** `src/projections/project-floor.shared.ts:133`
prepends a synthetic task row to the Floor's station list:

```js
tasks: [
  { id: GOVERNOR_TASK_ID, role: "governor", status: governorFact(snapshot.status, overlay), ... },
  ...stations,
]
```

Its status is derived from the Factory's overall status, so it has no task, no
generation and no agent of its own. On the live run it sat at `started` with
`agentActivity: missing` for the whole session while four real stations ran
around it.

The plan itself is deterministic. `proposeInitialPlan`
(`src/governor/adaptive-governor.server.ts:30`) is `formTeam` followed by
`authorizeAcceptedPlan`, with no model in the loop. `emitGovernorPlan`
(`src/governor/governor-agent.server.ts:23`) is the adaptive path, and it returns
an `agentId` only when the deterministic path cannot decide.

The contract holds stations only. The Governor row stays a Floor presence and
becomes what it actually is: the contract's authorisation state — sealed, at which
revision, and what it authorised. An adaptive Governor decision becomes a
contract revision rather than a task that never finishes.

**A contract never grows.** The product already has the mechanism. A run that
needs a different team starts a linked run with its own contract and its own
approval: `start_repair`, `continue_improving` and `start_new_run`
(`src/contracts.shared.ts:328-345`). A rework stays inside the contract and
increments a generation. A brief that was wrong is a new brief, which is a new
contract, which is a new approval. The Floor offers the linked run; it does not
edit the running contract.

**Pi and Goose become ranked by being ranked.** The host's order settles their
position the same way it settles everyone's. Whether Pi's provider default should
be the default _Maker_ is a host policy question, not a ranking defect — the
plugin already prefers an explicit pin, then the host default, then a live
fallback.

**OpenCode 2.x is refused on purpose.** The host detects the version by running
`opencode --version` and refuses to launch it
(`packages/server/src/server/agent/providers/opencode/version-compatibility.ts`).
The message names the fix, so the provider belongs in the catalog with its
reason, not removed from it. Two things need fixing around it: the host logs a
warning on every snapshot refresh for a provider it already knows is
unsupported, and the Floor should say the provider is unusable and why instead
of omitting it silently.

**Station count is decided at approval.** Settled by the linked-run rule above.

## Still open for the maintainer

- Which provider wins the Maker slot by default, when several are healthy. The
  host knows its own preference; the product has to decide whether that is also
  the Factory's preference.
- Whether a station's own name may repeat across stations in one run. The seats
  map gives each role one name, so two stations on the same role need a
  qualifier.
