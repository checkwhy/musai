# musai

A claim that knows when it stops holding. `check` turns a sentence and a command into a claim and
a receipt. The claim goes stale the moment the tree it read moves, `why` walks from the sentence
down to the receipt, and `script` writes it as one shell file a stranger runs with no musai.

In any project folder, a git repository or not:

```console
$ npm install --global checkwhy    # installs musai; or run npx checkwhy in its place
$ musai check "tests pass" -- node --test
made the workspace /home/you/.musai, as `init` would with no key; every folder's claims go there, a git repository or not, each apart
✓ holds · ff02084dbb2f
$ echo "broken" >> src/answer.js
$ musai render
- [ ] ◌ tests pass (stale) — `musai why ff02084dbb2f`
$ musai status "tests pass"      # runs it again; exits 7, since it no longer holds
$ musai why "tests pass"         # re-runs a stale claim, then names the run that decided it
$ musai why "tests pass" --full  # the whole derivation, from the sentence down
```

Your claims and receipts live in one workspace, `~/.musai`, a git repository of its own that the
first `check` makes; each repository's claims stay apart by its first commit, and a plain folder's
by its place, so nothing lands in the folder. A verb finds its workspace by `--workspace`, else `MUSAI_WORKSPACE`, else the nearest
`.musai/` at or above the directory it runs in, else your home directory. `musai init .` gives a
repository a workspace of its own, which you commit beside the code for CI, leaving its `local/`
directory ignored, as `init` does.

A claim is named by its sentence or by the short id `check` printed, and one sentence is one
claim: checking it again by another command is refused unless `--replace` says so. `why --plan`
answers from the claim's last evaluation, running nothing; where the tree moved off it, even back
to an earlier receipt, it reads stale until `status` or `check` reads it again. `status` exits 0 when the
claim holds and 7 when it fails, is stale or is open, and `check` exits by the run it just made, so
a CI step or a hook can gate on either; `musai doctor` prints every exit code.

## Words

- **claim**: a sentence and what judges it, a command or a rule. It **holds**, **fails**, is
  **stale** (the tree it read has moved since) or **open** (nothing has decided it yet).
- **receipt**: the record of one run: the command, the programs it ran by digest, the tree it read,
  its exit code and its last lines.

## Install

The npm package is `checkwhy` and the command it installs is `musai`.
`npm install --global checkwhy` needs Node 24 or later and git; an older Node is named and refused
with exit code 6. The package carries everything it runs but one: it installs esbuild, pinned
exactly, which `musai lab module build` bundles a rule with.

To run it from a clone of this repository instead, build it with pnpm:

```console
$ pnpm install && pnpm build
$ alias musai="node $PWD/packages/distribution/dist/bin/cli.js"
```

## Use it from a model

`musai mcp` serves every public verb as an MCP tool over stdio, taking the server's flags
(`--workspace`, `--scope`, `--lab`). To register it with Claude Code:

```console
$ claude mcp add musai -- musai mcp
```

Its first `check_run` makes the workspace, as the first `check` does, and the server then lists
`claim_status`, `claim_why`, `render_markdown` and `claim_script` beside it.

## What a check runs with

A check runs in a declared environment, never the shell's: its `PATH` holds the programs its claim
declares and nothing beside them, so its receipt records every program by digest. On Linux, where
strace may attach, a check that names no reads finds them itself: it runs the command once
watched, in a copy of the folder with your own `PATH`, and declares on the claim every file it read
and every program it ran, `python3` and the `git` a script of it calls alike; it then runs it again
in a copy holding only those files, with only those programs, as a receiver will, and the claim
stands on exactly them. It says which files and programs, and where each program was found. A run
that went looking for a program your `PATH` lacks is refused, naming every one at once. Where
nothing can watch a run (macOS, Windows, a container that forbids ptrace, `MUSAI_OBSERVE=off`),
`check` says so in one line and stands on every file; name what the command reads with `--reads`
and each program it reaches for with `--tool` there. What a package manager's launcher reaches for
depends on how it was installed: `pnpm test` here needs `--tool sh --tool node`. A run that exits
127, a program not found, reads open, since the sentence was never tested, and says so. A program a
check declares is that claim's alone: nothing joins the workspace's toolset, `tools` in
`config.json`, which a person writes with `musai lab config set tools`.

Files that must never leave a folder, a manuscript or drafts, are marked once: `musai private
manuscript drafts`. From then on a check that reads one is refused, and so is a script carrying
one; a model may add a private path, and only the person takes one off, confirming it on the
prompt their MCP client shows when `private_declare` is called with `remove`.

A command that writes into the tree it checks, such as a lockfile or a cache git does not ignore,
leaves the claim stale as soon as it ran; `check` names the paths it moved.

## Handing it to someone else

A maintainer, or anyone without musai, gets a plain script:
`musai script "the bug is present" --out bug.sh` writes the check as one POSIX `sh` file holding
the files it read as it read them, each image pinned to the digest it read, its timeout, its
control and every target of a check made over targets. They run `sh bug.sh`, or `sh bug.sh 6.5.1`
for one target, and it exits 0 where the sentence holds, 1 where it does not and 2 where it
could not decide: a program, a secret or an image they lack, or a tag that names another image
on their machine than the one checked, unless `--as-tagged`. Nothing is signed or released, and
the files a check never read stay home. Nothing leaves the machine but what a person sends.

## In CI

A repository that commits `.musai/` gets one Check Run per push from the action in this
repository, in a job holding `checks: write`:

```yaml
- uses: checkwhy/musai/action@v0.1.4
```

It re-checks each claim on the pushed commit, lists each with its `why`, and fails when one does
not hold.

## A story world, in ten minutes

The world module keeps a story's canon as a text file and checks it by arithmetic: timelines and
travel, who knows what and when, plot holes through causes, characters who can only say what they
have learned, and what-if forks. From a built clone, a tour walks through all of it on a small
invented world, offline, in about ten minutes:

```console
$ node packages/world-module/tour/tour.mjs
```

## Further

- `DESIGN.md`: what the records, the receipts and the rules are.
- `musai lab`: every other verb, from booking cases to rulings.
- `plugin/README.md`: the Claude Code plugin.

## Licence

Apache-2.0: see `LICENSE`. The npm package carries `THIRD_PARTY_NOTICES`, the licences of the
code it bundles.
