# The proposal surface

Factory 2.0 gives the user one decision: the team that will do the work. The
decision happens on a proposal surface that appears once planning has finished
and disappears the moment the user acts.

The prototype at `openKals/design/factory-team-shaping/index.html` in the openKals
checkout is the visual reference for this surface. It is a mock. This file is
the contract; the code is the product.

## Where it lives

The proposal is a plugin-level overlay above the Plan Factory panel. It is a
`Modal` whose content view is 90% of the window width and 90% of its height,
centered. It appears only after planning completes and a reviewed proposal
exists. It is not a new app surface, a new workspace panel, or a second
conversation.

A plugin overlay keeps the whole change inside the plugin and keeps the app
shell honest. The app owns navigation and the workspace panel; the plugin owns
the decision.

The overlay never appears over a run that is already going, and it never
reappears for a proposal the user already acted on. One decision, one overlay.

## What it shows

The proposal answers five questions in one view:

1. **What work is this?** The Factory Goal the user typed, the size of the work,
   and the acceptance criteria the brief froze.
2. **Who is doing it?** Every station with its name, its responsibility, its
   provider binding, and its authority.
3. **Why is that their charge?** The layer stack, in order, with the winning
   layer marked.
4. **What happens if I do nothing?** Start now, edit first, or start as proposed.
5. **Can this run start?** Every provider that is not ready, not signed in, or out
   of quota, named with the one action that clears it.

The proposal opens on the decision and grows on request. The team shape, the
rationale, the acceptance criteria, the provider pool and the checks are all
collapsible, and a collapsed section still carries a one-line reason.

### The layer stack

A station's charge is an ordered list of layers. Each layer keeps the complete
charge after it applied, so the last layer wins without reparsing prose.

| Layer                 | Origin                                     |
| --------------------- | ------------------------------------------ |
| `pack_lens`           | the pack's own lens for that role          |
| `role_library`        | the user's standing role preference        |
| `goal_responsibility` | the planner's responsibility for this goal |
| `user_edit`           | the edit the user made in this proposal    |

The proposal shows the stack in order and marks the layer that wins. The Floor
shows the same stack behind the merged charge. A charge that reads like three
instructions from three people says so.

### The template choice

The proposal is the shaped team the planner wrote for this work. Beside it, the
runnable templates for this target — a pull request run offers the pull request
templates, a new build offers the new project ones —
`compatibleIntakeTemplates` (`src/intake/template-choice.shared.ts:15`).

**The shaped team is the default.** Picking a template instead makes that
template's graph the proposal, and the planner fills in the briefs rather than the
topology. The proposal says which one it is, so the approval is unambiguous.

Choosing a template is a proposal change, not a second run. It re-derives the
digests and the user starts again from the reviewed state.

### The provider pool

The provider pool is a collapsed disclosure under the team. Expanded, it lists
the live bindings in the host's own order, each with its independence class and
its sign-in state. A provider that is signed out is named, not hidden, and it
cannot be bound while it is signed out.

The pool is informational plus a binding choice. It does not change the host's
defaults, and it does not re-rank the catalog.

### The checks

The checks are a collapsed disclosure under the pool, and they appear only when
something needs attention. Expanded, each check names its condition and offers
the one action that clears it: sign in, switch to another model, or wait.

A blocked start resolves to a neutral action, because there is nothing to run
yet. A check the run can clear on its own — a catalog still loading — says the
run is waiting and offers no button, because there is no button to press.

The rules the checks follow are in [throughput.md](throughput.md).

## What the user can do

The action row carries **Back**, **Start with this team** and **Start as proposed**.
**Edit** belongs to each station, because it edits one station at a time.

Both buttons start the run. One says the user read the team, the other says they
did not, and the line beside them says so: _Either one starts the run._ Nothing
on this surface discards the brief, and nothing on it skips the work.

**Back.** Return to the planning conversation, keeping the brief, team edits and
model effort. Review opens the same proposal again. Native Back and Escape take
this path too; dismissing the overlay never approves or starts a team. Back stays
available when provider readiness blocks Start.

**Start with this team.** Approve the reviewed proposal and start the run. The
approval freezes the brief, the recommendation, the template, and the provider
selection by digest. A later catalog or settings change does not move this run.

**Edit.** Open one station. The editor replaces that station's card in the team
and edits four things:

- the name
- the charge
- the authority
- the provider binding

The charge field starts as the merged text. Saving it adds a `user_edit` layer
on top of the layers below it. It does not rewrite the pack lens, the role
library, or the goal responsibility.

