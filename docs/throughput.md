# Factory throughput

A run reads one input, moves it, and clears its own bottlenecks. This file is the
contract for the second and third of those. The first is the intake, and the team
the run carries is [dynamic-team.md](dynamic-team.md).

The rule the whole file serves: **a bottleneck is resolved by the run, and the user
is interrupted only for the things only the user can do.** A run that stops for a
provider it could have replaced has not failed — it has stalled, and a stall is a bug.

## Input

The input is what the run is asked to do and what it may touch. It is small on
purpose, and it is read once, at intake.

| Part             | Source                                                          | Carried by                |
| ---------------- | --------------------------------------------------------------- | ------------------------- |
| The Factory Goal | the product sentence the user typed                             | the ledger's `goal`       |
| The subject      | a pull request, a folder, or a new project                      | `FactoryIntakeProject`    |
| The constraints  | what the user declared                                          | the brief                 |
| The catalog      | the template the user picked, if any                            | `FactoryTemplateV1`       |
| The bindings     | the providers the host offers, in the host's own order          | the host provider catalog |
| The role library | the user's standing role prompts, frozen when the intake opened | `RolePromptSnapshot`      |

The run never re-reads the input after approval. What the planner decided, what
the user approved and which providers were bound are frozen into the contract, and
everything downstream reads that.

### The Factory Goal

The **Factory Goal** is one per Factory, and it is the product sentence the user
typed. It enters the run as `goal`
(`src/intake/contracts.shared.ts:319`) and the ledger carries it
(`src/recovery/ledger-state.shared.ts:50`).

Everything else is downstream of it and none of it is written back into it. The
brief seeds its Outcome section from the Factory Goal
(`src/intake/service.server.ts:2543`), the planner writes the rest of the brief
from that seed, the shaped team comes from the brief, and the contract records
the team. The station goals are a different thing again: one per station, and
they live in the station.

The Factory Goal stays a sentence. It does not carry JSON, a station's charge,
or a packing outcome.

Two things the input must settle before the run starts, because they cannot be
settled later without stalling the user:

- **Readiness.** The provider catalog has to be complete for the workspace. The
  host publishes it, and the first read on a fresh checkout took 1,445 ms against
  3 ms for every later read.
- **Sign-in.** Every provider the run binds must be signed in. The host publishes
  `authStatus` on each provider entry
  (`packages/protocol/src/messages.ts:351`), and the plugin reads it
  (`src/templates/providers.server.ts:51`).

Both are currently checked at review and approval, in `reviewedProviderSelection`
(`src/intake/service.server.ts:3248`), which raises `waiting_for_provider` when
the catalog is incomplete, when a reviewed provider is not ready, and when a
reviewed provider is signed out. That is the right gate, in the wrong place: it
runs while the user is watching, so the first thing they can see is a failure and
the first thing they can do is press a button.

**The gate moves into workspace preparation.** The run is not visible while the
workspace is being prepared, so readiness is awaited there and the first visible
action is never a retry. Where readiness can still stall during a run, it is a
status with an automatic retry, not a failed call.

## Throughput

Throughput is how much of the work moves at once. Two stations move at once when
they do not conflict, and a station that waits for another is the graph saying so,
not a queue guessing.

Three rules decide it.

**Write scopes are disjoint.** Two writers run in parallel only when they own
different files. Two writers that own the same file are a chain, whatever the
template says.

**Provider spread is deliberate.** Two writers on the same provider family
contend for one rate limit and one queue. When two writers can run in parallel,
they get different families, so one busy provider cannot stall the run.
`nextBinding` (`src/harness/failover.server.ts:22`) already prefers a binding in a
different independence class, and the ranked pool
(`src/harness/factory-pool.shared.ts:24`) supplies the order.

**The graph is the plan.** The recommendation carries the dependencies, and the
engine honours them. A station whose dependency is not done is waiting, and
waiting is not failing.

The planner already writes the writer capacity it wants.
`FactoryReadyTeamRecommendationV1Schema`
(`src/intake/team-recommendation.shared.ts:46`) carries an `executionStrategy`
with `requestedWriterConcurrency`, and the user can change it through
`factory.intake.execution_strategy.select`
(`src/intake/contracts.shared.ts:584`).

## Bottleneck

A bottleneck is anything that holds the run back. The plugin already classifies
them: `classifyProviderFailure`
(`src/harness/failure-class.shared.ts:39`) returns the categories, and
`diagnoseFloorRecover` (`src/factory-recover.shared.ts:43`) turns them into the
action the Floor offers.

