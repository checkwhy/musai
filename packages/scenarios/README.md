# Scenarios

A scenario directory holds `scenario.json` (steps, replay, holds and unrecorded lists), a
`<name>.test.ts` calling `runScenario`, its fixture packs, and recorded answers under
`expected/`, one `.stdout` per step.

Every step runs `packages/distribution/dist/bin/cli.js`, never the source directly, so the root `pnpm test`
builds every package before it runs any suite; a filtered run of this package alone
(`pnpm --filter @musai/scenarios test`) needs `pnpm -r build` run first or it exercises whatever
build was already sitting in `dist`.

A step's `args` may use `$WORKSPACE`, `$REPO`, `$SCENARIO` for the three directories, `$HOME` for
the home every step runs under, spelled `<home>` in recorded bytes, and
`${step.path}` for a dotted field of an earlier step's parsed JSON output —
`${book.minted.1.record.slot}` reads the slot `book` minted second.

A scenario's workspace is named for the scenario inside a fresh directory under the OS temp dir,
one per run and shared by its two passes, so two runs at once, from one clone or two, share
nothing; `normalise` spells it `<workspace>` in every recorded byte.

`$KEYS` is a copy of the scenario's own `keys/`, made owner-only beside the workspace, since git
keeps no file mode and `ssh-keygen` refuses a key others may read. An Ed25519 signature is
deterministic, so a scenario that signs with a committed key, as `scopes` does, records the
same bytes on every run. That key's private half is published here, so `doctor` refuses any
workspace whose `allowed-signers` trusts it.

A workspace a step makes takes a committed pair from `packages/test-support/keys/` as its own key
through `MUSAI_WORKSPACE_KEY`, `workspace-signing-key`, so what it signs repeats on every run;
`normalise` spells it `<workspace-key>`.

A `commit` step, `{ "id", "commit": { "repo", "from", "message" } }`, replaces everything in
`repo` but `.git` with a copy of `from` and commits it, creating the repository on first use; a
`repo` outside the run's own directory, `$REPO` among them, is refused, since emptying it would
empty the clone the suite runs from. A `copy` step, `{ "id", "copy": { "from", "to" } }`, copies
the directory `from` into `to`, a folder that is no repository. The
author, the committer, both dates and the empty system and global git configuration are pinned, so
the same trees committed in the same order answer the same commit on every run on one machine; its
output is `{ "commit", "tree" }`, read by later steps as `${step.commit}`. With no `message` it
stages `from` and commits nothing, a repository before its first commit, its output's `commit`
`null` and `tree` the staged tree's. An `edit` step
appends a string (`append`), writes a whole JSON object whose string leaves have their
placeholders resolved (`json`), so a path it names stays valid JSON whatever separator it carries,
or removes the file (`remove: true`).

A `trust` step, `{ "id", "trust": { "file", "from" } }`, commits the file `from` names at `file`
on the workspace's trust branch under the pinned instant, standing for a person's own commit
there: a configuration write through the binary is a person's act at a terminal, and no step runs
at one. Its output is `{ "file" }`.

An `mcp` step, `{ "id", "mcp": { "tool", "arguments", "choice"? } }`, starts the built MCP server
and calls `tool` with `arguments` as the model would. Where the tool asks the person through an
elicitation, as `private_declare` does, its client accepts the menu at `choice`: the one way a step
reaches a person's channel, since a CLI step's channel is a process, an agent's. Its output is the
tool's structured answer; with `"refused": true` the kernel must refuse it, and its output is the
refusal. The server serves and stands in `$WORKSPACE`. With `"unnamed": true` the server
starts with no `MUSAI_PRINCIPAL`, as a model's client launches it.

A workspace mints its own signing key at random the first time a call signs. A scenario that
commits `keys/workspace-signing-key` and its `.pub` has the pair placed where that mint finds it
after `init` or `workspace_init`, so its signatures and the ids citing them repeat on every run.

Every step's check runs unwatched, `MUSAI_OBSERVE=off`, so it answers alike on every machine; a
step with `"observe": true` lets it watch its run as it does wherever strace can, and only
`observed-reads` has one. A recorded program's path spells the directory of the `node` running the
suite `<node>`. A pack that traces a claim, `narrowing` and `templates-narrowed`, or watches one,
`observed-reads`, runs only where strace runs, on Linux, and its test skips elsewhere; it commits its sibling pack's tree and builds its sibling's
module, so the packs that need no trace, `freshness` and `templates`, run on every machine.

