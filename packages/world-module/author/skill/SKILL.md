---
name: musai-world
description: Use for any work on the fictional world in this folder - turning a draft or chat export into declared canon, adding or changing facts, checking that the world still holds together, asking what is true or who knows what at a moment, trying a what-if, or planning and checking a scene against canon.
---

# Building a world with musai

The world is a set of plain-text canon files in `canon/`. musai compiles them: every line is a
fact, a moment, a law or a learning, and every break (a contradiction, a law broken, a plot hole)
comes back at its `file:line`. What is not declared, musai does not know, and neither will any
later session: a detail left only in prose is a detail that gets forgotten.

When the work shows something musai should do and does not, read `musai map` first: the kernel,
its contribution points, which module fills each, and the test for where a new thing belongs. Then
say which point or part it extends, or why none does, before designing anything.

`CLAUDE.md` in this folder names the world and the exact `musai` command. Every command below is
written `musai`; type the full command from `CLAUDE.md`, one command per call, with no shell
variable, alias or `&&` around it: the folder's permission rule matches the command as typed.

## The loop

1. Write or change canon: a proposal in `proposed/` while the author has not agreed to it, a canon
   file in `canon/` once they have.
2. Build. A hook runs `build` after every edit to a `.canon` file or a Markdown file under
   `canon/` or `proposed/`, and its answer arrives with the edit's result: read it before the next
   edit. A proposal is built on canon and on every proposal whose name sorts before it, so
   `03-…` may use a moment `01-…` names. By hand: `musai musai.world build --world <world>
   --sources canon`, adding `--sources proposed/<file>.md` for each proposal to see.
3. Fix every finding of the build at its `file:line`, or take it to the author when fixing it
   means choosing what is true. A proposal goes to the author only once it builds with 0 lines
   unread; if no build result came back after an edit, run the build yourself.
4. Declare, only canon the author agreed to: `musai musai.world declare --world <world> --sources
   canon`. It lands the difference since the last declare: a changed line replaces, a deleted
   line unsays, whatever it declared; a predicate or a moment a line still uses is refused at that
   line. Run the build first; declare nothing that builds with an unread line.

`build` writes nothing. `declare` is the only write in the loop, and every record it lands cites
its line.

## Who decides what is true

The author does. You propose, musai checks, the author confirms. Concretely:

- Never declare from a draft in bulk. Read a part, write what it says as a proposal in
  `proposed/NN-topic.md` (prose saying where each line comes from, then a ```canon block), build
  it against canon, and show the author the lines and what the build said. Their yes moves the
  block into `canon/`; then declare.
- Anything the draft says two ways is a question, never a choice you make: put it in
  `notes/questions.md` with both versions and where each comes from, and declare neither until the
  author picks one.
- A model's text (a chat answer, a draft you wrote yourself) is a proposal about the world, never
  evidence. Where a draft and canon disagree, canon holds until the author changes it.
- Small, sure facts the author states in conversation ("she is 21", "they met in Brasov") go into
  canon at once, citing the conversation in a comment; still build and tell them what you added.

## Turning a draft into canon

When the author hands over a draft (a chat export, notes, an outline), follow
[from-a-draft.md](from-a-draft.md). In short: index it turn by turn, decide which turns are
authoritative, declare the skeleton first (who, what can be said, the rules, story time), then
facts moment by moment, then who knows what, then scenes, a proposal at a time.

## What to declare, and how

The language is in [language.md](language.md); `canon/` holds `.canon` files and Markdown notes
whose ```canon blocks are read (the prose around them is not). A short summary:

```canon
world harbour

predicate in      moves    ; means where someone is
predicate born    fixed
predicate looks   many     ; means how someone looks, one detail per value
predicate rank    changes
predicate purse   amount

law road: travel in
  Docks -- Chapel 20min
law no-debt: bound purse ; least 0

moment arrival  on 2025-06-01T09:00
moment storm    after arrival  gap 2d

@arrival
  mara.in = Docks
  mara.born = 2003-04-11
  mara.looks = freckles across the nose
  mara.purse + 40 ; note her wages
  tom.in = Chapel
  mara learns tom.in
  tom learns mara.in

@storm
  mara.rank = captain ; because tom.in = Chapel
  ana learns mara.rank = mate               # believes it, wrongly
```

- A predicate's kind is a decision about the world: `fixed` (never changes: birth, origin),
  `changes` (one value that changes for a reason, and `plot` asks for the reason), `moves` (changes
  freely: where someone is, mood, what they wear), `many` (several at once: traits, habits, events),
  `once` (never undone), `amount` (a running sum: money, a cost).
- Name subjects one way and keep it; `same alias = name` files an alias under the name.
- Knowledge is the part a reread misses most: who learns what, when, and from whom. Declare it
  (`K learns s.p`, `; from T`) wherever the story turns on a secret.
- What the story turns on is declared as a thing, not as prose in a `many` trait: an `event`
  (who is there learns it), a `secret` (who may know) and its `clue`s (a fragment someone holds
  without knowing it), a `lie` (who tells it, who believes it), a
  `want` (met, given up or left open), a `rule` the story keeps at every moment. A sentence in a
  trait is checked by nothing; a thing is checked at every build. See language.md.

## Asking the world

All readers write nothing. Each takes `--world <world>`. Those below also take `--sources`, as
`build` does, and then answer over the world as those files would land, without landing them:
`--sources canon --sources proposed/04-week.md` shows the author a proposal's timeline, or who
would know what, before their yes.

| Question | Command |
| --- | --- |
| The whole world at a glance, and what needs a look | `overview` |
| What holds at a moment | `at --at <moment>` (`--subject` to narrow) |
| Everything in story order | `timeline` (`--subject`, `--knower`, `--at`) |
| What a character believes, true or not | `knows --knower K --at M` |
| A character's sealed mind, to write or play them | `mind --knower K --at M`, or `stage` with who is present |
| What is hidden from a character | `wall --knower K --at M` |
| Contradictions | `contradictions` |
| Broken laws (travel, ages, bounds) | `laws` |
| Plot holes: uncaused changes, unpaid setups, acting on what one cannot know | `plot`, `holes` |
| Why something holds, and what it leads to | `why --subject S --predicate P` |
| Anything else, exactly, with the lines it rests on | `ask --question '<Stave expression>'` |
| Can it still work: hole values forced, when two could meet, who could learn it | `solve --question '<solver question>'` |
| The telling: unprepared scenes, dropped threads | `lint`, `reading` |

## Asking in Stave

`ask` takes the question as a Stave expression you write from the author's words, and answers
exactly: each row with the canon lines it rests on, and each hole or contested slot it read as
unsettled. `s.p = v` holds or fails; `s.p = ?x` lists each x; `at story-time: <moment>` places it,
`?m` for every moment; `k believes s.p = v`, `k knows s.p`, `a with b`; join them with `and`, `or`,
`not`, `some x: ...`. Quote a name with spaces: `"the box".seal = ?v at story-time: night`.
The answer proves the expression, not your reading of the question: show the author the
expression beside the answer, so a wrong translation is caught at a glance. A question naming a
predicate the world never declares is refused with the name, not answered empty.

`solve` asks what reading alone cannot, under a budget of steps: `forced`, `consistent`, `when
pell with ora in story-time`, `can-learn ora ref(pell, trade)`, `conflict for <finding>`, `menu
<hole>`. Over MCP both are the `musai_world_ask` and `musai_world_solve` tools.

## What-ifs

A what-if is a world forked from canon, which never moves: `musai musai.world fork --world
<what-if> --base <world> --question "what if ..."`, then `fact --world <what-if> ...` for each
change, then `compare --world <what-if>` (what it changes and breaks) and `laws`/`plot` on it.
The author decides: `merge --world <world> --branch <what-if>` adopts it, `drop --world
<what-if>` abandons it, readable still. Show the author `compare` before either.

## Scenes

A scene in canon is a block naming its moment and what it is written from:

```canon
scene the-letter at storm order 1/3 pov mara
  uses mara, tom.rank
  relies mara: tom.in = Chapel
```

Before writing a scene, read `brief --scene <name>` (or `at`, `mind`/`stage` for the point of
view character) with `--full`, and write from that alone: by default a long value is cut to keep
each fact on one line, and a writer needs all of what a character wears or says. After, `check --scene <name> --text <prose> --states
<claims>` sets each claim of the prose against canon: a contradiction quotes both sides. It is a
lint beside a reread, not a verdict on the prose.

## When a verb seems missing

`musai musai.world --help` lists every verb, and `<verb> --help` its flags. If a verb answers with
musai's top-level help instead, the world module is not installed in this folder: run the setup
command in `CLAUDE.md` again.