An edit is per run. It belongs to that run's contract and does not change the
role library for the next run, and it does not change the saved template the
team came from.

**Start as proposed.** Start now without reading further. The proposal is a
default, not a gate. It uses the same reviewed proposal and the same digests.

**Save this team as a template.** Write the reviewed team into the workflow
store as a reusable template. It appears in the saved-workflow picker. It does
not touch the running Factory.

## What an edit changes

An edit rewrites the reviewed template and re-derives the digests that bind the
approval. The brief does not change. The recommendation does not change: the
planner's team is still the team, with the user's edits applied to it.

Because the digests move, an edit invalidates any approval that was already
granted. The proposal returns to the reviewed state and the user starts again.

## Saved team templates

The proposal saves the reviewed team as a reusable template. Saving a template
is a template-store write, not a run write: it does not touch the running
Factory, and it does not change the role library. The saved template can be
edited later in the template editor like any other workflow.

A saved team is offered beside the shaped team on the next run of that target,
and it never replaces the shaped team as the default.

A template is a standing choice; the proposal is a decision about this run.

## Standards and artifact links

The links come from a file in the project: `.openfactory/standards.json`. It
lists the design system, the brand, the guidelines and the artifacts as paths
relative to the project root.

```
{
  "designSystem": ["docs/design-system.md"],
  "brand": ["docs/brand.md"],
  "guidelines": ["CONTRIBUTING.md"],
  "artifacts": ["artifacts/reference.png"]
}
```

The proposal lists the links that resolve. A path that does not exist, an
absolute path, and a path that climbs out of the project are not shown. A
project without the file has no links, and no error.

The rule that survives the prototype: a link resolves to a file that exists, or
it is not shown.

## The Floor after a start

The Floor reads the contract. Its header leads with the work: what is building
right now, or what is blocked. The team sits below it as a list of seats on the
lanes, and each seat shows its charge stack behind its Details control.

The Governor row stays a Floor presence. It shows the contract's authorisation
state, not a station that never finishes.

## Mobile

The proposal is one column on a phone. The team is a list, the station editor
replaces its station's card in that list, and the action row stays at the
bottom within reach. The three-column shape in the prototype is a desktop shape
and does not carry over.

Desktop shows the charge stack under each station. Mobile puts the stack behind
the station's own control, the same way the Floor does it.

## The design system governs

The proposal uses the app's design system, not the prototype's palette. It uses
the theme's surfaces, borders and text colors, the platform interface face, and
the app's spacing scale.

One filled accent on the screen, and only on the action that can run. A selected
authority or binding is an Ink bar, not a filled accent. A blocked start
resolves to a neutral action. Inline controls are 32px tall and the overlay's
own actions are 44px, the app's control tiers.

## What 2.0 drops

2.0 is the version that may break the surfaces it owns. It drops:

- the fixed pull-request catalog workflow. The planner shapes the team.
- the planner brief's "solution architecture and reuse" section. The rule moved
  into every station's charge, where it applies to the work.

  2.0 does **not** drop `factory.start` or `factory.launch`. The plugin's own
  Floor composer and agent launcher still call them, so they stay as tagged
  compatibility adapters that refuse the runs they cannot express. They are
  removed when those callers move to the intake.

## What 2.0 does not change

The openKals WebSocket protocol stays backward-compatible. A 2.0 client parses
messages from a 1.x daemon and the other way around.

The role library stays global per role. A per-station edit belongs to its run.

The run contract stays immutable once approved. A different team is a linked
run with its own contract, never an edit of a running contract.

## Where the code lives

| Concern                           | Path                                      |
| --------------------------------- | ----------------------------------------- |
| Charge layers and merge           | `src/station-identity.shared.ts:47`       |
| The proposal overlay              | `src/intake/proposal.client.tsx`          |
| The proposal's view model         | `src/intake/proposal-view.shared.ts`      |
| Per-run edits on the server       | `src/intake/station-edit.shared.ts`       |
| The live provider pool for the UI | `src/intake/provider-pool.server.ts`      |
| Standards and artifact links      | `src/intake/standards.server.ts`          |
| Saving a reviewed team            | `src/templates/store.server.ts`           |
| The proposal's RPC surface        | `src/intake/contracts.shared.ts`          |
| The Floor's work header           | `src/factory-brief-live.shared.ts`        |
| The template choice               | `src/intake/template-choice.shared.ts:15` |
| Selecting a template              | `src/intake/contracts.shared.ts:567`      |
| Provider readiness for the UI     | `src/intake/contracts.shared.ts:479`      |
| The team the proposal carries     | `src/intake/team-compiler.shared.ts:20`   |