A step may carry its own `now`, a literal instant pinned through `MUSAI_NOW` in place of
`SCENARIO_INSTANT`, so a scenario can write an older record and a newer one — every step of every
scenario otherwise runs at the one instant the suite pins, so a listing's order can only ever be
proved on its tie-break. A step's `now` must not run time backwards relative to a step before it,
and it governs CLI and MCP steps only: a `commit` step keeps `SCENARIO_INSTANT` as both git dates,
and an `edit` step reads no clock. Runs of one recipe started at one instant, neither superseding
the other, are ordered by record id, never by which ran last, so a step that runs a recipe again for its receipt to be the
latest takes a later `now`, and every step after it that reads that receipt runs at the same
instant: the resolution age is 0, so a read at a later instant than a receipt's start finds it too
old to reuse and runs the recipe again.

A CLI step runs in the workspace's directory, or in its own `in`, made if absent, so a scenario
can stand in a folder apart from the workspace; it names the workspace by `--workspace` unless its
`args` name one.

`runScenario` checks three things: every step agrees between two runs from `init`; a `replay`
step answers as before once its fold is rebuilt; a `holds` step
reaches an `evidence` hop. Read a recorded diff before committing it: it may only be a
normalisation gap.

A companion test that must act on a scenario's workspace after its steps ran — which
`runScenario` cannot give, since it deletes its own — runs the scenario with `runScenarioInto`
instead, into a directory the test owns.

Unset, `MUSAI_SCENARIO_RECORD` compares the first run against `expected/`; `1` replaces
`expected/` with that run instead, file by file. A recording holds ids as placeholders and nothing else is
rewritten: each record id becomes `<id-N>`, numbered by its first appearance across the
scenario's recorded steps in step order, and a hex label of eight digits or more that begins
exactly one of those ids, such as a twelve-digit file name, becomes `<id-N:L>`, so one id is one
placeholder in every step and two ids stay two. The run's own output goes through the same
rewrite before the comparison, so a recording holding a real id fails it.

A list a record keeps sorted by id, such as an adoption's `supersedes`, would move in a recording
whenever its ids do, though nothing it means moved. A step names each such list in `idOrdered`, as
the path to the id it is sorted by, its last `[*]` the list (`$.claims[*].claim`). The run must
print the list ascending by its real ids, and the recording holds it in the order of its
placeholders, so each id it names must have appeared in an earlier recorded step.

Ids are left out of a recording because they are a machine's: a receipt's observation names each
binary its run resolved by the binary's own digest (`packages/run/src/spawn.ts`, `performRecipe`):
every spawned run runs `node`, and a build adds its bundler (`packages/devkit/src/build.ts`,
`buildModule`), so a receipt id, and every record citing one, is this machine's by construction. A
build names its bundler by package and version, never where it sits, so a built module's record id
does not depend on the clone. The user does not enter: a ruling carries its principal
(`packages/cli/src/program.ts`, `terminalChannel`), and every step pins it through
`MUSAI_PRINCIPAL`. A recipe names none of this — its tree by digest, its paths relative to that
tree — and what proves it travels is two tests that run on any machine, in
`packages/devkit/test/devkit-build.test.ts` and `packages/run/test/runner-spawn.test.ts`. How an id
is derived is pinned apart from the recordings, in `packages/store/test/record-id.test.ts`.

A step whose bytes change with every commit to this repository goes in `unrecorded`, measured
rather than guessed: record with the list empty, commit anything, run again, and list exactly
the steps that differ. Such a step still runs and joins the cross-run and replay checks, but
skips `expected/` both ways.

The binary runs under a declared `PATH` — the node running the suite, this repository's own
bin directory, then the system directories — rather than the invoking shell's, because a build
records the digest of whichever `node` a `PATH` lookup resolves. On Windows, which has no fixed
system directories to name, the invoking shell's own entries are appended after the first two.

`normalise` replaces what cannot be pinned: its own paths, commit shas, and any instant
`MUSAI_NOW` did not fix, whether git spells it with `Z` or with an offset. The user's name is left
alone: every step pins its principal, so the name reaches no output, and nothing in the text could
tell a user named the same as a record kind or a claim label from an actual principal. A CI
runner's user is named `runner`, the kind a run's performer carries.
