# musai

**Sentences that know when they stop being true.**

Your agent says the tests pass. musai makes it prove it, keeps the proof, and tells you the moment
it stops being true.

"Tests pass." "The bug is fixed." "This example runs." "She was in Brennock by nightfall."
Agents, colleagues and docs say these things all day, and nobody re-checks them once they leave.
musai turns each one into a claim backed by a receipt: the command that decided it, the exact
files it read, its exit code. Change one of those files and the claim goes stale on its own.
Ask `why` and it walks you from the sentence down to the run. Hand the proof to a stranger and it
runs with no musai at all.

Every transcript below is real output, and musai itself replays every one of them on each push
to `main`: [this page checks itself](#this-page-checks-itself).

```sh
npm install --global checkwhy    # Node 24 or later, and git; the command is musai
```

## A claim, in thirty seconds

```console
$ mkdir demo && cd demo
$ echo 'export const answer = () => 42;' > answer.mjs
$ echo 'import assert from "node:assert"; import { answer } from "./answer.mjs"; assert.equal(answer(), 42);' > answer.test.mjs
$ musai check "the answer is 42" -- node answer.test.mjs
...
✓ holds · 67cc4259e2c3 · exit 0
...
```

The claim stands on exactly the files the run read. Now someone touches one:

```console
$ echo 'export const answer = () => 41;' > answer.mjs
$ musai render
- [ ] ◌ the answer is 42 (stale) · `node answer.test.mjs` — `musai why 67cc4259e2c3`
$ musai status "the answer is 42"
✗ fails · 67cc4259e2c3 · exit 1 · run cbe6d6c2a12f · node answer.test.mjs
its receipt no longer matched what it reads, a file or an input such as an image tag, so its command ran again just now, and this is that run's verdict
...
$ musai why "the answer is 42"
✗ fails · the answer is 42 (67cc4259e2c3)
  run cbe6d6c2a12f · node answer.test.mjs · exit 1 · tree 20e5eb43ade6
...
```

Nobody re-ran anything by hand, and nobody had to remember that the sentence was ever said. Staleness
is a lookup over what each run read, not a clock or a cache. `status` exits 7 here, so a hook or a
CI step can gate on it.

## It hands the proof to a stranger

```console
$ musai script "the answer is 42" --out answer.sh
...
it fails as checked; it runs with no musai, on node, and exits 0 where the sentence holds, 1 where it does not, 2 where it could not decide
it carries 2 files: answer.mjs, answer.test.mjs
send answer.sh; the receiver runs: sh answer.sh
$ sh answer.sh 2>&1 | grep -e Assertion -e hold
AssertionError [ERR_ASSERTION]: 41 == 42
-- exit 1: does not hold
it does not hold
```

One POSIX `sh` file carrying the files the run read, as it read them. A maintainer runs `sh
answer.sh` and watches the bug happen, without installing anything and without trusting you. This
was musai's first job: a bug report the reader can rerun. Across releases, `check --targets 6.4.1
--targets 6.5.0 -- sh proof.sh {target}` gives one claim per version, and `--control` names one
known to answer otherwise, so a proof that cannot tell them apart reads undecided.

## It catches the test that tests nothing

An agent "fixes" trailing commas and writes a test for the fix. The test passes:

```console
$ cd .. && git init -q fix && cd fix
$ echo 'export const parse = (text) => JSON.parse(text);' > parse.mjs
$ git add parse.mjs && git commit -qm "parse JSON"
$ echo 'export const parse = (text) => { if (/,\s*[\]}]/.test(text)) throw new SyntaxError("trailing comma"); return JSON.parse(text); };' > parse.mjs
$ echo 'import assert from "node:assert"; import { parse } from "./parse.mjs"; assert.throws(() => parse("[1,]"));' > parse.test.mjs
$ musai check "parse rejects a trailing comma" --without parse.mjs -- node parse.test.mjs
◌ open · fd8233ce9b95 — undecided · exit 0
the same command with parse.mjs as at a97577f4282d answered yes (exit 0), where it should answer no, so nothing shows the command tells the change apart
...
```

`--without` ran the same test with the fix taken back out, and it still passed: `JSON.parse` already
rejects trailing commas. The fix fixes nothing and the test proves nothing, and musai refuses to
call it holding.

## It reads your pull request before your reviewer does

```console
$ musai check "tests pass" -- node parse.test.mjs
✓ holds · 780cef0d6be5 · exit 0
...
$ cat > ../PR.md <<'EOF'
Reject trailing commas in arrays.

Tests pass. Parse rejects a trailing comma. Parsing is no slower.
EOF
$ musai audit --file ../PR.md
· no claim · L1 · "Reject trailing commas in arrays."
✓ holds · L3 · "Tests pass." · 780cef0d6be5
◌ open · L3 · "Parse rejects a trailing comma." · fd8233ce9b95 — no-evidence
· no claim · L3 · "Parsing is no slower."
1 holds, 1 open, 2 no claim
```

Every sentence of the draft is either backed by a receipt, undecided, or nobody's word but the
author's, and the report says which, running nothing. Point it at an agent's summary before you
believe "merged, tests green".

## It holds a story to arithmetic

The same ledger keeps a fictional world: moments, laws, who was where and who knows what.

```console
$ cat > trip.canon <<'EOF'
law roads: travel in
  Askel -- Brennock 1d

moment leaves   on 1721-03-02T06:00
moment arrives  on 1721-03-02T18:00   after leaves

@leaves   oda.in = Askel
@arrives  oda.in = Brennock
EOF
$ musai timeline trip.canon
trip.canon: 2 moment(s), 1 law(s), 2 fact(s); 1 break(s)
trip.canon:8: law roads breaks at arrives: oda: the journey from Askel at leaves to Brennock at arrives takes at least 1d, and story time allows at least 12h and at most 12h, 12h short
    law roads: Askel to Brennock takes at least 1d (trip.canon:1)
    moment leaves falls on 1721-03-02T06:00 (trip.canon:4)
    moment arrives falls on 1721-03-02T18:00 (trip.canon:5)
    moment arrives is an instant (trip.canon:5)
    oda in "Askel" at leaves, stated at trip.canon:7
    oda in "Brennock" at arrives, stated at trip.canon:8
```

Not a model's hunch: a proof, every line of it pointing at the line of canon it rests on. The
world module adds knowledge states, causes and plot holes, what-if forks, and `musai scribe`,
which has a cheap model turn a manuscript into canon a passage at a time while the build refuses
every line that does not compile. A ten-minute offline tour of it, from a clone:
`node packages/world-module/tour/tour.mjs`.

## This page checks itself

`musai docs` checks that every code example of a docs tree runs as the page shows, with a runner you
name. This page's runner, `action/docs-sample/run-console.mjs`, replays each `console` block in a
fresh home directory, after the blocks above it, and holds every command's output to the lines
printed under it; a line of `...` stands for lines that differ by machine. From a clone, with
`musai` on your `PATH`:

```sh
musai docs --in README.md --lang console --reads action/docs-sample/run-console.mjs \
  --tool musai --tool node --tool git --tool ssh-keygen --tool sh --tool awk --tool cat \
  --tool env --tool grep --tool mkdir --tool mktemp --tool rm --tool sleep \
  -- node action/docs-sample/run-console.mjs
```

```text
✓ holds · README.md:24 · console "$ mkdir demo && cd demo" · 90e331be885f
✓ holds · README.md:36 · console "$ echo 'export const answer = () => 41;' > answer.mjs" · ba5997e48020
✓ holds · README.md:56 · console "$ musai script \"the answer is 42\" --out answer.sh" · f9be1869696f
✓ holds · README.md:78 · console "$ cd .. && git init -q fix && cd fix" · 949d767a5f34
✓ holds · README.md:96 · console "$ musai check \"tests pass\" -- node parse.test.mjs" · 711762b25622
✓ holds · README.md:121 · console "$ cat > trip.canon <<'EOF'" · efdbbe374497
6 examples on 1 pages: 6 holds; 6 ran, the rest kept
```

Each block runs as a step, kept with what it read: the block, the runner and every program it
declares, `musai` itself included. Run it again and only the blocks whose inputs moved run. CI runs
that command on every push to `main` and fails when a block stops printing what this page says it
prints. Writing this page turned up five bugs in musai, three of them caught by this check, and each
was fixed before the page landed.

## What it has measured

Every result below but the docs check is on invented worlds, keyed by a simulation rather than by
a model. The harness that made and scored them is not published yet.

| What | Against | Result |
| --- | --- | --- |
| A 12,800-scene story told as 272k words of prose, 65 keyed questions | Opus with the whole story in its prompt; Haiku with the text and a shell | **Haiku answering through musai: 62 and 61 of 65.** The shell agent 56 and 57, Opus 56. The canon was written once by `musai scribe` (Haiku writing, Sonnet and Opus rereading the totals) for $21.10; a round of questions then costs about $0.03, against $10.39 for Opus uncached |
| The same world as plain template text | the same | Haiku + musai 59/65, Opus 58/65, and the shell agent 63 and 64 of 65: on regular text, a model that writes its own parser wins |
| A 32-turn incident drill with hidden state, an invented outage | a model facilitator holding the whole scenario in its prompt | **8, 9 and 8 material faults against 36, 47 and 53** (leaked causes, other people's actions, clocks that slid), at about a quarter of the cost; part of the gap is the drill's deterministic simulator |
| 459 code examples of a production database's public guide | the guide as published | 13 real errors, about 1 flag in 2.4 real; a control on docs already tested in CI found 0 |

And where it loses: when the text fits a strong model's window, rereading wins. On 100 scenes with
90 planted continuity errors, a whole-book reread caught 90%; the last ten scenes plus musai's
record caught 43%.

## What it is not

- A better reader. It is a ledger: it keeps what was declared and proves what follows from it, and
  a model still does the reading.
- A new kind of language. Its declarative language, Stave (`language/SPEC.md`), is in the Datalog
  family, well made rather than new.
- Proven at anyone's hands but its author's. No outside person has used it yet. You could be the
  first.

## Install

`npm install --global checkwhy` installs the `musai` command. It needs Node 24 or later and git;
an older Node is named and refused with exit code 6. From a clone of this repository instead:

```sh
pnpm install && pnpm build
alias musai="node $PWD/packages/distribution/dist/bin/cli.js"
```

Claims and receipts live in one workspace, `~/.musai`, a git repository of its own that the first
`check` makes; each repository's claims stay apart by its first commit, and nothing lands in your
folder. `musai init .` gives a repository a workspace of its own, which you commit beside the code
for CI. Records are RFC 8785 canonical JSON named by `sha256`, so `sha256sum` reproduces any id
and `ssh-keygen -Y verify` checks any signature with no musai installed.

### From a model

```sh
claude mcp add musai -- musai mcp
```

`musai mcp` serves every public verb as an MCP tool over stdio. A model in a fresh session sees
`check_run`, `claim_status`, `claim_why`, `render_markdown` and `claim_script`, and their
descriptions say when to reach for them.

### In CI

A repository that commits `.musai/` gets one Check Run per push, in a job holding `checks: write`:

```yaml
- uses: checkwhy/musai/action@v0.1.4
```

It re-checks each claim on the pushed commit, lists each with its `why`, and fails when one does
not hold.

## How a check runs

A check runs in a declared environment, never the shell's: its `PATH` holds the programs the claim
declares and nothing else, and its receipt records each by digest. On Linux, where strace may
attach, a check that names no reads finds them itself, runs once more in a copy holding only
those files, and stands on exactly them. Where nothing can watch a run (macOS, Windows, a
container that forbids ptrace), it stands on the whole folder; name reads with `--reads` and
programs with `--tool`. A run that exits 127 reads open, since the sentence was never tested.

Files that must never leave a folder, a manuscript or drafts, are marked once with `musai private
manuscript drafts`; from then on no check reads one and no script carries one. Nothing leaves the
machine but what a person sends.

## Further

- `DESIGN.md`: the ledger, the receipts and the rules, and why.
- `musai map`: the kernel, its contribution points and the modules filling them.
- `musai lab`: every other verb.
- `plugin/README.md`: the Claude Code plugin.

## Licence

Apache-2.0: see `LICENSE`. The npm package carries `THIRD_PARTY_NOTICES`, the licences of the
code it bundles.
