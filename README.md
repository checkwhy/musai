# musai

**Sentences that know when they stop being true.**

git tracks what you changed. musai tracks whether what you said is still true.

Your agent reports "fixed, tests pass". musai turns each sentence like that into a claim, backed by
the run that shows it, and tells you the day that run stops answering for it.

```text
$ musai status
✗ fails · 7331f9a865bd · a ten-kilometre crossing costs 20 marks · ran again
◌ open · f11a5bfc517c · the fix makes parse reject a trailing comma — undecided
✓ holds · 2727b90c0111 · tests pass
3 claims here: 1 holds, 1 fails, 1 open; `musai why 7331f9a865bd` says why one does not hold
```

One repository on a Friday: a parser an agent fixed on Monday, a user guide, and three sentences
said about them this week. Nobody reran anything by hand. `status` reran the one claim whose files
had moved since it was checked, and only that one. One sentence was never shown, one went false
when a fare changed, and musai names the run that says so. It exits 7, so a hook or a CI step stops
there.

The week that made this screen is below. Every command in it is real, and this page replays all of
them on each push: [this page checks itself](#this-page-checks-itself).

## Install

```sh
git clone https://github.com/checkwhy/musai && cd musai
pnpm install && pnpm build                  # Node 24 or later, git, and pnpm (corepack enable)
npm install --global ./packages/musai/pack  # puts musai on your PATH
```

The npm package `checkwhy` is a release behind this page and lacks some of what it shows, so until
the next release musai installs from this repository; the command is `musai` either way.

Four verbs do the everyday work: `check` makes a claim, `status` says what still holds, `why` says
what a claim rests on and what moved under it, and `scribe` reads a text into facts a build can
check. `musai --help` lists the rest.

## With an agent

```sh
musai init --hooks                   # Claude Code's hooks, for this repository
musai init --hooks --user            # or for every project you open
```

Or, as a Claude Code plugin: `claude plugin marketplace add checkwhy/musai`, then
`claude plugin install musai@checkwhy`. Either way the hooks run the musai on your PATH.

Offered tools, models don't reach for a ledger, so musai reads what the agent says instead. At the
end of each turn, every sentence of its report that musai can back becomes a claim checked by its
own command: "tests pass" by the command the turn ran, "merged into dev" by git, "pushed" by the
remote branch, "opened PR #12" by the pull request's head, "CI is green" by the checks on that
commit. One that does not hold is shown to you as the turn ends, saying what musai ran and what it
said, and handed to the agent with your next message so it corrects itself. You read
`musai status`, not the agent's word.

Once you trust it, `musai lab config set gates '{"stop":"block"}'` makes a sentence that does not hold
hold the turn back instead. Which sentences count and what backs each is a project's `sentences`
setting; how hard each gate holds (`block`, `warn`, `off`) is its `gates` setting, and a session
that sets the gates itself finds them blocking.
`claude mcp add musai -- musai mcp` adds every public verb as an MCP tool too.

## Start in a repository you already have

`musai` alone, in any repository, is `musai status`. With no claim made yet it still has something
to say: every example in the README and `docs/` that states its result, a JavaScript `//=>` or a
Python `>>>` session, is run against the code beside it.

````console
$ mkdir tiny && cd tiny && git init -q
$ echo '{ "name": "tiny", "type": "module", "exports": "./index.js" }' > package.json
$ echo 'export const double = (n) => n * 3;' > index.js
$ cat > README.md <<'PAGE'
```js
import {double} from 'tiny';

double(2);
//=> 4
```
PAGE
$ musai
made the workspace ~/.musai, as `init` would with no key; every folder's claims go there, a git repository or not, each apart
✗ fails · 8edefcb3ffc9 · the js example "import {double} from 'tiny';" in README.md gives what the page says
    README.md:4 · double(2) gives 6, where the page says 4
1 example in README.md states its result: 0 give what the page says, 1 does not
1 claim here: 0 holds, 1 fails, 0 open; `musai why 8edefcb3ffc9` says why one does not hold
````

An example run unasked gets a seat belt, not a sandbox: writing files, starting processes, the
network and the files around it are refused, and an example that reaches for one, or whose result
depends on the clock or the machine, reads "could not run here" and never fails. Shell blocks are
never run unasked.

## Monday: the agent says it is fixed

An agent fixes trailing commas in the timetable parser, writes a test, and checks it:

```console
$ cd && git init -q ferry && cd ferry
$ echo 'export const parse = (text) => JSON.parse(text);' > parse.mjs
$ echo 'export const fare = (km) => km * 2;' > fare.mjs
$ git add . && git commit -qm "parse timetables, price crossings"
$ echo 'export const parse = (text) => { if (/,\s*[\]}]/.test(text)) throw new SyntaxError("trailing comma"); return JSON.parse(text); };' > parse.mjs
$ echo 'import assert from "node:assert"; import { parse } from "./parse.mjs"; assert.throws(() => parse("[1,]"));' > parse.test.mjs
$ musai check "tests pass" -- node parse.test.mjs
...
✓ holds · 2727b90c0111 · exit 0
stands on 2 files, which a run watched by strace read: parse.mjs, parse.test.mjs; only an edit to one leaves it stale, it ran again in a copy holding only them, as its script will, and the script carries nothing else
...
```

That second line is the one to read. musai watched the run and kept the files it opened, so the
claim goes stale when one of those two files changes and at no other time. This works where strace
can attach, as on Linux; on macOS or Windows a claim stands on the whole folder unless you name its
files with `--reads`.

Then the agent writes its report, and you hold every sentence of it to a claim:

```console
$ cat > report.md <<'EOF'
Fixed trailing commas in the timetable parser.
The fix makes parse reject a trailing comma.
Tests pass.
EOF
$ musai status --file report.md --every
· no claim · L1 · "Fixed trailing commas in the timetable parser."
· no claim · L2 · "The fix makes parse reject a trailing comma."
✓ holds · L3 · "Tests pass." · 2727b90c0111
1 holds, 2 no claim
2 sentences have no claim, so under --every the draft is open: back each with musai check "<sentence>" -- <command>, or musai check "<sentence>" --from <file>#L<first>-L<last> where no command shows it
```

It exits 7. musai never judges whether a command tests a sentence; that pairing is whoever makes
the claim. What it does is make the pairing cost something to fake. Back the second sentence with
the same test, and say what the fix is with `--without`:

```console
$ musai check "the fix makes parse reject a trailing comma" --without parse.mjs -- node parse.test.mjs
◌ open · f11a5bfc517c — undecided · exit 0
the same command with parse.mjs as at 5a8a3ac1333a answered yes (exit 0), where it should answer no, so nothing shows the command tells the change apart
...
```

`--without` ran the test again with the fix taken back out, and it passed again: `JSON.parse`
already refuses trailing commas. The test passes, it just doesn't test the fix, and musai won't call
the claim holding, whoever made it.

## Tuesday: the guide makes a promise

```console
$ mkdir docs && echo 'A ten-kilometre crossing costs 20 marks.' > docs/guide.md
$ echo 'import assert from "node:assert"; import { fare } from "../fare.mjs"; assert.equal(fare(10), 20);' > docs/guide.test.mjs
$ musai check "a ten-kilometre crossing costs 20 marks" -- node docs/guide.test.mjs
✓ holds · 7331f9a865bd · exit 0
...
```

## Thursday: a fare goes up

```console
$ echo 'export const fare = (km) => km * 2 + 5;' > fare.mjs
```

Nobody opens the guide. Nobody runs anything.

## Friday: what is still true

```console
$ musai status
✗ fails · 7331f9a865bd · a ten-kilometre crossing costs 20 marks · ran again
◌ open · f11a5bfc517c · the fix makes parse reject a trailing comma — undecided
✓ holds · 2727b90c0111 · tests pass
3 claims here: 1 holds, 1 fails, 1 open; `musai why 7331f9a865bd` says why one does not hold
```

Only the guide's claim read `fare.mjs`, so only it ran again. Staleness is a lookup over what each
run read, not a clock or a cache. `why` says what moved and how to see it for yourself:

```console
$ musai why "a ten-kilometre crossing costs 20 marks"
✗ fails · a ten-kilometre crossing costs 20 marks (7331f9a865bd)
  run 4f0b6a8e1d2c · node docs/guide.test.mjs · exit 1 · tree 9c1d2e3f4a5b
...
  last answered otherwise by run 2a3b4c5d6e7f (exit 0); since then fare.mjs changed
  rerun: node docs/guide.test.mjs
```

The guide's owner gets a proof they can run without installing musai: one plain `sh` file carrying
the files the run read, as it read them, which they can read before they run it.

```console
$ musai why "a ten-kilometre crossing costs 20 marks" --script fare.sh
...
send fare.sh; the receiver runs: sh fare.sh
$ sh fare.sh 2>&1 | grep -e Assertion -e hold
AssertionError [ERR_ASSERTION]: 25 == 20
-- exit 1: does not hold
it does not hold
```

And the trailing-comma fix goes, with its claim. `drop` retires a claim made in error; its runs stay
in the ledger, and checking the sentence again makes it afresh.

```console
$ git checkout -q parse.mjs
$ musai drop "the fix makes parse reject a trailing comma"
dropped · f11a5bfc517c · the fix makes parse reject a trailing comma
no verb answers for it from here on; `musai check "the fix makes parse reject a trailing comma" -- <command>` makes it again
$ musai status
✗ fails · 7331f9a865bd · a ten-kilometre crossing costs 20 marks
✓ holds · 2727b90c0111 · tests pass · ran again
2 claims here: 1 holds, 1 fails, 0 open; `musai why 7331f9a865bd` says why one does not hold
```

"tests pass" read `parse.mjs`, so it ran again, and it still holds without the fix.

## Any domain is a command away

A claim is a sentence and a command, and the command decides: a test runner, a guide's example, a
query against staging, a proof checker, musai itself. A new domain is a new command, not a new
tool, and it gets staleness, `why`, audits and portable proofs the moment it exists.
`--targets 6.4.1 --targets 6.5.0 -- sh proof.sh {target}` makes one claim per release, and
`--control` names one known to answer otherwise, so a proof that cannot tell them apart reads
undecided.

Text with no command behind it goes through `scribe`. Hand it a manuscript, a log or a design note
and a cheap model reads it a passage at a time into facts: who is where, when, and what the world
allows. A build refuses every line that does not compile and the model tries again, so you never
write the facts yourself. You read what breaks. Here an author sends a character home for lunch
across a ferry that takes a day:

<details><summary>The facts behind it, as scribe writes them</summary>

```console
$ mkdir book && cat > book/crossing.canon <<'EOF'
law ferry: travel in
  Askel -- Brennock 1d

moment departs  on 1721-03-02T06:00
moment lands    on 1721-03-03T09:00   after departs
moment home     on 1721-03-03T12:00   after lands

@departs  oda.in = Askel
@lands    oda.in = Brennock
@home     oda.in = Askel
EOF
```

</details>

```console
$ musai timeline book/crossing.canon
book/crossing.canon: 3 moment(s), 1 law(s), 3 fact(s); 1 break(s)
book/crossing.canon:10: law ferry breaks at home: oda: the journey from Brennock at lands to Askel at home takes at least 1d, and story time allows at least 3h and at most 3h, 21h short
    law ferry: Brennock to Askel takes at least 1d (book/crossing.canon:1)
    moment lands falls on 1721-03-03T09:00 (book/crossing.canon:5)
    moment home falls on 1721-03-03T12:00 (book/crossing.canon:6)
    moment home is an instant (book/crossing.canon:6)
    oda in "Brennock" at lands, stated at book/crossing.canon:9
    oda in "Askel" at home, stated at book/crossing.canon:10
```

The break is a proof, not a model's hunch: every line points at the fact it rests on.
`musai check "chapter 3 keeps to the ferry timetable" --fails-with 7 --tool node -- musai timeline book/crossing.canon`
makes it a claim like any other, stale when the canon moves. Knowledge states (who knows what,
when), causes, plot holes and what-if forks are built the same way. A ten-minute offline tour, from
a clone: `node packages/world-module/tour/tour.mjs`.

## In CI and on pull requests

`musai status` exits 7 unless every claim here holds, so a pre-push hook or a release step is one
line. `musai init .` gives a repository its own workspace, `.musai/`, committed beside the code so
CI and teammates see the same claims. The action then gets one Check Run per push, in a job holding
`checks: write`:

```yaml
- uses: checkwhy/musai/action@main
```

Given `against: ${{ github.event.pull_request.base.sha }}`, it checks the base and the merge in
turn and keeps one comment on the pull request saying what the change made false, never blaming it
for what the base already broke ([action/truth-diff.md](action/truth-diff.md)).

Given `claims: true`, it reads what the pull request says, its body and commit messages, and
answers each claim with what GitHub already published: "tests pass" on a head whose test job failed
reads contradicted, "adds tests" with no test file in the diff too, and a diff that rewrites the CI
configuration or deletes tests without a word about it is named ([action/pr-claims.md](action/pr-claims.md)).

## How a check runs

A check runs in a declared environment, never the shell's: its `PATH` holds the programs the claim
declares and nothing else, and its receipt records each by digest. On first check, musai finds the
programs the command runs and declares them; name more with `--tool`. A run that exits 127 reads
open, since the sentence was never tested.

Claims and receipts live in one workspace, `~/.musai` unless a repository has its own, a git
repository the first call makes; each repository's claims stay apart by its first commit, and
nothing lands in your folder. Records are RFC 8785 canonical JSON named by `sha256`, so `sha256sum`
reproduces any id and `ssh-keygen -Y verify` checks any signature with no musai installed.

Files that must never leave a folder, a manuscript or drafts, are marked once with
`musai private manuscript drafts`; from then on no check reads one and no script carries one.
Nothing leaves the machine but what a person sends.

## What it has measured

These are claims, not receipts yet: the harness that made and scored them is not published.
Everything but the docs check is on invented worlds, keyed by a simulation rather than by a model.

| What | Against | Result |
| --- | --- | --- |
| 459 code examples of a production database's public guide | the guide as published | 13 real errors, about 1 flag in 2.4 real; a control on docs already tested in CI found 0 |
| A 32-turn incident drill with hidden state | a model facilitator holding the whole scenario in its prompt | **8, 9 and 8 material faults against 36, 47 and 53**, at about a quarter of the cost; part of the gap is the drill's deterministic simulator |
| A 12,800-scene story as 272k words of prose, 65 keyed questions | Opus with the whole story in its prompt; Haiku with the text and a shell | **Haiku through musai: 62 and 61 of 65**, the shell agent 56 and 57, Opus 56; on the same world as regular template text the shell agent wins, 63 and 64 |

And where it loses: when the text fits a strong model's window, rereading wins. On 100 scenes with
90 planted continuity errors, a whole-book reread caught 90%; the last ten scenes plus musai's
record caught 43%.

## What it is not

- A better reader. It is a ledger: it keeps what was declared and proves what follows from it, and
  a model still does the reading.
- A judge of whether a command tests a sentence. That pairing is yours; `--without`, `--control`
  and a rerunnable receipt make it expensive to fake.
- Proven at anyone's hands but its author's. No outside person has used it yet. You could be the
  first.

## This page checks itself

`musai docs` checks that every code example of a docs tree runs as the page shows, with a runner you
name. This page's runner, `action/docs-sample/run-console.mjs`, replays each `console` block in a
fresh home directory, after the blocks above it, and holds every command's output to the lines
printed under it; a line of `...` stands for lines that differ by machine, and ids are compared by
shape. CI runs it on every push and fails when a block stops printing what this page says it
prints. From a clone, with `musai` on your `PATH`:

```sh
musai docs --in README.md --lang console --reads action/docs-sample/run-console.mjs \
  --tool musai --tool node --tool git --tool ssh-keygen --tool sh --tool awk --tool cat \
  --tool env --tool grep --tool mkdir --tool mktemp --tool rm --tool sleep \
  -- node action/docs-sample/run-console.mjs
```

Each block runs as a step, kept with what it read, `musai` itself included, so a second run reruns
only the blocks whose inputs moved.

## Further

- `DESIGN.md`: the ledger, the receipts and the rules, and why.
- `language/SPEC.md`: Stave, the declarative language the facts are written in, in the Datalog
  family.
- `musai map`: the kernel, its contribution points and the modules filling them.
- `musai lab`: every other verb.

## Licence

Apache-2.0: see `LICENSE`. The npm package carries `THIRD_PARTY_NOTICES`, the licences of the
code it bundles.
