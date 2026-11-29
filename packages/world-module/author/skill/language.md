# The canon language

One statement per line. `#` after a space starts a comment. `;` starts attributes, each
`key value`, each once. A name with spaces or `;`, `=`, `#`, `@` is quoted: `"the box".coin`.
So is a value holding `;`, and a value inside a comma-separated list (`because`, `after`)
holding `,`: `mara.look = "tall; lean" ; because mara.in = "Docks, east"`.
In Markdown only the lines inside ```canon fences are read; everything else is prose musai never
sees.

## World

```canon
world harbour
```

Names the world the file declares; `--world` on every verb must match it.

## Predicates: what can be said

```canon
predicate in     moves    ; means where someone is
predicate born   fixed
predicate rank   changes
predicate traits many
predicate dead   once
predicate purse  amount   ; means coins on her
predicate ship   changes
```

| Kind | Reads as |
| --- | --- |
| `changes` (default) | one value at a time; a change asks `plot` for its cause |
| `moves` | one value that changes freely: whereabouts, mood, clothes, weather |
| `fixed` | one value for all time; a second value reads contested at once |
| `once` | true from its moment on, never undone |
| `many` | every stated value holds at once: traits, habits, events of a life |
| `amount` | a running sum of `+ N` / `- N`, as money or a cost |

`; assume open` marks a predicate whose record is not whole yet, as one a text has not been read
through for: what no line says of it is open, not false, so `not` and `no` over it answer open and
a total over it is what the lines so far add up to, never the whole. `; covered s0..s40, s90` names
the story time the text was read through for it: there, and only where no unread moment lies before,
what no line says is false again. `musai scribe --watch` sets both from what each passage was read
for.

`; readings majority` says how many readings of a passage must write a statement of the predicate
for it to count, where more than one model reads the text (`musai scribe --second`, `--third`):
`any` (the default) counts what any reading wrote, `majority` what more readings wrote than read
the passage and wrote otherwise, `all` what no reading read otherwise. Every reading stays on record
as its reader's; the predicate's line decides what counts, and a person's acceptance always does.

## Moments: story time

```canon
moment arrival   on 2025-06-01T09:00
moment night     after arrival  gap 14h
moment week      on 2025-06
moment midsummer on --06-24                # a day whose year the story never says
moment dinner    within week  after arrival  lasts 2h
moment reunion   after arrival +7d, night      # a week after arrival; only ordered after night
moment told-from after night  telling
```

A moment line takes one attribute, `; note`, read as a comment is.
`after <moments>` (comma-separated) orders it, `gap <time>` is the wait after those end, and
`<moment> +<time>` inside the list is the wait after that one alone (`+5d..9d` for a range), `on` a
date or minute (`2025`, `2025-06`, `2025-06-01`, `2025-06-01T09:00`, `+02:00` for an offset;
`--06` for a June of no stated year, `--06-15` for its fifteenth),
`within` a coarser moment, `lasts` its length, `telling` marks the moment the narration speaks
from. Times are `30min`, `2h`, `3d`, `2w`, `1y`, and combined without a space, `1d6h`. Moments need not be dated:
`after` alone is a story order.

## Facts, at a moment

```canon
@arrival
  mara.in = Docks
  mara.born = 2003-04-11
  mara.traits = laughs at funerals
  mara.purse + 40 ; note wages
  mara.purse - 5 ; note the ferry
  ship.moored                              # a flag: true, no value
  mara.rank = mate ; until night
  tom.rank = deckhand ; voice tom          # tom says so; another voice may disagree
  mara.ship = Gull ; because tom.in = Chapel, mara.purse
  mara.scar = left cheek ; chance          # a coincidence, named as one
  mara.knife = under the bunk ; planted the knife she will need later