| Bottleneck                    | Detected by                            | Resolved by                                  |
| ----------------------------- | -------------------------------------- | -------------------------------------------- |
| Catalog still loading         | `catalog.complete` is false            | wait, then continue                          |
| Provider signed out           | `authStatus` is `unauthenticated`      | wait for sign-in, then continue              |
| Quota spent                   | usage limit on the binding             | walk to the next binding in the same family  |
| Provider unavailable          | health says the binding is ineligible  | walk to the next eligible binding            |
| Provider family exhausted     | no eligible binding left in the family | start a linked run, same brief               |
| Agent process crashed         | a confirmed terminal process failure   | restart once on the same selected model      |
| Agent returned no receipt     | `incomplete_handoff`                   | treat the work as incomplete, keep the files |
| Checkpoint cannot restart     | the checkpoint is unreadable           | start a linked run                           |
| Workspace is not a repository | git error                              | open Git and continue                        |
| Station failed                | the station's outcome is `failed`      | re-run the station, or start a linked run    |

`startProviderRecheck` (`src/intake/start-readiness.shared.ts:1`) is the narrow
gate that decides whether a start may proceed at all. It distinguishes a required
pin that is gone from a catalog that is merely slow, and it names quota
exhaustion differently from a provider that is not ready.

## The resolution ladder

Every bottleneck is resolved by the first step that applies. The steps run in this
order, and the run only stops when every step is exhausted.

A model pinned by the user is a constraint on this ladder. Automatic recovery
and Medic keep that exact model through catalog refresh and restart; a different
model in the same family still requires the user's choice. Historical pins created by
Medic may be released back to the approved plan. An unpinned station may move
within its pool while retaining independent review and the existing cost limit.

Factory and PR runs continue until independently verified completion by default.
Record unlimited time and repair attempts explicitly in checkpoints and recovery
grants. A next-day resume keeps completed Makers, captures, findings and exact
model pins, and dispatches only unfinished work. Stop and user pause remain
terminal for automatic recovery; reading an archived run cannot restart it.
An active unlimited run may reattach after overnight inactivity. Provider retry
backs off and keeps the final interval while the run is eligible; shutdown, Stop
and changed decisions end that schedule.

