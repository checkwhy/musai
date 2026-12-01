# Musai

A ledger of declared state whose every claim is backed by a receipt a stranger can re-run, and
which knows when that backing stops holding. A claim is a sentence: "the fault reproduces on
6.4.1", "the parser rejects a trailing comma", "Mara learns the key was copied before the fire".
It holds because a run decided it, or because the words it was read from still say it. When a
file it read changes, an image tag moves or a source is reworded, the claim reads stale until it
is checked again. `musai why` walks from any sentence that leaves the machine down to the run or
the passage behind it.

Four properties hold everywhere.

1. **Every claim names what backs it.** A receipt (a run, with its exact recipe and what it read),
   a citation (a passage, pinned by its words), or a person's or a model's word, attested by key.
   Nothing else counts, and the three never pass for each other.
2. **Anything that stopped being true is found before it is repeated.** Staleness is computed from
   what each run read, not from a clock or from memory.
3. **A stranger re-derives the verdict.** `musai why <claim> --script` writes a check as one POSIX `sh` file
   holding what its run read, which a stranger runs with no musai; an id is `sha256sum` of a
   record's bytes and a signature checks with `ssh-keygen -Y verify`.
4. **A model writes, the build checks, the record says who wrote it.** The ledger is built to be
   filled by a model from text, with the kernel refusing what does not compile and naming every
   line it could not read, so a cheap model writing against the build matches a strong one
   rereading the source.

The kernel knows how to keep records, run things and compute status, and nothing about any
domain. Everything that names a forge, a novel, a database or a workflow is a module, a pack or a
project's own files.

This document is principles. Two other places are the authority on detail:

- `musai map` prints the architecture from the code: the kernel's parts, every contribution
  point and the modules filling it, the drivers and the verbs. `--json` adds each contribution's
  documentation.
- `language/SPEC.md` is Stave, the declarative language, with `language/conformance/` the cases a
  second implementation is held to.

Where this document and the code disagree, the code and its use are the evidence and this
document moves. The full design text before it was cut to principles is
`git show e64605742:DESIGN.md`: a record of reasoning, not an authority.

## Words

**record** — an immutable JSON document named by the hash of its canonical bytes. Any change is a
new record that names the one it supersedes.

**claim** — a sentence with conditions, a slot and the evidence it rests on. Two records with one
slot are one claim.

**slot** — a claim's identity: computed by the kernel from the identity dimensions its type
declares and the repository or folder it stands in.

**conditions** — what a claim holds under, per dimension: a point, or a scope (a span of versions,
a stretch of story time, a set of platforms).

**check** — a claim settled by running something. Its conditions name the rule and the recipe, so
a receiver re-runs the recipe rather than taking the verdict on trust.

**citation** (a **read**) — a claim held by a passage: lines of a file, words of a page (a W3C text
fragment), a value at a JSON pointer. It holds while the source still reads those words and goes
stale when they change. Whether the passage backs the sentence is the asserter's word.

**receipt** — what a run captured: its **recipe** (command, declared environment, substrates by
digest, tools by name, no machine's paths) and its **observation** (what this machine resolved,
what it read, its output, its exit, its cost).

**reading** — one value read from outside a recipe (an image digest, a ref, the clock), a record of
its own, so freshness is equality of two readings of one subject.

**status** — every claim **holds**, **fails** or is **open**, with a reason. **Stale** is open for
one reason: something the claim's evaluation read now holds something else.

**statement** — a line of Stave: a fact under conditions, a law, a query, a hole. Packs and worlds
are written in statements; `language/SPEC.md` is their grammar and meaning.

**finding** — what a build or a check answers about a statement it could not accept or a law it
found broken: the file and line, a reason from a closed vocabulary, the lines it rests on, and the
nearest thing the build does know.

**scribe** — whoever wrote a statement from a source: a person, or a model. A statement a model
scribed and no person has reviewed reads **scribed, unreviewed**; a traced one also names the
harness session and the model.

**reader** — a fresh context that answers from what the ledger holds and nothing of the writer's
session. A harness runs it; musai hands it records through `status`, `why` and the MCP tools, and
keeps its answer as testimony.

**attestation** — the one signed record: who made, asserted or disputed another record, by key, through
which channel, and for which harness session.

**module** — code behind one envelope that contributes to points: rules, parsers, claim types,
folds, readers, operations. **pack** — a vocabulary written in Stave with the pure functions it
needs.

**why** — `musai why <claim>`: the derivation down to receipts and passages.

## Decisions

| Decision | Why |
| --- | --- |
| The product is the ledger and its receipts; argument between parties is a harness's workflow | Every measured win (the docs check, incident drills, the cheap-model frontier, proofs across versions) used declared state and receipts, and none used cases, gates, a crew or blind argument |
| Checks are settled by execution; a passage by its words; only what neither can settle is someone's word | A run cannot be talked out of its exit code, and a model spends tokens only where nothing can decide for it |
| The model's write, build, retry loop is a protocol of the kernel, and every statement says it is a machine reading until a person reviews it | It is how a ledger gets filled at scale; which session and model wrote a line is recorded only where the author turns tracing on, since a ledger that travels should not carry its author's tooling by default |
| Status is computed from the records, never stored; stale is a lookup over what each evaluation read | A verdict is a function a stranger recomputes, and a change's reach is an index read, not a scan |
| Anything that turns an input and a question into testimony is a step on one kernel part, kept by the digest of what it read | A scribe's readings and a docs check reinvented one cache each; one build gives every reader the same staleness rule, early cutoff and a cache that travels under a signed vouch |
| Git is the truth; SQLite is a fold rebuilt from it | Every user has git; sharing is push, audit is log, and the index is disposable |
| Every record is RFC 8785 canonical JSON named `sha256:<hex>`; a write's attestations share one SSH-signed seal, the sorted list of their ids, as each one's sidecar | `sha256sum` reproduces an id, the seal's second line lists it, and `ssh-keygen -Y verify` checks the seal over that line with no musai installed; one signature per write, not per record |
| A run sees only the environment it declared; a secret is recorded as a keyed hash under a key that never enters git | Receipts are committed and shared, so nothing ambient may enter them and a fetched receipt reveals nothing |
| A kernel with no content; one declarative language, Stave, for every pack | A pack is data the kernel types before it runs, needs no sandbox, and a model can write one the kernel checks before trusting it |
| Nothing inside a module performs I/O | A rule returns a verdict or the runs it needs; the kernel performs them, so every side effect has a receipt and replay is exact |
| One in-process host runs every module; no sandbox | Every module is the distribution's or one a project built from its own source, and a pack is Stave text, so nothing is left to isolate; the envelope stays, so a host is an adapter the day a module from outside exists |
| TypeScript for the kernel and the surfaces | The MCP and Agent SDKs are first-class in TypeScript; the record format, pinned by `conformance/`, is the contract a second implementation meets |

