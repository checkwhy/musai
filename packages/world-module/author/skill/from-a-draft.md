# From a draft to declared canon

A draft (a chat export with a model, notes, an outline) is testimony about the world, written
over time, revised in place, often contradicting itself. Canon is what the author decides holds.
The work is to get from one to the other without losing a detail and without deciding anything
the author has not.

Extraction is the weak link: a reader pulling facts out of long text in bulk misses, merges and
invents. So the draft is read a part at a time, every declaration is proposed and confirmed, and
the declarations, not the draft, become what every later session reads.

## 0. Keep the draft where it is

Put the source in `draft/` and never edit it. Everything you write about it cites a turn number
or a page.

A chat export (a PDF printed from the browser, saved HTML, or text) is split by `turns.mjs`, which
sits beside the `setup.mjs` that `CLAUDE.md` names: `node <that folder>/turns.mjs draft/<export>
--out draft` writes `draft/index.md`, the index of step 1 with its kind and change columns empty,
and `draft/turns/NN.md`, each turn's prompt and answer, so a turn is read on its own and never by
paging the PDF. A PDF needs `pdftotext` (poppler) on the machine. Any other draft, read with the
Read tool, at most 20 pages a call.

## 1. Index it, turn by turn

Write `draft/index.md`: one line per turn (a prompt and its answer in a chat export, a section in
notes), numbered in order, giving

- **kind**: `direction` (the author sets or changes the world: "from now on", "actually",
  "remember that", a profile, a rule), `question` (the author asks the model about the world),
  `options` (the model proposes alternatives: "five possible continuations"), `scene` (prose of
  the story), `redo` (the author asks for a scene again; it supersedes the earlier version),
  `aside` (nothing about the world);
- **what it settles or changes**, in a few words;
- **which earlier turn it revises**, if any.

Show the author the index before anything is declared. It is where they first see what the draft
says twice.

## 2. Decide what speaks for the world

The default ranking, which the author can change in one sentence:

1. What the author says now, in this session.
2. The author's own words in the draft (their prompts, their notes), the later over the earlier.
3. A model's answer the author built on afterwards (a later prompt takes it as given).
4. A model's answer nobody took up, and every `options` turn: not canon, a pool of ideas.

Within a `redo` chain, the last version stands for what the scene shows; an earlier version is a
discarded draft unless the author keeps a detail of it. A `direction` that changes something
already shown ("actually she never took them off") replaces it from that point: ask whether it
reaches back (a retcon: change the canon line) or happens in story time (a change: a new fact at
a later moment). The difference decides which line you edit.

## 3. Declare the skeleton first

Every fact sits at a moment, so canon opens with one: `moment start`, where the story begins (dated
with `on` if the draft dates it), with a `@start` block for what already holds there. Backstory
before it (a death years earlier) gets its own moment `before`, written `moment start after before`.
Then one proposal each, in this order, each built and confirmed before the next:

1. **Who and what.** The people, places and things the story keeps coming back to, and their
   `fixed` facts (origin, birth date, what a thing is). Settle names here; an alias is a `same`
   line.
2. **What can be said.** The predicates, with their kinds. Choose the kind with care: whereabouts,
   clothes and mood `move`, status and relationships `change` (and want a cause), traits and looks
   are `many`, a death or a transformation is `once`.
3. **The rules of the world.** Its laws: travel times between the places that matter, ages, what
   a power costs (`bound`, `amount`), what an act needs (`requires`). A rule the draft states in
   prose and nothing declares is a rule nothing checks.
4. **Story time.** The moments in order, dated where the draft dates them, `after` where it only
   orders them. Name a moment for each change of state, not one per chapter: facts at one moment
   per chapter read change within it as a contradiction.

## 4. Then the story, moment by moment

For each stretch of story, a proposal with its facts at their moments, then who learns what.
Knowledge goes in now, not later: who knows the secret, from whom, and who believes something
false. It is what a reread loses first and what `holes`, `mind` and `knows` need.

Declare details, not summaries. "She looks like X" is not a fact anything can check; each
concrete detail the prose will keep using (hair, height, a scar, what she always wears) is a
value of a `many` or `moves` predicate. A detail you leave in a note is a detail a later scene
will contradict.

## 5. Contradictions inside the draft

When two turns say different things about one slot, do not pick. Add to `notes/questions.md`:

```
## Q3: when did she arrive in the city?
- turn 4 (author): "she's been here a year"
- turn 17 (model answer, built on in turn 18): "she moved last month"
- my reading: turn 18 takes turn 17 as given, so the later answer may be the author's intent.
```

Declare neither until the author answers; then declare their answer and mark the question
settled with where it went (`canon/people.md:12`). If both must stand (a lie, a rumour, two
witnesses), they are two voices: `; voice <who>` on each, and musai reads the slot contested,
which is what the story means.

## 6. What stays as prose

The draft's prose, the scene text itself, stays in `draft/`: canon is the world, not the telling.
A scene enters canon as a `scene` block naming its moment, its point of view and what it uses,
with the facts it tells; its words stay prose. Style, tone and voice notes go in `notes/`, which
musai does not read and does not need to.

Everything else is declared. When in doubt whether something is a fact of the world, it is: a
fact declared and never used costs nothing, and one left in prose costs a contradiction later.

## 7. Each proposal, concretely

`proposed/NN-topic.md`:

````
# 03: the city and how people move in it

From turns 5, 9, 12. Turn 12 revises turn 5's distance (Q2, settled by the author: 40 minutes).

```canon
law road: travel in ; means on foot or by tram
  Old Town -- Station 40min
  Station -- Harbour 15min
```
````

Then: build with `--sources canon --sources proposed/03-city.md`, fix what it finds, show the
author the block, the build's answer and any question it raises. On their yes, move the file to
`canon/` (the prose around the block stays as the record of where it came from), build, declare.
Keep proposals small: one subject, one stretch of story, at most a few dozen lines, so a yes is a
real yes.

## 8. When the draft is in

Run `overview`, `contradictions`, `laws`, `plot` and `holes`, and give the author the short list
of what is open: unanswered questions, plot holes, unpaid setups. From then on the world, not the
draft, is what the next scene is written from: `brief`, `mind`, `stage`.