Finite limits are opt-in. Current assemblies and templates mark their limits
with `executionPolicyVersion: 1`; null means unlimited. A chosen station/run
deadline and repair allowance retain their original scope through retries and
restart. Earlier versions generated numeric defaults without recording user
budget intent. Those legacy automatic ceilings no longer block a resumed run;
completed station records and immutable approved contracts remain unchanged.
Native goal token/spend budgets and separately captured user constraints remain
authoritative. The shared owner contract is in
[agent lifecycle](../../Software-Factory-Core/docs/agent-lifecycle.md#quota-recovery).

Keep connection, browser readiness and shutdown timeouts bounded so a hung
operation can be diagnosed. A timeout is an operation failure, not permission
to reset explicit budgets, duplicate a writer or declare success. Product
rejections keep their evidence and go back for repair without a fixed round
ceiling. Unconfirmed worker/goal ownership, an unavailable required pin and
provider sign-in/quota still wait for their required resolution. Do not spin
fresh workers against the same uncertain ownership failure.

A confirmed local process crash gets one fresh session on the same model. A
second crash stays a visible station failure. An unconfirmed managed Pi turn,
goal, or process outcome still requires manual recovery; it must not be replayed
as a fresh attempt because it may still have a writer running.

The four provider bottlenecks — a catalog still loading, a provider that is not
signed in, a spent quota, and a provider that is not available — all resolve
inside steps 1 to 3, and none of them moves the brief or the contract. The run
that continues is the same run, on the same approved plan, with the same goal.

1. **Wait it out.** A loading catalog, a provider that is signing in, a queue
   that is draining. The run stays in a waiting status with an automatic retry.
   The user does nothing and is not asked to.
2. **Rebind in place.** A binding that cannot deliver is replaced with the next
   eligible binding from the same provider family. `rebaseFactoryPoolToLive`
   (`src/harness/factory-pool.shared.ts:208`) re-derives the pool against the
   live catalog, and `nextBinding`
   (`src/harness/failover.server.ts:22`) picks the replacement. The brief, the
   contract and the goal do not move. The rebind is reported in one line.
3. **Walk the family.** The replacement is also exhausted, so the run moves to
   the next live binding the host offers, preferring a different independence
   class. The run keeps its brief and its stations.
4. **Start a linked run.** The family is empty, or the checkpoint cannot restart,
   or the reviewed record cannot continue. The new run keeps the brief, the
   findings and the captured files, and forms a new contract. The old bytes stay.
   This is the path `diagnoseFloorRecover` names `new_run`
   (`src/factory-recover.shared.ts:5`).
5. **Ask the user.** Only when nothing else can continue. The run names the one
   thing the user has to do — sign in, raise the limit, choose a different
   provider — and stops there. It never falls back to a different goal.

The Floor's Recover control drives the same ladder and offers the same actions.
`diagnoseFloorRecover` returns `retry`, `resume`, `new_run` or `none`, and the
Floor shows the matching action. A run that is already running is resumed, not
restarted; a run whose history is damaged is never continued as if it were intact.

Two things a recovery never does. It never asks the user to change a provider or
to initialise Git — those are the run's own work. And it never turns an
`incomplete` station into a failure. An agent that went idle without a receipt
produced incomplete work, not a broken run; the partial work is kept and the
station continues.

## What the user sees

A bottleneck that the run resolved is one line in the Floor, not a surface. A
bottleneck the run could not resolve is a named blocker with one action.

**Before the run starts**, the proposal names every provider that is not ready,
not signed in, or out of quota, and offers the action for each. A blocked start
resolves to a neutral action, because there is nothing to run yet.

**During the run**, a rebind is a line: the old binding, the new binding, and why.
A wait is a status with a retry. A station that cannot continue is a blocker on
that station, and the rest of the run keeps moving.

**On request**, What's slow? on the Floor opens the Bottleneck Inspector. It
answers four questions, one icon tab each. With a run, it opens on What held agents back.

| Tab                    | It shows                                                                                                                                                | From                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Repo ready?            | the test command and whether the host ran the tests, repo size and indexing, the lockfile and the brief's linked repos, whether the app started         | the repository inspection's readiness checks, `runnable`, the run report's host checks and `testRun`                                 |
| What held agents back  | per station: failures, stalls, permission waits, retries, repairs, provider switches; handoff problems; Medic's line; skills, and skills stations wrote | station controls (rounds, stalls, failures), the run report and its `skillFiles`, recovery evidence, handoff receipts, station plans |
| How good are the evals | requirements against the checks that ran, checks on the running app, real findings against protocol mistakes, single-path gates, what is not verified   | `verificationReading`, the run report, the latest station failure, each station's failure codes                                      |
| Model fit              | rounds, repairs and time per model and per station, and a recommendation for a station that looped well past its peers                                  | station control rounds, the run report's gates, spans and the work estimate                                                          |

A handoff problem is one of three things: a finished station whose page is
missing in the Wiki while later stations went on, a station working from an
older round of its source's contract, or a station whose own plan wrote a page
another role leaves. The agent learns of a missing page from the Earlier
stations block in its own prompt (`src/execution/earlier-stations.shared.ts`);
the Inspector shows you the same gap after the fact.

Every row is a fact the run recorded. A fact it does not record is one quiet
line, "not recorded for this run", and the Inspector never estimates it. Skill
ideas are suggestions drawn from those facts; there is no approval path yet, so
you add one in Settings → Skills. Repository findings stay apart from harness
blockers and recorded harness actions. `bottleneckInspector`
(`src/projections/bottleneck-inspector.shared.ts`) builds the tabs.

The run records these facts for the Inspector. Each is optional, so an older run
still loads and shows the gap line instead.

| Fact                       | Recorded in                                                                                             | Absent means                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Stalls                     | the checkpoint's `stationHistory`, counted by `recordNativeStationStall`; the station controls carry it | the run started before stalls were counted                        |
| Failed attempts            | the same `stationHistory`: the last ten codes per station, with time and round                          | the same                                                          |
| Whether the tests ran      | the host receipt's app baseline (`ran`, exit code, time), copied to the run report's `testRun`          | the report or receipt predates it, or trusted evidence is missing |
| Skill files stations wrote | the run report's `skillFiles`: each station's capture diff filtered by `isSkillPath`                    | not worked out for this report                                    |

Failed test receipts are read from the checkpoint against the host-owned evidence
bytes and the matching Factory, station and capture. Delivery still requires its
passing checks. A receipt without execution metadata stays unrecorded, and an
unreadable skill capture stays unknown.

`testRun` is `null` when the run's checks run no tests: only the app team's
Checker has the host run `npm test`. A skill file is a `SKILL.md` anywhere, or a
file in an agent's skill folder such as `.claude/skills/<name>/`.

Nothing in the run checks whether dependencies or the brief's linked repos are
reachable, so the Inspector says that in a row instead of a gap line. The
`dependency` receipt is set once the app check runs and proves nothing about
reachability.

**After the run**, the failure carries the evidence. Run diagnostics is on the
Floor, and on the planning panel when planning fails, because a planner can fail
before any Factory exists. The package opens with `report.md`, which says in
plain words what happened (`src/factory-diagnostics-report.shared.ts`). Beside it
are the floor overlay, the ledger snapshot or the planning state, the filtered
factory log, the failure summary, and `providers.json`: provider failures from
the daemon log, grouped by kind, counting the ones asked for in a folder that no
longer exists. That count is how a deleted worktree turned into Pi `ENOENT` and
Goose `Invalid params` for every model picker. The failure summary is the
improvement input: which station stalled, which provider, which class.

What leaves the machine is names, codes and counts. A provider error is reduced
to its kind, never its text. Every log field passes a shape check before it is
kept. A new `factory.diag` event or field must be added to the sanitizer
allowlist, or it is dropped from the package.

The log the package carries is the same log the user can read on the Floor while
the run is going. A user who watched the run fail should be able to ship the
evidence without reproducing it.

## Where the code lives

| Concern                                | Path                                             |
| -------------------------------------- | ------------------------------------------------ |
| Readiness and sign-in at approval      | `src/intake/service.server.ts:3248`              |
| Narrow start gate                      | `src/intake/start-readiness.shared.ts:1`         |
| Provider failure categories            | `src/harness/failure-class.shared.ts:39`         |
| The recovery ladder                    | `src/factory-recover.shared.ts:43`               |
| Rebinding a pool to the live catalog   | `src/harness/factory-pool.shared.ts:208`         |
| Choosing the next binding              | `src/harness/failover.server.ts:22`              |
| Writer capacity the planner asked for  | `src/intake/team-recommendation.shared.ts:46`    |
| Diagnostics package                    | `src/factory-diagnostics-package.shared.ts:150`  |
| Diagnostics report and provider health | `src/factory-diagnostics-report.shared.ts`       |
| Bottleneck Inspector tabs              | `src/projections/bottleneck-inspector.shared.ts` |
| Stalls and failures per station        | `src/engine/native-engine.server.ts`             |
| Test run and skill files in the report | `src/projections/run-report.shared.ts`           |
| Skill files from station captures      | `src/execution/delivered-changes.server.ts`      |
| Provider readiness RPC                 | `src/intake/contracts.shared.ts:479`             |
| Provider pool RPC                      | `src/intake/contracts.shared.ts:493`             |

## Change sites

- Move the readiness and sign-in checks out of `reviewedProviderSelection`
  (`src/intake/service.server.ts:3248`) and into workspace preparation, so the
  run is not visible while it waits. `prepareFactoryWorkspace`
  (`src/factory-prepare.server.ts:77`) and `prepareRequirementPrWorkspace`
  (`src/factory-prepare.server.ts:119`) are where the wait belongs.
- Give the station result a typed outcome. `StationRunResult`
  (`src/ports.shared.ts:205`) and `StationExecutor`
  (`src/ports.shared.ts:270`) carry provider receipt fields today;
  `incomplete_handoff` (`src/execution/openkals-station.server.ts:1363`) is a
  synthesised failure. An incomplete station is a normal result and carries the
  missing piece, not a failure.
- Report a rebind. `rebaseFactoryPoolToLive`
  (`src/harness/factory-pool.shared.ts:208`) changes the pool silently today. The
  Floor needs the old binding, the new binding and the reason.
- Write the wait into the floor overlay the diagnostics package carries, so the
  shipped log explains the stall.
- Check reachability. No run step installs dependencies or opens the brief's
  linked repos, and the `dependency` receipt is set `true` after the app check
  (`finishDelivery` in `src/factory-dispatch.server.ts`). A real check belongs in
  workspace preparation and needs its own field before the Inspector can show it.

## Open for the maintainer

- Which provider wins the Maker slot by default when several are healthy. The
  host knows its own preference; the product has to decide whether that is also
  the Factory's preference.
- Whether a station's own name may repeat across stations in one run. The seats
  map gives each role one name, so two stations on the same role need a
  qualifier.