```

A moment's steps are `@arrival/2`, `@arrival/3`: each comes after the step before it, and every
moment after `arrival` comes after its last step, so a scene can move its people within one
moment without a moment of its own (`mara.in = Docks`, then under `@arrival/2`, `mara.in = Gull`).

Every fact and learning sits under the `@moment` line above it, and is said from that moment on;
a line before any `@` is unread. A `fixed` fact holds at every moment, wherever it is said.
`subject.predicate = value`: the predicate is the last dotted word, so `"the old ship".hull` works.
Attributes: `until <moment>`, `voice <who>` (who in the world says it), `from <source>` (where
the author's material says it: `from author 2026-11-23`, `from picture mara-1.jpg`, `from turn 12`), `note` (tells amounts
apart, and only amounts: a fact's time is its moment), `because <facts or beliefs>` (its cause, comma-separated; a belief acted on is
`knower: s.p = v`), `chance`, `planted <note>` (a setup a later scene must pay off).

## Which source wins

```canon
rank author, picture, turn
```

Where two lines state one slot at one moment two ways, each `; from` a source, the line from the
kind the `rank` line puts first lands and `build` lists the other as overruled; within one kind,
a later turn or date wins. Lines the rank does not order (no `from`, or one kind and no number)
stay a problem for the author to settle.

## Knowledge

```canon
@night
  tom learns mara.rank                      # sees what holds there
  tom learns mara.rank = admiral            # believes a value of his own, true or not
  ana learns mara.rank ; from tom           # takes on tom's belief, wrong ones included
```

`reader` is the reader; any other knower is a character, or a place or a town whose knowledge
`stage --commons` shares.

## Laws

```canon
law road: travel in ; means on foot
  Docks -- Chapel 20min
  Chapel -> Hill 1h                         # one way
law age: elapsed age ; since born
law no-debt: bound purse ; least 0 ; most 100
law spell: requires casts=fire ; needs mana ; excludes asleep
```

Each law takes `; where <facts>` to bind only subjects holding them.

## Identity

```canon
same "the old captain" = mara
same predicate place = in
```

`same` makes two names one subject, whole. A body one character's mind now runs (a possession,
a swap, a copy) is no alias: it is a subject of its own, beside the two it came from, so a
character can mistake it for one of them and musai sees the mistake.

```canon
@before
  ida.dead
  tom.dead
@after
  ida-tom.kind = Ida's body, Tom's mind and both memories
  ida-tom learns tom.secret ; from tom           # the memories it carries over
  ana learns ida-tom.kind = Ida, unchanged        # ana is fooled
```

## Scenes: the telling

```canon
scene the-letter at night order 1/3 pov mara
  uses mara, tom.rank                       # what it is written from: a subject, or a slot
  relies mara: tom.in = Chapel              # what a character acts on
  asks mara.past                            # a question it opens for the reader
  hints tom.secret                          # pointed at, not told
  reveals tom.secret = informer             # a surprise it tells
  mara.purse - 10 ; note the bribe          # any fact or learning: told by this scene
```

`order` is the place in the book, compared segment by segment (`2/14` comes after `2/9`).

## Things that are subjects: events, secrets, lies, rules, wants

An event, a secret, a lie, a rule or a want has a name, and the name is a subject: its parts are
its facts (`landing.takes-part`, `cargo.keeper`), so `at`, `timeline` and `why` read it like any
other, and `build` checks what each promises.

```canon
event landing at fair in Quay              # in: where it happens, by the world's in
  with cass, nell                          # take part: learn it and all it brings about
  sees bram                                # sees it: learns the same
  misses dora                              # is there and does not see it
  cass.trade = ferryman                    # what it brings about, caused by it

@dawn
  secret cargo: cass.trade ; keepers cass, nell ; closes-at 3
  clue cargo: ivo ; has a wet coat at dawn      # a fragment: evidence, never knowledge
  lie errand: cass.in = Mill ; by nell ; to bram
  want haul: cass wants cass.in = Mill ; by dusk
@dusk
  cargo.keeper = bram                      # the story means bram to know from here
  haul.given-up                            # an aim dropped