## The loop: write, build, retry

The ledger is filled by whoever reads the sources, and at any scale that is a model. The loop is
the kernel's, not a harness's:

1. **Write.** A scribe reads a source (a chapter, an incident log, a docs page, a draft) and writes
   statements, each naming the passage it was read from (`readFrom`), so it holds on those words
   and goes stale when they change.
2. **Build.** The kernel compiles the statements against everything already declared, without
   landing anything. It answers with findings: each unread line with its reason and the nearest
   word the build knows ("did you mean"), each law a statement breaks with the lines it rests on,
   each moment cut loose from story order, each hole a query opens.
3. **Retry.** The scribe gets the findings, not a summary, and writes again. A file lands only when
   it compiles whole; a bounded number of tries ends in a refusal naming what never compiled, and
   nothing after it builds on the gap.
4. **Land.** `declare` mints the statements as claims. Each carries its passage, and its
   attestation names the principal by key and says it is a machine reading. Traced (`--trace`, or
   `trace` set once on the trust branch), it also names the harness session and the model.

A statement a model scribed reads **scribed, unreviewed** until a person reviews it. Unreviewed is a
label beside the status, not a fourth value: the statement holds or fails as its evidence decides,
and every reader, `why` and `audit` among them, says it was a model's reading. A person reviews by
asserting it from a terminal (`scribe --accept`), which is one more attestation over the same
record; a person's declare restating a held line reviews nothing. Two scribes writing one passage
alike mint one record twice attested: a declare restates each line the world already holds as an
assertion of that record, one per writer (key, session, model), so agreement between independent
scribes is countable from the store; where they disagree, the build has a finding to show. The
kernel answers a world's rows with how many writers and how many named models stand behind each
record and whether a person does, and a total shows what it rests on: `sum of 260 statement(s):
251 written twice alike (251 by two models), 0 accepted by a person`. Two writings by one model
share its misreadings, so only a traced writing, which names its model, counts as a second model.
`scribe --second <model>` is that second writing, an option and never the default: a cheap model
writes the whole text well, and where the text has totals a stronger, different model rereads each
landed passage blind for the lines feeding a running sum, and `--third` a third model where those
two differ. A reading is testimony, never a fact: each further reading is kept in its own file
beside the first (`tale-007.<model>.canon`) and landed as a partial reading (`restate`, `of` the
other readings' files): what it alone writes lands as its own, a line another reading wrote alike it
asserts (alike once its note is set aside, since a note is each reader's own label, and one for one), and one another wrote and it did not it disputes, an attestation that this writer read the
source and did not write it so. Nothing any reader wrote is taken out, and facts stand per file, so
two readings may state one amount slot two ways. Which statements count is a rule over that record,
set per predicate, by its last declaration that names one: `; readings any` (the default) counts what any reading wrote, `majority` what
more readings wrote than read the passage and wrote otherwise, `all` what no reading disputes, and a
person's acceptance settles any. The world's view applies it, so every reader counts the same
statements, and `build` lists each disputed statement with its counts and whether it counts. Two
of three settling a payment line is `; readings majority`, one policy among others. Neither model
wins by rank, since on the 12,800-scene exam each was right where the other was wrong. No payment
was wrong where Haiku and Sonnet agreed, in 4,688.

What decides fidelity is measured, not assumed: on the frontier exams (533 keyed questions over
worlds of 200 to 3,200 scenes) a cheap model writing against the build and answering through the
readers came within 0.6 to 3.4 percent of a strong model rereading the whole text, at a ninth of
the cost. The write is where the cost sits, which is why a trial traces who wrote.

`musai scribe <source> --watch <questions>` is the loop as one verb, and every surface's. Nothing
is read but for a question: the world is the materialized view of the questions asked so far, and
reading every passage for everything it states is asked for by name (`--whole`). A question in
words (`--question`, or typed when a call at a terminal names none) becomes a watch file the
command's model writes and scribe checks, kept beside the canon; elsewhere a call naming no
question is refused. Each call takes the first passage not landed, and answers the brief to write its file, the findings to fix it, or the landing.
Only how a line is written blocks a landing, an unread line or a moment cut loose from story order;
a broken law or a contradiction is the text's, lands, and is listed as noticed, since a scribe
retried against it would learn to hide what the source really says. A date orders story time only
where the stated order leaves two moments open, so one misread date cannot tangle the rest; a date
the stated order contradicts is noticed (`misdated`), naming both dates' lines, either of which a
reread can check. A caller that is a model is the
scribe and calls again; with a command (`-- claude -p --model <id>`) the verb drives it unattended,
the brief on its stdin, until every passage lands or one spends its tries. Each landed statement
cites the canon line and the passage's lines; traced, its attestation names the session and the
model. A text's own conventions (how its scenes name moments, which predicates it keeps) go in a
file `--conventions` puts in every brief. A person accepts a passage from a terminal; a call relayed through a model or a process cannot.

Reading is a build. A reading is a step (see Steps): the reader's command, its brief and the try,
its reply kept under their digest, so a rerun, a resume after a crash or a second call that asks
the same brief pays nothing, and a new reader rereads only what it is asked. Readings run ahead of landing in waves (`--parallel`, default 6): the first passage alone, then a
wave at a time, each brief carrying what was declared before its wave; landing stays one passage at
a time, in order, and is cheap. A passage read ahead does not see the passage just before it, so an
order between its moments and the earlier ones that its reader left open blocks its landing, and
the fix asks for the `after`. Each first file carries a digest of its passage's words (`# read
from:`); a passage whose words change is read again, its further readings unsaid, and the landing
replaces what the old file declared. On an 800-scene retold novel (17 passages) this took a cheap
model alone from 25 to 9 minutes, and three readers from 43 to 12 minutes and $3.19 to $1.73, every
keyed question right; a fresh workspace given the steps replayed the whole text for nothing.

Readers form a ladder. `--escalate <model>` (repeatable, cheapest first) names stronger readers
above `--model`; each runs the same command with the model's id swapped. A passage goes up a rung
when the reader below spends its tries, gives one reply again unchanged, or replies with nothing,
which is how a script declines a passage it cannot parse; read ahead, an empty reply sends the
passage up at once, so climbing costs no wave. What a higher rung writes lands under its own
model. So a text that is regular where it is regular (a log, a ledger, a table) is read by a script
for nothing, and a model reads only the rest. A strong model on disagreement is `--third`.

A law is a checksum. A text's own redundancy, a purse that never goes below nothing, points at
the few lines a misreading can sit in, so a second reading need not read everything.
`scribe --second <model> --recheck` reads nothing twice while passages land; once all have landed,
each bound law's first break per subject names the blocks (a marked line and the lines after it, by
`--marks`) nearest before it that could hold the misreading: one whose line on the sum, read
otherwise, could cover the shortfall, or one naming the subject that gives it no line on the sum at
all, as a payment left out does. The second model reads those blocks again, a few per break a
round, its reading landing as testimony scoped to their moments (`at`), so it disputes nothing it
did not read, and `--third` settles where the two differ; rounds go on until no break points at a
block not yet read again. Replayed on the 25,600-scene exam's Haiku reading, which held 20 errors
that move a purse (8 swapped payers, 2 wrong names or signs, 10 payments left out), rereading
about 3 percent of the scenes this way found all 20.

A search is a reader too, of a narrower kind. An agent with a shell over the text finds by keyword
and pattern what a passage reader may skim past, and is the one rival that ties musai on long texts;
so `--search <model>` puts it to work for the readings rather than against them. With `--watch`, it
runs once as the reading starts (the command sees `MUSAI_SCRIBE_READING=search` and hands its model a
shell), briefed with the watched predicates and the questions, and writes to a file musai names
(a reply holds far less than a shell agent extracts from a book) statements each citing a line of
the text and the words there (`# L812 "Sor paid Tier fifteen coins"`). A hit is kept only where those
words are at that line and the passage holding it places its moment. The search points and never
votes: a passage where it cites what no reading wrote is read again blind by the search's model as
an ordinary reader, and by `--third` where the two readings differ, so `; readings majority` has three
to count; each is testimony like any other. Measured on a 12,800-scene exam, the statements only a search wrote were
mostly its own parse errors (a reversed payer, a pronoun's wrong man) with the cited words on the
cited line, which no quote check catches; landed as testimony they entered canon under `any`.
A search closes no `; assume open`: a grep that found nothing has not read the lines, so absence
still rests on passage readings alone. What it adds is recall, checked at its line; what the vote,
the receipts and staleness add to a search is what it lacked.

The world's `at` and `brief` count the holdings only machine readings back ("4 rest only on
unreviewed machine readings"): any call relayed through a model or a process is one. Not yet built: the label inside `why` and `status`; the finding schema across `check`
and `audit` beside `build`.

### Reading for questions

An extractor has to decide what matters before anyone asks, and open prose defeats that: a
drowning written down as "loss" answers no later question about how someone died. So what matters
is declared first, as questions, and the reading is pulled by them. `scribe --watch <file>` takes
predicate lines, each with `; means` (the definition a reader applies, which is where a fuzzy
predicate such as falling in love is pinned), and named Stave questions. Every stated predicate a
question reads, through its derives and queries, is watched, and one a question asks who knows or
believes is watched for its learnings too. Each brief names the watched predicates with their
meanings, a first reading writes the moments and the watched predicates alone (`--whole` asks for
everything), and
musai writes into each landed file a mark of what its passage was read for, each predicate with a
digest of its meaning and mode.

Absence is the hard case: "never fell in love" holds only where every passage was read for love.
So scribe declares the watched predicates itself, `; assume open` while any passage is unread for
one, and Stave reads an unstated slot of an open predicate as open, not false: `not` and `no` over
it answer open, and a total over it is what the record holds so far, never the whole. Every
reader, not only the scribe, sees that, and `ask` names the predicates a question reads and those
not yet whole. A question that needs a predicate no reading was asked for is the hole; the next
scribe call reads each landed passage again for the missing predicates alone, batched one call per
passage into a file beside the first (`tale-007.r1.canon`), so the cost grows with each new
predicate and passage, never with each question, and a changed meaning is a new reading. Once every
passage is read for what they read, each question is answered with the lines it rests on.

Openness is closed where the text was read. The declared predicate carries `; covered s0..s2079`,
the story time of the passages read for it, each run of consecutive passages from its first moment
to its last, since a text tells its time in order; Stave reads a slot there as closed, provided no
uncovered point lies before it, since an inertial or summed value may rest on any earlier
statement. A question whose every read lies at or before one moment has that moment as its
horizon (Stave's `horizon`: `?m before s2000` bounds the rows, and each `some n ... n before ?m`
nested in them); once the passages through it are read and nothing in the answer is open, the
text after it cannot move a row, and scribe stops, `settled`, leaving the rest unread. A question
with no horizon, "who never lied" over the whole book, reads the whole book, as it must.
A standing question is asked again after each landing rather than maintained by an incremental
evaluator: at 12,800 scenes an ask costs a second or two against a landing's ten, and a settled
answer is kept, not asked again.
Measured with a cheap model on an invented twelve-scene text, the focused reading answered the
absence question exactly for three cents, and later questions of promises and of who knows cost
four cents of rereads; a full reading with the same questions found fewer of the payments, so
declaring the questions first buys accuracy as well as cost.

An answer is honest about what it does not know yet. While a scribe call runs, each watched
question is answered after every landing, with its values so far and the passages not yet read for
it ("so far: 12 passage(s) not yet read"), so a reader can stop when the answer is good enough. A
total whose readings leave statements unsettled, a payment one reading wrote and another disputed
with no majority either way, reads as the counted value with its bounds ("between 63 and 72: 1
statement(s) its readings leave unsettled"): each slot counts its outvoted values out, and a slot
nothing counted adds 0 as its other end. The bounds close as more readers settle the slots. On
the 800-scene retold novel read by three models, all 16 counted purses at two late moments were the
true ones, and each of the 8 ranges beside them held the truth.

## Architecture

```
  surfaces    CLI · MCP server · Claude Code plugin shell · GitHub Action
  ─────────────────────────────────────────────────────────────────────────
  kernel      records · store · trust · fold · run · modules · evaluate · stave
              api-core · devkit                    (names no domain; a lint holds it)
  drivers     store backend (git) · index (node:sqlite)
  ─────────────────────────────────────────────────────────────────────────
  modules     core · world · story · ci · team · harness-claude · packs in Stave
  ─────────────────────────────────────────────────────────────────────────
  truth       .musai/  immutable records in git · a fold rebuilt from them
```

Packages hold one dependency direction, enforced by a lint over the graph they declare. A
**distribution** is a package over the kernel holding the verbs and its own semantics; the CLI and
MCP packages are generic over a distribution and hold no logic of their own. The kernel holds no
process-global state: everything a workspace knows hangs off one workspace object, and every
timestamp a record carries comes from that workspace's clock.

### Where a new thing belongs

`musai map` prints this section's subject from the code: the kernel's parts, every contribution
point with the modules filling it, the modules a build knows and a workspace installed, the
drivers and the verbs; `--json` carries every contribution's documentation. A model holding only
the command reads it before it designs anything, and asks, in order, the first yes deciding:

1. Does a kernel part, a point or a module's contribution already do it? Use it. A gap in it is a
   change to that part, never a second thing beside it.
2. Is it machinery that claims, evidence, records, runs or modules need in any domain, or a way for
   modules to compose? Kernel: a part or a kernel point, named for what it does everywhere. A lint
   refuses a domain word in it.
3. Must it exist before a workspace opens, or perform I/O that no module may? A driver: one
   implementation of a kernel interface (a store, an index), chosen before the
   workspace opens. It is never stored as a record.
4. Is it a model that two named domains would share unchanged, as facts over time and who knows them
   serve fiction and incident drills alike? A shared module the distribution ships, which declares
   the points its domains fill.
5. Does it name one domain's things? That domain's module, at a point that exists; where none fits,
   the module that owns the model declares one.
6. Is it how an agent works: a procedure, a loop, when to stop and ask? A skill shipped beside the
   module, never code.
7. Is it one author's taste or one project's content? That project's own files, never musai.

So musai is four tiers. The **kernel** is mechanism and names no domain. A **driver** implements a
kernel interface needed before any module runs, performs I/O, is trusted, is certified by its
conformance suite and never travels. A **module** runs behind the envelope, pure, stored as a
record, through one in-process host: a worker per module and a fresh context
per call with no loader, process, clock or randomness, bounded in time and memory: by the
workspace's `invocation-limits` slot, or by the larger bound a contribution's entry declares where
its work grows with what it reads, as a world reader reads the whole world. A request crosses as
JSON with every object's keys sorted, never as a record's canonical form: nothing names it by
digest, and a large world sends its records each round, so a call asks for everything it can name
in one round; a fold's row function, likewise, is handed records by the hundred, since a fresh
context costs more than a record's rows and a new module build refolds every record. That is
hygiene, not a sandbox (`node:vm` is no security boundary), and none is needed while every module
is the distribution's or a project's own. A shared module owns one model several domains use
(facts at moments and who knows them, used by fiction and incident drills alike) and declares the
points its domains fill. A **skill** is how an agent works with them.

A module reaches another's contributions only through a point: a rule asks with the `invoke`
need, a reader or an operation asks the kernel to fill a point, and the kernel answers with every
installed contribution there, so the module owning a model never imports the ones extending it.

## Records and truth

`musai init` makes `.musai/`, a git repository holding only musai's records; one workspace serves
an operator across every repository, each repository's claims kept apart by a `repository`
condition the kernel adds (`git:` and its root commit, or `folder:` and a keyed hash of the path).
The hash keeps paths out of the records; `.musai/local/places` turns a name back into the path on
the machine that stood there, so a claim asked from the wrong folder is refused naming the right one.

- **Nine record kinds**, fixed: claim, run, ruling, rule, attestation, module, reading, refusal,
  adoption. Only claim types are extensible. Evidence is an edge from a
  claim to a run with a selector, so one suite run backs many claims.
- **Form.** RFC 8785 canonical JSON. A value a double cannot hold exactly (a version, a timestamp,
  an exact decimal, an integer past 2^53) is a string; a double stays a number. Recipe parameters
  are I-JSON: a duplicate member or a lone surrogate is refused by the kernel and a verifier alike.
- **Only the kernel mints an id.** No module, surface or helper canonicalises to mint one; a
  verifier recomputes ids to check them.
- **Immutable.** A correction, a retraction, a set-aside is a successor. A claim made in error is
  dropped by a successor of the `dropped` type, which leaves its slot with no live claim, so no
  verb answers for it while its runs stay in the ledger; checking the sentence again makes it afresh. Every kind carries a
  `schemaVersion`, and an older record is normalised as it is read and keeps the id its bytes
  digest to.
- **One branch per scope**, records as content-addressed files, so two trees union without
  conflict: lanes race on a ref swap, peers merge by fetching, one event is one commit.
- **The fold** is the read path: an operation reads rows, never trees. It is rebuilt byte for byte
  from the log, and it is never committed. A scope's tip that leaves the folded commit, as a branch
  switch in a folder that tracks `.musai/` moves it, sets the fold aside and refolds, from the
  nearest fold set aside in the tip's past (eight are kept) or from nothing, and says so in one
  line: the fold holds nothing the ledger does not.
- **No visibility on a record.** Nothing leaves the machine without a step of a person, and no verb
  sends a record anywhere; a **salt**, minted by the kernel under the workspace key, keeps a
  guessable record from being confirmed by hashing.
- **Trust** is files on the trust branch: `allowed-signers` (who is who, by key, in git's own
  format), `roles` (who may rule, set aside, install, touch the floor) and `revoked-keys`. A role
  is always a line someone wrote, never a heuristic.

## Receipts

A run is performed by the kernel's runner or fetcher, or admitted under a foreign performer and
trusted only as far as that performer is.

- **Declared environment.** A run starts from an empty environment and adds the names its recipe
  declares; a plain value is recorded, a secret as a keyed hash under the workspace key in
  `.musai/local/`, never the value and never a plain hash. `PATH` links the declared programs
  alone. Paths a run touched are written into its output as `[path:<name>]`, so a receipt names no
  machine.
- **What it reads.** A check stands on the working tree it runs in, measured as git would measure
  it, or on the paths it names with `--reads`. Where strace can watch, the first run is traced, the
  claim narrowed to what it read and proved again in a scratch copy holding only that, so the
  folder and a receiver run on the same files by construction.
- **Pinned or aged.** A receipt is pinned, with no age, when every substrate is a named commit or a
  measured tree and every tool resolves to the digest it recorded, a script or a module digested
  with every file it names so a rebuilt program never keeps an old verdict; reuse picks the latest
  receipt that still satisfies, so returning a tree to an earlier state reuses that state's receipt.
  Anything else carries a resolution age. Nothing signs a run, so reuse takes only a receipt this
  machine minted, listed in `.musai/local/minted-runs`; a fetched one is testimony, and `status`
  runs its command again here.
- **Inputs beyond the tree.** An image (`image:<name>:<tag>`) resolves as the run will and moves
  when the tag does; a ref (`ref:<name>`) moves when a branch merges or a fetch lands; a URL is
  fetched again conditionally. An image or a ref the command names is added as an input before
  anything runs, so a claim cannot be made blind to it.
- **Exit codes decide.** 0 holds, 1 fails, anything else, a signal or a deadline reads open
  `undecided`, never fails: a proof whose target never started must not read as "the bug is gone".
  `--expect` compares the last printed line as a value, decimals exactly. `--denies` is a sentence
  denying what the command shows ("fix-b is not merged into dev"): 1 holds it and 0 fails it, so a
  denial is backed by the same observation as the claim it denies, inverted, never by a second
  command written for it.
- **Controls.** `--without <paths>` runs the same command on the tree with those paths held as a
  base commit holds them; it must answer no, or the claim reads `undecided`: nothing shows the
  command tells the change apart.
- **Targets.** A check over targets (`--targets`) is one claim per version, each stale when its own
  input moves; a run re-checks only what is not settled.
- **Testimony.** A model's or a person's answer is a run too: the prompt and the definition it was
  given as substrates by digest, the model resolved at the call, the transcript as output, the
  records it was shown as its read-set, so a judgment goes stale by the same trace a check does.
- **Never evidence.** A hand run in a session, a summary, a trace, a peer's receipt over other
  bytes than the caller's tree: each can prompt a look and none decides a claim.

## Steps

A step is a pure call: a command, the input it is handed, the variables it is handed beyond its
performer's, and the digest of everything else it reads (a file, a program, an image as the engine
holds it, an earlier step's testimony). What it answers, its exit and its output, is its testimony,
kept under the digest of all of that. Every verb that turns an input and a question into testimony
runs steps on the one kernel part (`packages/run`, `Steps`): a scribe's reader, a docs runner, and
whatever reads next (a log parser, a query, a person's ruling). A build asks for steps; one already
held costs nothing, and only a step whose inputs moved is performed again.

- **Early cutoff.** A step that reads an earlier one names that one's testimony by digest, never its
  inputs, so an earlier step performed again that answers the same rebuilds nothing after it.
- **They travel.** Steps are kept in `.musai/steps/`, beside the records and outside `local/`, so any
  channel carries them: a CI cache, a copied folder, a commit. A held step counts only where this
  machine made it or a vouch names it: one manifest a build signs with the workspace key, naming
  each step it made and its testimony's digest, verified once against the workspace's allowed
  signers. A teammate's steps count once their key is trusted; a CI that keeps one key
  (`MUSAI_WORKSPACE_KEY`, or its cached `.musai/`) reruns nothing it already ran; a step whose file
  was changed after its vouch is performed again.
- **Not a receipt.** A receipt is a record a claim cites, measured, traced and minted per run, for a
  stranger to re-run; a step is the build's memory, cheap enough for every example of a docs tree.
  A step's testimony that someone states as true becomes a claim the usual way, by a check.

## Status

For each claim, in order:

1. **Applicability.** A rule, a ruling or a claim over another repository applies under the
   claim's conditions or it does not. Decided first.
2. **Evidence kind.** Receipt over citation over a person's word over a model's word. A derived
   claim takes the weakest link of its chain.
3. **Specificity, then weight.** Within a kind the narrower scope wins; incomparable scopes are
   equal; two supports corroborate and only a support meeting a defeat is left open.
4. **Rulings** sit above evidence, by authority then time. A ruling names the records it was
   decided over. A ruling against a receipt is a **set-aside**: it names its reason, the run stays
   in the graph and `why` shows who overruled it.
5. **The floor** is strict and changes only by a configuration commit.

Nothing is counted: ten judgments never outweigh one run. Validity is apart from weight: an
unsigned ruling where signing is required, an unknown type or an out-of-scope condition is refused
or inapplicable, never light. Status ships with the comparison that decided it.

Status is the well-founded model of the status program `packages/stave/kernel.stave` declares
(grounded semantics, which is polynomial). `packages/api-core/src/claims` prints a claim's argument
graph and rulings as Stave statements and reads the label back, so a claim and a world reader share
one model of truth.

## Stave

One declarative language for the kernel and every pack: statements under conditions, contexts,
queries and holes; a pack is a vocabulary in it with pure functions for what it cannot say. A
pack declared as data is typed before it runs, needs no sandbox, and a model can write one the
kernel checks before trusting it. The evaluator is the box a stranger's pack runs in: recursion
through a function is refused before it runs, and an evaluation stops at counted limits on steps,
on the facts one answer holds and on the length of one value, counted rather than timed so a pack
answers alike on every machine; the nightly fuzz runs hostile packs against them. `packages/stave` is the evaluator and names no domain;
`packages/packs` holds the packs musai ships and the reading rules each domain adds. The
language's grammar, meaning and conformance cases are `language/SPEC.md`, and they win over
anything said of Stave here.

## Sharing

- **Script.** `script <claim>` writes a check as one POSIX `sh` file, pinned and needing no musai:
  what a maintainer actually runs. It carries the files the check read and refuses a tree holding a
  credential-shaped file, a private path or a link out of the folder, naming it and never its
  value.
- **Bundles are cut.** Export, rerun, audiences, release, seal and revoke toward a receiver, the
  Go verifier and its conformance cases left the code with no receiver to use them; `dev` at
  `658da100` is the last commit that holds them. They return as a rebuild when a receiver exists:
  a pull request whose claims a maintainer verifies from a bundle. Federation by signer class and
  keyless signing were never built. When bundles return, nothing leaves the machine without a step
  of a person: a release a model relays does not stand.

## Surfaces

All surfaces are projections of one operation registry, each operation declared with an input and
output schema, an effect class and the authority it needs. None holds logic of its own.

- **CLI.** Four everyday verbs, listed first: `check` makes a claim (`--from` cites lines in
  place of a command), `status` answers for one claim or every one here (`--file` reads a draft's
  sentences, `--if-changed` names what an edit would leave stale), `why` walks a claim to what it
  rests on, names what moved since a receipt last answered otherwise and the command to rerun it
  (`--script` writes it as a stranger's proof), and `scribe` turns a text into canon. Below them:
  `docs`, `drop`, `render`, `timeline`, `private`, `init`, `doctor`, `map` and `mcp`; the rest sit under
  `lab`. A
  folded verb is still its own operation and its own MCP tool: one command answers for several,
  chosen by the flag given, and refuses another's flag. A stranger meets claim, receipt, holds,
  fails, stale and why before any other word.
  `status` with no claim answers for every check claim here, re-running only what moved, and holds
  only where each does: one screen and one exit code over code, docs and canon alike, the gate a
  hook or the CI action runs. `musai` typed alone is `status`, and the first call makes the
  workspace, so a stranger's first command needs no word of musai's.
- **The first look.** `status` with no claim also checks, unasked, every example in the
  repository's README and `docs/` tree that states its result: a JavaScript `//=>` and a Python
  `>>>` session, the two forms a library's readers already trust. They run on the docs check's
  steps with the runner musai ships, keyed by the working tree and what is installed, so a second
  look runs nothing until a file moves. An example whose result is not what the code gives is a
  claim with a receipt, its line and what it gave on the screen; one the pages no longer hold
  leaves it. Unasked, musai runs only code the repository's own pages tell a reader to run, under a
  seat belt rather than a sandbox: writes, child processes, workers, the network and the files
  around the example are refused (Node's permission model; Python's audit hooks), and a result the
  refusal or the machine, the clock or the arguments decide reads "could not run here", never
  fails. Shell blocks and examples with no stated result are not run: a command line names no
  answer to hold it to, and running one is the reader's choice, through `docs` with a runner they
  name.
- **MCP server.** The same verbs as typed tools; it lists the public ones, and each contribution a
  module marks public (a world's `overview`, `build`, `ask`, `solve`, `why`, `holes`, and the
  `brief` and `stage` a scene is written from), unless started with `--lab`, which lists every one. A model's question goes in as a Stave expression it
  writes, and the answer echoes it with the lines each row rests on: the proof covers the
  expression, so the seam between the person's words and the ledger stays in view. Its instructions tell a model at connection when to reach for `check_run` and where the
  claims go.
- **Claude Code plugin.** A thin shell: the MCP registration (public verbs only, since the
  plugin reaches every model its user runs), one skill, and hooks on
  `SessionStart`, `PostToolUse`, `UserPromptSubmit` and `Stop` alone. The arrival
  note tells a new session, running nothing, which of the folder's claims no longer hold; the edit
  note names the claims a write moved; `status --if-changed` names them before a change; the stop check
  refuses a turn that says tests pass with no receipt since the person last wrote. It reads the
  report's other claims too, through the reader: merged into or on a branch, pushed, a pull request
  opened, CI green, each checked as its own claim by git or the forge, the stock kinds behind a
  project's own `sentences`. A sentence that names a commit is checked for that commit rather than the head, and
  each clause is read on its own, so "pushed, not merged" backs the push and claims no merge. The
  turn's own commands are admitted as a witness log, and each such sentence names the command that
  did it ("done in this turn by `git push origin dev`, turn#4") or says no command of the turn did,
  a label that never blocks: the log says what happened, the check says what holds now.
  Agents do not reach for a ledger they are offered; the hook is how one is kept.
- **Durable texts are bound as they are written.** The texts a later session reads as true
  (instructions, memory files, handoffs, a harness's memory folder; `durable` lists them) are read
  when an agent writes one: each claim the reader finds, a denial or a pending one ("not merged
  yet", "being merged") included as the claim it denies, is checked and, where it holds, footnoted
  and bound. A sentence is bound only where it names what its command checks, a commit or a branch,
  since a note read later speaks for what it named and not for whatever is checked out; the writer
  is shown each one that names nothing. At the next session start a bound line whose receipt reads
  stale is run again, a bounded number of them, and only one that fails or stays undecided is
  named: a ref moving under a line still true is no news. What goes stale and matters is mostly
  what was denied or still to happen, so denials are where binding pays.
- **Gates.** Every place musai stops work (the stop check, each sentence family, `status`'s exit)
  is a person's setting under `gates`: block, warn or off. The stop check warns until a person
  sets it to block, since a first day of false stops costs more trust than one missed sentence: the
  person sees the warning as the turn ends, and the model gets it with the next prompt, so it still
  corrects what it said. A loosened gate is named wherever it bites, and a session that set the
  gates, the sentence kinds, the reader or the durable texts itself finds the gates blocking.
- **GitHub Action.** Re-runs a committed workspace's checks and posts one Check Run; on a pull
  request it checks the base's tip and the merge in turn and keeps one comment naming what the
  change made false, never blaming it for what the base already broke. Given `claims`, it reads the
  pull request's body and commit messages with `musai read` and judges each asserted claim against
  what GitHub already published on the head (Actions jobs with their steps, check runs and commit
  statuses, recorded as one observation and rerun by nothing) and the diff: backed, contradicted,
  claimed but unbacked, or opinion. A "tests pass" claim is held to the checks about tests, a job
  judged by its first failing step, since most red heads are red outside tests. A handful of omission rules name what the diff does that the text never says (CI
  configuration, deleted tests, dependencies, a public interface, a migration). The claims and the
  truth diff are two sections of one comment. Only a contradicted claim can fail the check, and only
  where the workflow asks for it; the default warns, since a reader can misread.
- **The text check.** `status --file <draft>` (or `--text`) is the one-line pipeline step: text in,
  a verdict per sentence and an exit code out, `--json` for the next step, no setup. A sentence a
  claim already backs, by footnote, pair or its own words, reports that claim's state. Every other
  sentence goes to the reader, and each claim it finds is checked where a kind can check it, so a
  fresh report reads as holds, fails (contradicted), open, unbacked (claimed, and nothing here
  checks it) or opinion. Only a contradiction fails the exit code; unbacked warns, and `--every`
  makes anything short of holding fail it. `--bind` footnotes each backed sentence. A draft citing
  its own sources is read against them: a quotation not in its source fails. This is the one part
  of verification that earned its keep on every use, and it is core.
- **The reader.** Reading a text for its claims is a model pointing, never writing: it returns,
  under a JSON schema, the exact words that make each claim, a predicate from a closed vocabulary
  (each sentence kind's family that says what it is, then tests, outside and opinion), a stance
  (asserted, denied, hedged, quoted, planned), and arguments, each an exact span of the text or a
  pick from a closed list (the repository's branches). The kernel throws away a claim whose words
  or arguments are neither, and prints the statement itself, so a reader cannot invent an argument
  and its output is a boundary: spans and picks in, statements out. Measured on 84 agent replies, a
  Haiku reader pointing this way found 193 of 222 checkable claims and invented none, against 80
  for the patterns. The reader is one configured command (`reader`: Claude Code headless with Haiku
  by default, any command reading the prompt on stdin and printing the claims), read whole with the
  request it answers where there is one. Where it fails, has no key or is not installed, the kinds'
  patterns read the text instead and the answer says why; `reader: "regex"` or `MUSAI_READER=regex`
  chooses them outright. `musai read` prints what it found, for a program that judges claims
  against its own evidence, as the pull request check does. The Stop hook, the binding of durable
  texts and the text check all read through it. A fresh reader of the ledger is still a harness's
  to run, over what `status`, `why` and the MCP tools answer.
- **A project's own kinds.** Most claims a report makes fall outside git and the forge. A project
  declares a kind in `sentences` by what it says and the command that checks it, its placeholders
  the arguments the reader picks: `{"name": "published", "says": "a package version is on npm",
  "command": ["npm", "view", "{package}@{version}", "version"], "expect": "{version}"}`. A pattern
  is optional; a kind without one is read only by a model.
- **Stale has a next move.** A line or claim that no longer holds is shown with three: rerun it
  (`status`), where what moved may still bear it out; restate it, writing the line as it holds
  now, which binds it again; or retire it, a withdrawal recorded as a positive record of who
  withdrew it and why, never a deletion.

**The machine contract.** Every verb prints text for a person and, under `--json`, canonical JSON
byte-equal across runs at one head. Why something did not happen is one closed reason vocabulary,
deprecated and never renumbered. A refusal whose way past is a call names that call as data. Exit
codes name the caller's next move:

| Exit | The caller's next move |
| --- | --- |
| 0 | nothing — it worked |
| 1 | report a bug — the kernel itself failed |
| 2 | fix the invocation |
| 3 | fix the workspace |
| 4 | re-fold and retry — the head moved |
| 5 | ask someone with the role |
| 6 | install something |
| 7 | read the report — a claim fails, is stale or is open, or a module's own test does not hold |

## Packs

Musai ships packs as Stave vocabularies (`packages/packs/packs/`) and modules where a pack needs
folds, readers or operations (`musai map` lists them):

- **Docs check.** `docs --in <tree> --lang <lang> [--targets …] -- <runner>` runs every code
  example of a documentation tree as a step, per version, the runner deciding which failures are the
  page's, under a declared environment. A second call runs only the examples whose page, runner,
  programs or image moved. A failing example is also checked as a claim, once while its step
  stands, so each failure carries a receipt a maintainer reruns (`why`, `script`); the whole guide's
  39 failures cost 135 s of receipts, once. It found 13 real errors in 459 examples of one product's guides.
- **Incident drills.** Injects on a clock, role views as minds, an after-action record; a model
  holding the drill through the ledger made 2 faults where one holding the secret in its prompt
  made 36 to 53, at a quarter of the cost.
- **Worlds and stories.** Facts at moments, who knows what and when, laws, causes, branches, and a
  story's things over them, built and read through Stave. The shared world model serves fiction and
  drills unchanged. A secret's clue is a fragment its holder holds without knowing it: counted, and
  closing the secret at its threshold, but never knowledge, so a mind and a leak read as without it.
- **CI, team, software, bugs, tickets.** A change's checks per CI run; names a team claims once;
  the bug and ticket vocabularies for proofs across versions.

### Cut: the courtroom

Cases, kinds and their setlists, gates and gate classes, briefs, challenges and arguments, the
crew, the playbook, presets and booking layers, views and artifacts, draft templates with the
plugin's sync of module skills and the MCP prompts they fed, and their `lab` verbs left the code,
with the record kinds and contribution points only they used. `dev` at `be458555` is the last
commit that holds them. They modelled work as a trial: a case made its claims good against parties
who never saw each other's reasoning, until a person ruled. None of it earned its keep: every
measured win used the ledger and receipts, and none used a case, a gate or an adversary.

One thing stays: a person's ruling on a claim, so a person overrules a run and the record says so.
Parties that argue and a judge who rules are a workflow of agents, which is a harness's work. An
exclusive group on a claim stays in the schema with no verb that opens one.

**Revisit when** a real use needs a decision that no run and no passage can settle and that a
single fresh reader gets measurably wrong, and a trial on that use shows blind parties beat one
reader by more than they cost. Then it is a workflow over the kernel's rulings, not a layer of the
kernel.

## Proof

Unit tests pin one part. Contract tests run every verb through the one entry point every surface
uses. Conformance suites (store backends, index providers, Stave) are
parameterised over the implementation they are handed. Scenarios run journeys through the built
binary, recorded byte for byte, ending with the fold deleted and rebuilt and `why` walked to a
receipt for every claim that holds. A capability is done when a scenario exercises it through the
binary; an export with no production caller fails the lint.

## Delivery

`npm install --global checkwhy` installs the command `musai` (npm refuses `musai` as too near
`must`). It needs Node 24 or later and git; otherwise a compiled binary from Releases, checksum
verified. The plugin is a shell over the same engine, not the way in. `musai doctor` checks the
machine and says what a receiver would need. Windows is supported, not first-class: hooks in exec
form, no shell scripts but the two bootstraps.

A build ships its modules (core, world, story, the Claude Code harness), and a workspace counts a
shipped module only as this build's or as an install someone vouched for. `musai init` brings every
shipped module a workspace holds to this build's, and an install supersedes every earlier build of
its name, so no older one resurfaces. A module verb run over another build says so on stderr. A
build run from a clone records the commit and the uncommitted edits it read, so a world folder's
hooks say STALE when the checkout has moved past what runs, and its setup pulls, builds and
installs in one step.

## Not chosen

- **Argument as the core.** A trial of claims between blind parties is a harness's workflow
  (above), not the kernel's model of work.
- **Counting.** Ten judgments never outweigh one run.
- **Weight by model.** A model's word weighs the same whichever model wrote it. The record names the
  scribe so that a measure of scribe fidelity can change this; until one does, it stays.
- **A required daemon.** Nothing depends on one.
- **The forge as a trust source.** A line in the roles file costs less than a heuristic that has to
  be explained.
- **Mutable files per claim.** Two writers editing one file conflict; immutable records union.
- **A sandboxed module tier.** A subprocess host, a Bun host and a WebAssembly host under Extism
  were built or planned to isolate a module from outside, kept equal by an equivalence harness
  and every scenario run once per host. No such module exists, a pack is Stave text that needs
  none, and `module new` scaffolded for authors who do not exist either, so all of it went
  (2026-11-25). Revisit when a module someone else wrote is installed into a workspace that did
  not build it: it gets a WebAssembly host of its own behind the unchanged envelope.
- **A received check closed in.** A check from a stranger runs with the receiver's rights. When
  bundles return it runs closed in by default, on Linux and macOS, from what `packages/run` has:
  containers and the strace and sandbox-exec watchers.

## Theory, for whoever wants it

Claim = an argument's conclusion; holds, fails, open = the grounded extension of Dung's abstract
argumentation (1995), which is the well-founded model of the corresponding logic program; check =
strict rule and judgment = defeasible rule with preferences, as in DeLP and ASPIC+; stale = the
verifying traces of *Build Systems à la Carte* (Mokhov, Mitchell, Peyton Jones 2018); why = the
derivation tree; the record set is a grow-only set, the simplest CRDT; a published claim is
nanopublication-shaped; package URLs identify versions.

## Risks

- A scribe's errors compile. The build refuses what it cannot read and what breaks a law, not a
  fluent misreading; scribe agreement and review are the only guards.
- The Claude Code harness module reads an unpublished transcript shape; a change there breaks it.
