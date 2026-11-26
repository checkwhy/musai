# Stave conformance cases

Each `.case` file holds cases in the format `SPEC.md` §14 gives. A case is self-contained: the
vocabularies it needs are in it, except `musai.kernel@1` (`../packages/packs/packs/kernel.stave`), `musai.prose@1`
(`../packages/packs/packs/prose.stave`) and, for a document ending in `.canon`, `musai.world@1`
(`../packages/packs/packs/world.stave`), which every case may use.

A case calling a function its vocabulary declares needs that function. The kernel's built-ins are
specified in `kernel.stave`; the world pack's (`shortest-route`, `whole-years`, `date-of`) are
specified beside their declarations in `world.stave`, and the prose pack's (`measure`, `units`,
`matches`, `first`, `capture`, `whole`, `place-of`, with its pattern dialect) in `prose.stave`. No
case here calls any other module's function, so a second implementation passes them with nothing of
musai's but these files.

| File | What it pins |
| --- | --- |
| `lex.case` | comments, quoting, tabs, continued lines, and a form's free text that never continues |
| `types.case` | every level-one finding a canon file can draw, with its edit, and part names kinds share |
| `persistence.case` | inertial, pointwise, fixed and once; `one`, `many` and `sum`; `until`; contests on a DAG; scopes; order tests between coordinates |
| `contexts.case` | override by slot, `many` values a fork adds, holes a fork inherits, live bases, two bases contesting, `unsay`, minds along their own clocks, knowing a value, self-knowledge, learnings with a source, lies per listener, faces and relations, inherited minds, witnesses, personal contexts, what a sealed context shows, a learning superseding a stated belief, knowing an open slot, a belief a learning may contest |
| `values.case` | the connectives, open worlds, the decisive-operand rule for stale, ranked sources, keyed slots and voices |
| `recursion.case` | the well-founded semantics, and musai's status as the grounded labelling |
| `holes.case` | open holes, holes nobody fills, seeded draws and the candidates they pin, where a proposal lands, undeclared fillers |
| `queries.case` | findings against possible findings, a variable written twice, holes a finding ranges over, `-> *`, the scene brief |
| `ask.case` | a question's rows and the lines each rests on, persisting statements included, what a closed question read, holes and contests left unsettled, a question naming nothing declared |
| `metric.case` | spans as intervals, and a law that may or may not break |
| `solver.case` | `consistent`, `conflict`, `can-learn`, `when`, `menu`, `forced`, an outside witness, and budgets counted in steps |
| `canonical.case` | the canonical text, and that comments and line moves change no record |
| `prose.case` | rules as data from a pack or a person, file columns through masking, accepted findings, exceptions, sentences, judgments keyed by text, Unicode words |
| `forms.case` | phrases, core words that reach forms, the most specific form, ties, a pack from another domain with sentences of its own, unread lines |
| `migration.case` | reading through a migration, with its edits |
| `incremental.case` | the queries an edit touches |

The vocabularies' own `example` blocks (`../packages/packs/packs/*.stave`) are cases too, run on every build of
their vocabulary.

Every case here was checked by hand against the specification; none has run yet, since no
implementation exists. The first run is part of building the language, and a case found wrong
then is fixed together with the sentence of `SPEC.md` that misled it.