rule disguise: whenever ?w with cass and not ?w knows cass.trade ; require cass.looks = a fisherman
```

- An event's people learn it without a `learns` line. `build` names anyone whose `in` puts them
  where it happens and whom the block does not name (`[present]`), and anyone named who is
  elsewhere (`[absent]`).
- A secret covers facts (`s.p`, or `s.p = v` for one value) that only its keepers may know.
  `build` names the first moment it reaches anyone else (`[leak]`); a keeper added at a later
  moment is a reveal the story means.
- A clue is one fragment of a secret a holder has from its moment on (`clue <secret>:
  <holder> ; has <fragment>`): a sound, a photo, an hour. It is evidence, not knowledge: it fires
  no `[leak]`, never makes `k knows s.p` hold, and adds nothing to the holder's `mind`. The secret
  must be declared in some file, or the line is refused. `build` counts each holder's clues and
  each secret's (`[clues]`), and with `; closes-at N` on the secret names the first moment a
  holder holds N (`[closes]`), with the clues and their lines. A keeper's clues stop counting
  from the moment they keep it. `knows`, `wall` and `overview` list a secret's clue holders apart
  from its keepers. The same shape serves a mystery's reader and detective (`clue culprit:
  reader ; has the cold teacup`) and a drill's teams (`clue cause: api ; has 5xx at 02:10`).
- A lie is told by its tellers to its audience, who believe it from then on. `build` names a lie
  that tells what holds (`[true-lie]`), a teller who does not know the truth (`[unknowing]`), and,
  apart from the findings, each believer who later learns the truth (`[exposed]`).
- A rule is checked at every moment: `whenever` conditions, `require` conditions, joined by
  `and`. A condition is `s.p = v`, `s.p` (holds at all), `k knows s.p`, `a with b` (in one place),
  or `not` before any; `?name` is any subject or value, the same each time it recurs. Each moment
  and binding where it fails is a `[rule]` finding.
- A want is met when its fact holds. `build` names one with `; by` neither met nor given up by
  then (`[unmet]`), and one without `; by` still open at the story's end (`[open]`).

A relation is a subject naming its pair, `ana+tom` (the same subject as `tom+ana`). A fact on it
with `; face private` is a secret of the pair, and one with `; face public` is what the pair says,
standing as a dispute beside the private one:

```canon
@dawn
  nell+cass.bond = sisters ; face private
  nell+cass.bond = strangers ; face public
```

A fact given `; name <word>` is called by `@word` where a belief or a cause would otherwise copy
it letter for letter: `ivo learns @smuggling ; from bram`, `; because @smuggling`.

## Open questions: holes

```canon
@night
  hole in(tobiah) ; by solver consistent ; candidates [Inn, Stable]
  hole thief(box) ; by ruling author ; candidates [tobiah, hale]
```

A hole is a slot the author has not decided yet, written in Stave's own form, `pred(subject)`,
with who may decide it and the values it may take. It lands nothing: `declare` skips it, and only
a reader given `--sources` sees it. Until it is filled, every question reading it is open and
names it. `solve --question forced` says which value each `by solver` hole must take for the world
to stay clean, as the fill line to write: `fill in(tobiah) = Inn ; by solver consistent`; a hole
the author decides is filled as `fill thief(box) = hale ; by ruling author`, once they say so.

## Common build findings

- `law <name> breaks at <moment>`: the arithmetic and how far it falls short, with the lines it
  rests on (the road and the moments); change a time, a route or a fact.
- `[unknown]`, `[otherwise]` in plot: a character acts on what they do not know or believe
  otherwise there; add the learning, or it is a hole in the story.
- `[unprepared]`, `[unfired]`: telling-order lints, a scene leaning on what the reader has not
  been told, a plant never paid off. They are lints: the author may want them.
- `unread`: a line the compiler could not read; its message says what it expected.
- `has no order against`, in story order: two moments nothing orders, so story order sets them
  by name; add the `after` that says which comes first.

## What build does not catch

A predicate no line declares is taken as a new one, so a misspelt predicate
(`mara.looks` against a declared `look`) splits one thing in two without a finding. Two subject
names a letter or two apart (`margot`, `margit`) are asked about under `names that may be one`,
with the `same` line that joins them if they are one; two people may differ by a letter, so it is
never counted against the world. Spell names exactly as declared, and after each declare read the
subject and predicate lists `overview` prints for strays.
