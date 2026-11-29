# Stave: the language musai's kernel and packs share

Draft for review, 2026-11-24. This document is normative: MUST, MUST NOT and MAY carry their RFC
2119 meaning, and every MUST is pinned by at least one case under `conformance/`. A second
implementation that passes every case and keeps every MUST is a conforming implementation.

Stave is named for the five lines music is written on: each line a coordinate, every note placed
on them. The name is a placeholder the author may change; nothing depends on it.

## 0. What Stave is

Stave is a declarative language. A document in it declares things, says what holds of them under
which conditions, in which context, and asks named questions over what it said. It has no loops
and no assignment. Recursion is allowed where its result is drawn from a finite set, so every
expression the language itself evaluates finishes; what it cannot express is a pure function the
language declares with its types and calls under a step budget.

It rests on four constructs, and everything else in this document is built from them:

1. A **statement** holds under **conditions**: coordinates in ordered **dimensions**.
2. A **context** is a set of statements held by a party, based on other contexts and overriding
   parts of them.
3. A **query** is a named question over statements and contexts. A **finding**, a **view**, an
   **opening** and a **brief** are queries with a declared use.
4. A **hole** is a value nobody has decided yet, with what may decide it, and every **fill**
   records who or what filled it.

Every expression evaluates to one of four values: **holds**, **fails**, **open**, or **stale**,
each with a reason (§9).

The kernel owns the four constructs, the type checker, the evaluator and the solver, and declares
its own vocabulary in Stave (`packages/stave/kernel.stave`). A pack is a **vocabulary**: a Stave document
declaring things, predicates, queries, forms and examples, plus the pure functions it needs, which
a module contributes as today. A pack written only in Stave needs no host and no sandbox, since it
performs nothing.

### 0.1 Where this leaves what musai has

| musai today | In Stave |
| --- | --- |
| A claim: type, slot, conditions, rendering | A statement of a declared predicate; its slot is the predicate's key plus its context and its point conditions (§5.3) |
| Dimensions, five types, scopes and their algebra | Unchanged algebra, declared in Stave; each dimension also declares **persistence** (§5.2) |
| A world, a what-if, a proposal, a plans world, a mind, a lie, a seal, a release | Contexts of declared context kinds (§6) |
| A world's readers, `build`'s checks, the story checks, `doctor` rows | Queries: views and findings (§7) |
| An open claim, a check awaiting its run, a judgment awaiting a ruling | A hole with its fillers (§8) |
| Status by grounded argumentation | The kernel's status query, written in Stave and evaluated under the well-founded semantics, which is the grounded semantics (§9.3, `packages/stave/kernel.stave`) |
| Staleness by verifying traces | A pinned value whose read-set moved (§9.4) |
| The canon language of `musai.world` | The world pack's **forms**: its surface grammar, held as data (§11) |
| Text checks written as code, a lesson's banned trailer | Rules of the prose pack: statements its findings check, so a rule needs no code (`packages/packs/packs/prose.stave`) |
| A module's contribution points and `fillPoint` | Unchanged for pure functions; a pack's queries reach another pack's declarations by name, with no point needed (§10.4) |

## 1. Documents and lexical structure

### 1.1 Text

A document is UTF-8 text. CR LF and lone CR are read as LF before anything else. A byte order mark
is ignored. In a Markdown document (`.md`), only the lines inside fences opened by `` ```stave ``
or `` ```canon `` are read; every other line is prose the language never sees, and line
numbers stay those of the whole file.

### 1.2 Lines, blocks and comments

Stave is line-oriented. A **line** holds one item. A line whose first non-blank character is `#`,
or the rest of a line from a `#` that follows whitespace and stands outside quotes, is a comment.
A blank line ends nothing and means nothing.

A **block** is a header line followed by the lines indented deeper than it, up to the next line
indented as deep or less. Indentation is counted in code points of leading spaces; a tab is
refused as indentation: the line is not read, and draws `lex/tab-indent` with the edit that
replaces each leading tab by two spaces. A block's lines are its **children**, and a header's
slots are visible to its children (§11.2).

A core item (a line beginning with a reserved word, §11.2) continues onto the next when it ends
inside an open `(`, `[` or `{`, or with `\`, and when the next line is indented deeper than it and
begins with what cannot begin an item: `;`, `->`, `and`, `or`, `then`, `[` or `{`. So a long
`where` body goes on with `and …`, a declaration's attributes with `; …` and a form's pattern with
`[ … ]`. A core item still open at the end of its block is `lex/unclosed` at its first line. A line
a form reads continues only with a trailing `\`: a stray `(` in its free text is text, and never
swallows the next line. The joined line keeps the line number of its first line.

### 1.3 Tokens

- **name**: a run of letters, digits, `_`, `-` and `'`, starting with a letter, a digit or `_`.
  Letters and digits are Unicode `L` and `N`. Names compare by code point after NFC.
- **qualified name**: names joined by `.`, as `musai.world`, and a vocabulary reference adds
  `@<integer>`, as `musai.world@1`.
- **quoted**: `"` up to the next unescaped `"`, with `\"`, `\\` and `\n` (LF) as the only escapes. A
  quoted token is a name or a text, whichever its position takes. Quoting never changes a value:
  `"Docks"` and `Docks` are one name.
- **words**: in an expression, the bare words after `=` or `!=` up to a keyword, a relation, an
  infix predicate or a path are one text, as `cass.looks = a fisherman` compares with `"a fisherman"`.
- **pattern**: `/` up to the next `/` not preceded by `\`, read only where a position takes a
  pattern; its text between the slashes is kept as written, `\/` standing for `/`. A pattern is
  a value of type `pattern`, whose dialect the vocabulary that reads it specifies (the prose
  pack's is in `packages/packs/packs/prose.stave`). Elsewhere `/` is punctuation.
- **number**: `-?[0-9]+(\.[0-9]+)?`. A number is exact and is kept as the string written, never
  as a double (§12.2).
- **duration**: one or more `<integer><unit>` with units `min`, `h`, `d`, `w`, `y`, joined without
  space, as `1d6h`; a range is two durations joined by `..`, as `5d..9d`.
- **date**: ISO 8601 calendar forms `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `YYYY-MM-DDThh:mm`, with an
  optional offset, and the yearless forms `--MM`, `--MM-DD`.
- **variable**: `?` and a name, as `?w`.
- **punctuation**: `( ) [ ] { } , : ; = . @ + - < > ! |` and the two-character `!=`, `<=`, `>=`,
  `->`, `=>`, `..`, `:=`.

`;` opens a line's **attributes**: the rest of the line, split on `;` outside quotes, each part a
`key value` pair whose key is a name. A key appears once per line (`lex/attribute-twice`).

### 1.4 Reserved words

The core reserves: `vocabulary uses dimension kind part state predicate function derive query
finding view opening brief claim context hole fill filler form example expect
migration operation token table channel unsay pin pinned same rank binds unless in at under over
nothing and or not when then for every some no where count sum min max of is has believes knows
stated held join true false any`. A reserved word is a name wherever a position takes a name and the word
cannot start an item there, so `in` remains a predicate name in the world pack (§11.3).

## 2. Vocabularies

### 2.1 Declaring one

A vocabulary document opens with

```stave
vocabulary musai.world@1
uses musai.kernel@1
```

The version is a positive integer. A vocabulary may also state facts, as a table of ranks: they
belong to the context `vocabulary(<name>)`, which every context reads as its last base. A
vocabulary's declarations are everything its documents
declare. `uses` names the vocabularies whose declarations it may name; names resolve in the
vocabulary itself first, then in each used vocabulary in the order `uses` lists them, and a name
two used vocabularies declare alike must be qualified (`type/ambiguous-name`), as
`musai.world.in`.

### 2.2 A document names its vocabularies

Every non-vocabulary document is written against vocabulary versions it names, on its first item:

```stave
uses musai.world@1
```

A world-pack document may instead name them once for its world, on its `world` line (§11.3);
every file of that world inherits them. A document naming none is read against the newest
installed version of the vocabulary its file kind implies (`.canon` implies `musai.world`), and
draws the finding `type/unversioned` with a suggested edit inserting the `uses` it was read
against.

A document may declare predicates, kinds, derives and findings of its own, as a canon file
declares its predicates and its rules. They form a vocabulary local to the documents that share
the document's world (or, outside a world, to the document), using the vocabularies it names.

A document written against an older version than the one installed is migrated as it is read
(§13), and draws `type/migrated` with the edit that would bring its text forward.

## 3. Declarations

### 3.1 Dimensions

```stave
dimension story-time: dag of moment ; persistence inertial ; metric duration ; expansions within
dimension telling: ordered ; order segments ; persistence inertial
dimension version: dag ; order semver ; persistence pointwise
dimension platform: hierarchical ; persistence pointwise
dimension date: ordered ; order iso-date ; persistence pointwise
```

A dimension has a **type** from the kernel's five: `ordered`, `dag`, `hierarchical`, `interval`,
`identity`. Its **order** comes from a closed list the kernel implements (`lexicographic`,
`numeric`, `semver`, `iso-date`, `segments`), since an order is code. `of <kind>` makes the
dimension's coordinates the things of a kind, declared by statements (a moment is declared by the
`moment` form; its `after`, `within`, `on`, `gap` and `lasts` are statements about it), so a
coordinate no statement declares is a type finding. `metric duration` gives the dimension
distances (§9.6). `expansions within` lets a coarse coordinate stand for the span of the
coordinates within it, as the kernel's expansions do. **Persistence** is §5.2. `default <point>` names the
coordinate a read that names none in the dimension is asked at, as the world pack's `face` is read
`private`, what is so, unless a query asks for `public`; a statement with no condition in it still
holds at every coordinate.

`context` is a dimension the kernel declares for itself: every statement has exactly one context,
and the context is part of every slot.

### 3.2 Kinds, parts and states

```stave
kind thing
kind party is thing
kind secret is thing
  part covers: many statement-ref
  part keeper: many party ; over story-time
  state kept
  state leaked when some k: leaked-to(this, k)
```

A **kind** is a sort of thing, with single inheritance (`is`). A thing is named by a name; its
kind is declared by the form or statement that introduces it, or is an **open kind** (§3.8)
when it is introduced by use alone: the kind its first use expects, if that kind is open, or else
the one open kind below it (two would be `type/ambiguous-name`).

A **part** is a predicate whose first parameter is the thing: `part keeper: many party` declares
`keeper(this: secret) -> party` with cardinality `many`. A part takes the same attributes a
predicate does (§3.3). Kinds of one vocabulary may declare parts of one name, as a ban and a
requirement each have a `pattern`, when the value type and properties agree: it is one predicate
whose first parameter takes a thing of any of those kinds, and a statement of it on a thing of
none of them is `type/wrong-kind`. Parts that differ are `type/redeclared`. Predicates, kinds and
value types are separate names, so a part named `pattern` of type `pattern` is one part.

A **state** is a named, derived condition of a thing: `state leaked when <expr>` is shorthand for
`derive leaked(this: secret) when <expr>`. A state with no `when` is set by a statement, as
`haul.given-up`. States listed under one kind with `from` form a life cycle, and a statement that
moves a thing between states no `from` connects is `type/no-transition`.

### 3.3 Predicates

```stave
predicate in(subject: thing) -> text ; one ; over story-time ; persistence inertial ; change free
predicate coin(subject: thing) -> number ; sum ; over story-time
predicate born(subject: thing) -> date ; one ; persistence fixed
predicate reproduces(fault: fault) -> bool ; one ; over version, platform ; settled by run
```

A predicate has typed **parameters** (its key), a **value type** after `->` (a predicate with no
`->` is a flag: its value type is `bool` and a bare statement of it says `true`), and these
properties:

- **cardinality**: `one` (one value per slot; two different values contest it), `many` (every
  stated value holds at once) or `sum` (a running total of exact amounts). Default `one`.
- **over**: the dimensions its statements may carry conditions in. A condition in a dimension not
  listed is `type/undeclared-dimension`. Default: none, so a statement holds everywhere.
- **persistence**: overrides the dimension's own for this predicate: `inertial`, `pointwise`,
  `fixed` or `once` (§5.2).
- **change**: `free` or `caused`. A `caused` predicate's change of value along an inertial
  dimension asks for a cause, and the world pack's `uncaused` finding reads it. Default `free`.
- **assume**: `closed` (default) or `open`. Under `closed`, a slot no statement fills fails;
  under `open`, it is open, and a `sum` slot is open with the total of what is stated, since an
  unstated amount may yet be added. Nothing unstated is unknown unless declared so: an unknown that
  matters is a hole (§8) or an open predicate, as one whose source has not been read through.
- **covered**: of an open predicate, the spans of a dimension its source has been read through
  for it, each `a..b` (the points from `a` to `b`) or one point, comma-separated. At a point in a
  span with no point outside every span before it, a slot of the predicate reads as under
  `closed`, since an inertial or summed value there may rest on a statement at any earlier point;
  elsewhere it is open. A reader that reads a text in order covers each passage as it goes.
- **settled by**: the fillers that may decide a statement's truth when it is asserted as a claim
  whose truth is not yet known (§8.3).
- **infix**: a two-parameter flag may be declared `infix`, and is then written `a with b` as well
  as `with(a, b)`.
- **means**: a sentence for a person.

A value type is a kind, `text`, `number`, `bool`, `date`, `duration`, `pattern`, `span`, or a
dimension's coordinate. A **span** is a place in a text: `file`, `line`, `from`, `end-line` and `to`
(columns 1-based, `to` exclusive, on `end-line`), and the `text` it covers, each read by dot, as
`s.line`. Spans of one file compare by `before` (one ends at or before the other starts) and
`within`. A span of an excerpt with no file (§12.4) names the excerpt in `file`. A pattern that does
not parse in its dialect is `type/bad-pattern` at its column, so a malformed rule is found when it
is written, not when it first runs.

The world pack's six predicate kinds are named combinations of these properties (§11.3); the
kernel knows no kinds of predicate beyond the properties.

### 3.4 Functions

```stave
function shortest-route(law: law, from: text, to: text) -> duration ; by musai.world/route ; steps 10000
```

A function may return `many <type>`, a finite set its caller ranges over, and its result may be
a tuple, `-> many (line: number, from: number, to: number)`, which a caller reads by `has` with a
tuple of variables: `units(p, "sentence", a) has (i, prev, spot)` holds for each member and binds
each variable to its column. A name in the tuple that nothing has bound is bound there,
existentially over the rest of the body unless it is a result column; one already bound must
match; `_` matches anything and binds nothing. A parameter typed `many <type>` takes a finite set,
written as a set term `{t for x in S where e}` or a `many` call; the kernel passes it sorted by
canonical text. A query called by name with its parameters is a `many` call too, whose members are
its result tuples, or its values when it has one column, so `scene-brief(s1) has (cass, trade, v,
stance, b)` reads a brief's rows.
A parameter of a kind below `excerpt` passes the excerpt's `body`, `file-of` and `first-line`, so a
function over one returns spans in the file's own lines and columns. The kernel's own
functions, listed in `packages/stave/kernel.stave` (text tests such as `contains`, `starts-with` and
`has-segment`, and the scope comparisons), are specified there with their results, so
conformance cases may call them; every other function is a module's.

A **function** is computed by a module contribution the kernel calls with ground arguments. It is
pure: the same arguments give the same result, and the kernel memoises it by its contribution's
version and its arguments. `steps` bounds it: the host counts steps as the contribution reports
them, and a call that exceeds its bound evaluates open, reason `budget` (§9.2). A function's
result type is checked when it returns (`type/function-result`). A function returning a thing of
a declared kind, a coordinate or `bool` may appear in a recursive derivation; any other may not
(§9.5).

An **operation** is declared the same way, `operation <name>(<params>) -> <type> ; by <id> ;
effect write|performs|irreversible`, and is never called by an expression: it is what the kernel
runs when a verb asks for it. Effects stay outside the language; its declaration is
inside it, so an operation's inputs are typed and its authority is the kernel's matrix.

### 3.5 Derived predicates

```stave
derive reaches(a: moment, b: moment) when b.after has a
derive reaches(a: moment, b: moment) when some m: reaches(a, m) and b.after has m
```

A **derive** defines a predicate by a body expression (§7). Several derives of one name are its
union. A derived predicate is evaluated, never stated: a statement of one is
`type/stated-derived`.

### 3.6 Names, ranks and restatements

`same <alias> = <name>` makes two names of things one thing, and `same predicate <alias> = <name>`
two predicate names one predicate. `rank from: author, picture, turn` orders the kinds of source a
statement's `from` names (§5.5).

A document may restate a predicate a vocabulary in scope declares, as a canon file restates
`predicate in moves`; a restatement with the same properties is the declaration again, and one
with other properties is `type/redeclared`. A document that declares a predicate with parameters
other than those of a vocabulary's predicate, part or derive of that name declares its own: the
documents read theirs and the vocabularies theirs, so an author's `predicate pov(x: thing)`
shadows a pack's `pov` part and neither loses a statement.

Every declaration is also a set of facts in its vocabulary's context, so a query reads a
predicate's properties as it reads anything else: `cardinality(p)`, `persistence(p, d)`,
`change(p)`, `value-type(p)` and `means(p)`, each with `p` a predicate name.

### 3.7 Token classes

A vocabulary may name a token class for its forms (§11.2), a pattern its slots may take:

```stave
token gap-term: {moment: name} ["+" {wait: duration}]
```

A slot of that class exposes its sub-slots by dot, as `{a.moment}`.

`join <function>` names the function, of one `many` parameter, that reads a subject written as
names joined by `+`: wherever a vocabulary using it reads a subject (a form's phrase or ref, an
expression, a reference), `tom+ana` is `relation-of([tom, ana])`, so every spelling of a relation
names one thing.

### 3.8 Open kinds

A vocabulary may name kinds **open**: `kind subject ; open`. A name used where a thing is
expected and declared by no statement or form is a thing of an open kind. Every other kind is
closed: using an undeclared name where a thing of a closed kind is expected is
`type/undeclared-thing`, with a suggested edit to the nearest declared name (§12.4) when there is
one. The lint `type/near-name` names two things of an open kind whose names differ by case only or
by one edit, and both used once or twice, since that is how a misspelt subject looks.

## 4. Expressions

### 4.1 Grammar

```
expr      := quant | expr "or" expr | expr "and" expr | "not" expr
           | "when" expr "then" expr | modal | test | "(" expr ")" | "true" | "false"
quant     := ("for every" | "some" | "no") binder ("," binder)* ["where" expr] ":" expr
binder    := var "in" set | var ":" type
modal     := "in" ctx ":" expr | expr "at" coords | expr "held" "at" point | party "believes" expr
           | party "knows" expr | "stated" test
test      := term [rel term] | term "has" term
rel       := "=" | "!=" | "<" | "<=" | ">" | ">=" | "before" | "after" | "within"
term      := var | literal | path | call | agg | "?" name | "this" | "(" term ("," term)+ ")"
path      := term "." name            -- s.p is p(s)
call      := name "(" [arg ("," arg)*] ")"
agg       := ("count" | "sum" | "min" | "max") setterm
setterm   := "{" term "for" binder ("," binder)* ["where" expr] "}"
set       := kind | path | call | setterm | "[" term ("," term)* "]" | coords-range
coords    := dim ":" point ("," dim ":" point)*
ctx       := name | call
```

`and` binds tighter than `or`; `not` tighter than `and`; quantifiers and `when … then` extend as far
right as they can. `s.p` and `p(s)` are one term. Inside a `says` template, `value-of(e)` and
`reason-of(e)` render an expression's value and reason as text; they are not terms elsewhere. A test
with no relation tests a `bool` term for `true`, or, for a predicate of another value type, that its
slot is filled.

### 4.2 Variables

A variable is bound by a parameter, a binder, or, written `?x`, by its first occurrence in a body: a
`?x` is existential inside a `derive` and becomes a column of the result in a query, and a query
declared `-> *` takes its `?` variables as its result columns, in the order they first occur. Every
variable of a `derive` head or a query's result MUST occur in a positive test over a finite set: a
stated or derived predicate, a part, a kind, a list, a coordinate range, or an order along a
dimension (`a < b`, `a before b`), or be equated to an aggregate, a function call or a part of
variables already safe (`type/unsafe`); a result column's declared kind does not make it safe, while
a `derive` parameter written with a kind ranges over that kind and is safe. A context's derives are
checked alike, their head bound by the body or the context's parameters, and a set's own binders
range inside it, so a variable equated to an aggregate over them is safe. A `binder` with a type
(`x: party`) ranges over the things of that kind any statement or hole the build reads names, one
with neither a type nor a set (`some f: …`) is bound by its body as a `?` variable is, and is safe
only where a positive test there binds it, and a variable in a coordinate position (`at day: ?d`)
ranges over the coordinates the statements in scope name in that dimension; both are safe.

A statement saying a thing is of a kind is written `x is <kind>`; it is how a form declares the
thing it introduces, and `x is <kind>` is also a test.

`e is holds` (and `is fails`, `is open`, `is stale`) tests the value of `e` and is itself holds
or fails, never open. It is not monotone, so it is stratified as an aggregate is (§9.5): nothing
it reads may depend on it.

Three terms name what the expression is about rather than a value: `this`, the thing a part,
state or context derive belongs to; `here`, the context the query is asked in; and `ref(s, p)` or
`ref(s, p, v)`, a **statement reference** to slot `p(s)`, with or without a value. A statement
reference has the parts `subject`, `predicate`, `value` and `believer` (the `k` of `k: s.p = v`),
and used as a test it holds when the statement it refers to holds: `k knows f` with `f` a
reference is `k knows s.p = v`.

### 4.3 Modal terms

- `in c: e` evaluates `e` in context `c`. Without it, an expression evaluates in the context its
  query was asked in.
- `e at d: p` evaluates `e` at coordinate `p` of dimension `d`; coordinates not named are those the
  expression is asked at. A coordinate in a dimension a predicate is not `over` does not restrict
  what it reads.
- `k believes e` is `in M(k, here): e`, where `M` is the mind kind (§6.1) whose holder parameter
  takes `k`'s kind; with none it is `type/undeclared-predicate`, and with two `type/ambiguous-name`.
  A mind has its own **clock**, the dimension it learns along: an `at` on that dimension outside
  `believes` names the point the belief is **held** at, and the point it is **about** in that
  dimension, unless `e` names one itself: `k believes (e at story-time: a) at story-time: t` asks
  what `k`, at `t`, holds true of `a`. `e held at p` sets the held point for every mind `e` reads,
  apart from what it is about: `says(belief(j, c), s, q, v) at story-time: a held at m` is what `j`,
  at `m`, held true of `a`.
- `k knows e` is `e and k believes e`. When `e` is a reference to a slot that names no value
  (`k knows s.p`), it is `some v: says(here, s, p, v) and k believes s.p = v`: knowing a slot is
  believing the value that holds, and a party who believes another value there does not know it.
- `stated t` holds when a statement, not a derivation, fills the slot `t` tests.

## 5. Statements and conditions

### 5.1 A statement

```stave
in canon(harbour)
  at story-time: arrival
    in(mara) = Docks
    rank(mara) = mate ; until night
    traits(mara) = "laughs at funerals"
```

A **statement** is a predicate, ground arguments, a value, conditions, a context and attributes.
In core syntax it is `p(args) [= value]` under the defaults its enclosing `in` and `at` blocks
give, and `under <dim>: <scope>, …` after the value overrides them for that line. A scope is
written `from v`, `until v`, `v .. w`, `[v, w, …]`, `except <scope>` or `any`; a bare coordinate
is a point. `until v` holds at every coordinate that is not at or after `v`, so it holds at
one the order leaves unrelated to `v`. Attributes a statement
may carry are the kernel's (`until`, `voice`, `from`, `note`, `because`, `name`) and those its
predicate declares; any other is `type/undeclared-attribute`.

A **statement's value** must have the predicate's value type (`type/wrong-kind`, naming the kind
expected and the kind read). An argument naming a thing of a closed kind must name a declared one
(§3.8).

### 5.2 Persistence

Each dimension a statement carries a condition in decides where along it the statement applies.
For a statement `s` at point `c` of dimension `D` with partial order `≤`, and a coordinate `x`:

- **pointwise**: `s` applies at `x` iff `x = c`, or `c` is a scope that contains `x` (the kernel's
  algebra, unchanged: point, from, until, range, set, except, any; a hierarchical scope contains
  what is below it).
- **inertial**: `s` applies at `x` iff `c ≤ x`, and no `until u` with `u ≤ x`, and `s` is not
  **superseded** at `x`. For `one`, `s` is superseded at `x` by a statement `s'` of the same slot
  key (§5.3), with the same points in every other dimension, and with `c < c' ≤ x`. For `many`, `s`
  is superseded only by its own `until` or a retraction of its value. For `sum`, nothing supersedes:
  the value at `x` is the sum of every amount whose coordinate is `≤ x`.
- **fixed**: `s` applies at every coordinate of `D`, wherever it is stated.
- **once**: `s` is a flag; it applies from `c` on and nothing undoes it. A statement of it as
  `false` at `c' > c` is `type/once-undone`.

`until u` is exclusive: the statement no longer applies at `u`. An `until` ends a value and does not
bring back the one it superseded: past it, the slot is empty until something else is said. A
coordinate with steps (`dawn/2`) is after the step before it, and every coordinate after `dawn` is
after its last step.

Along a DAG, two statements of one `one` slot whose coordinates are incomparable, both applying at
`x`, contest the slot at `x` when their values differ (§5.4).

A read that names no coordinate of `D`, where `D` gives no `default`, is read past every coordinate
of `D` when `D` is inertial or once: a statement applies there iff its scope is a point, a `from`
or `any` (or an `except` of one that is not), it carries no `until`, and no later statement of its
slot supersedes it, so `colour(box)` asks what the slot holds in the end. Along a pointwise or fixed
`D`, every statement applies, and two values of one `one` slot contest it.

### 5.3 Slots

A statement's **slot key** is its predicate, its arguments and its context; for `many`, its value
too, or for a keyed `many` its key instead (§5.5); for `sum`, its `note`. Its **slot** is its slot
key and its point conditions, one per dimension it carries a point in; a scope is never part of a
slot, since a slot computed from a span would put one statement in many places at once. The kernel
computes the slot, and two statements with one slot and one source are one statement. A slot is the
identity the kernel's records already use (§12.1): Stave changes how a slot is declared, never how
it is computed.

### 5.4 The value of a slot

The **value** of slot `k` in context `C` at coordinates `x` is computed over the statements
visible in `C` (§6.2) that apply at `x`:

- `one`: if none apply, the slot is empty (fails under `closed`, open under `open`). If all that
  apply agree, that value. If two that apply differ and are not ordered by a **rank** (§5.5), the
  slot is **contested**: every test of it is open, reason `contested`, naming each statement.
- `many`: the set of values that apply.
- `sum`: the exact sum, as a decimal string; a sum over an empty set is `0`.

A term reading an empty slot has no value: the test, comparison or call it stands in fails when
the predicate is `closed`, and is open when it is `open`.

A test `s.p = v` on a `many` slot holds when `v` is among its values; `s.p has v` is the same
test, written to read plainly.

### 5.5 Voices, sources and rank

A statement's `voice` names the party in the context who says it; with none, the context's holder
says it. Two voices differing in one `one` slot contest it; a later statement in the same voice
supersedes the earlier, while another voice's later word stands beside it, contested, since a
disagreement filed as a change would hide itself. The holder's own later word, a statement with no
`voice`, supersedes every earlier one: a narrator settles what a party said before.

`from <source>` names where the author's material says it. The kinds of source are declared, not
listed by the kernel: each is a thing of the kernel's open kind `source-kind`, as the world pack
declares `author`, `picture` and `turn` and a world adds `block` (pasted text) or `answer` (a
model's reply), and a `rank from:` declaration orders those it names: where two statements contest a
slot, each `from` a ranked source, the higher wins and the other is **overruled** (a view lists it).
Rank decides a slot that holds one value: a `one` slot, or a slot of a `many` predicate declared `;
keyed by <name>: <type>`, whose values each carry a key (`; key <value>`), as `looks` keyed by
aspect, so `looks` of one aspect holds one value and two sources contest it there. Within one kind,
the later date or the higher number wins (`from turn 12` over `from turn 9`), and one with neither
ranks below both. Rank orders pairs: a statement stands unless one of another value outranks it,
so a statement from a source the rank does not name contests what stands and leaves the rest
overruled; statements the rank does not order stay contested. The kernel's weight (receipt over
citation over a person's judgment over an agent's) is the same mechanism with the kernel's own
ranks (`packages/stave/kernel.stave`).

## 6. Contexts

### 6.1 Declaring a context kind

```stave
context canon(w: world) ; held by world-owner(w)
context fork(w: world) over world-context(base(w)) ; held by world-author(w)
context belief(k: subject, c: context) over belief(k, bases(c)) ; held by k ; mind along story-time
context lie(l: lie, c: context) ; held by teller(l)
context draft(d: draft) over canon(world(d)) ; held by writer(d) ; sealed from world-author(world(d))
context release(r: thing) of snapshot-of(r) ; read by audience(r)
```

A **context** is a set of statements held by a party. A context kind is declared with parameters; a
context is a kind applied to arguments, as `belief(tom, harbour)`. A kind applied in an `over` to a
list where it takes one argument names one context per member, so `over belief(k, bases(c))` bases a
mind in a what-if on the same mind in each of its bases. `over` names its **bases**, an expression
evaluating to a list of contexts; `over nothing`, or no `over`, makes it **sparse**: it holds only
its own statements. `; mind` marks the kind whose contexts are what a party believes, which
`believes` and `knows` read (§4.3), and `along <dimension>` names its clock: story time for a
character, the telling for the reader, dates for a person. Any number of mind kinds may be in scope,
one per kind of holder.

A statement in a mind context carries, apart from its own conditions, the point on the clock it is
**held** from, written `; held <point>` (a derived statement takes it from its head). Along the
clock every belief is inertial, whatever its predicate's persistence: held from `h`, it is held at
every clock point after `h` until a belief in the same slot held later supersedes it. Its own
conditions keep its predicate's persistence and say what it is about. So a belief about a `fixed`
predicate learned at `dusk` is about every moment and is held from `dusk` only: at `dawn` the party
does not hold it. Two beliefs held at once about different moments resolve by what they are
about, whichever was held first. A mind context read with `in` or `says` reads the same way: an `at` on its clock
names the point held and, unless the expression names another, the point it is about. `of
<snapshot>` makes a context a snapshot's fixed statements.

A context kind's `over`, `held by` and `sealed from` expressions are evaluated in the workspace
context, where the statements about worlds, forks and drafts themselves are made.

### 6.2 What a context holds

The statements **visible** in context `C` are:

```
visible(C) = own(C) ∪ { r ∈ visible(B) | B ∈ bases(C), slot(r) ∉ slots(own(C)), slot(r) ∉ retracted(C) }
```

where `own(C)` is the statements asserted in `C` and `retracted(C)` the slots `C` unsays, each
written `unsay <slot>` in core syntax, as `unsay colour(box) at step: p1`; an `unsay` inside an `at`
block takes the block's coordinates, as a statement there does, and one with none retracts the
slot at every coordinate. Since
slots carry their point conditions (§5.3), a fork's statement at `dusk` hides its base's at
`dusk` and nothing at `dawn`; persistence (§5.2) then resolves the visible statements along each
dimension, so a base statement at a later moment still supersedes a fork's earlier one.

A hole (§8) is a slot like any other: a context reads its bases' holes, filled or not, as it reads
their statements, and its own statement or `unsay` of the slot hides them.

With several bases, a statement two bases inherit from one origin counts once. Two bases holding
different statements in one `one` slot contest it, which is an assumption-based nogood.

A base is read **live**: a context sees what its bases hold now, at every head. A **snapshot** of
a context is its visible set at one head, named by the digest of that set's canonical text (§12);
a snapshot never moves.

`unsay <thing>` retracts every slot whose first argument is that thing, as a repository unsays a
personal rule it does not take.

A **personal** context, the kernel's `personal(p)`, holds what one principal brings to every
workspace: their own rules, their abbreviations, their accepted exceptions. It lives in that
principal's local store, never in a repository's records. A workspace's bases are stated in its
own documents as `bases(workspace(w)) = personal(p)`, read from its own statements alone so the
base cannot depend on itself. A repository is **open** to a person's rules when its workspace is
based on their personal context, **guarded** when it is based on it and unsays the rules that do
not bind there, and **closed** when it names no such base. A base a machine does not hold reads as
no statements, and `type/absent-base` (lint) says so once per build; so a clone of a repository
whose workspace names someone's personal context builds the same for everyone else, and nothing
of that context ever reaches the repository.

### 6.3 Reading statements generically, and derived statements

The kernel's predicate `says(c, s, p, v)` holds at coordinates `x` when, in context `c`, slot
`p(s)` has value `v` at `x` (for `many`, `v` is among its values). `p` is a predicate name taken
as a value, so a vocabulary reads any statement first-order, as a law over a predicate its author
named, or a belief copying a fact. `contested(c, s, p)` holds at `x` when that slot is contested
there by statements of one voice, `disputed(c, s, p)` when the values that contest it come from
more than one voice, and `overruled(s)` holds of a statement a rank overrules at its own
coordinates. Two more read the order a slot is stated in, so a vocabulary asks for consecutive
statements or unordered points without ranging over every pair: `next-stated(c, s, p, a, b)` holds
when slot `p(s)` is stated in `c` at `a` and at `b` along the one ordered dimension `p` is over,
`a` before `b` and stated at no point between; `unordered(a, b)` holds of two points of one
dimension that its order places neither way, and `joined(a, b)` of two points its steps join (its
`after`, `within` or waits), whatever values such as dates order them by.

A context kind may **derive** statements into its contexts:

```stave
context belief(k: subject, c: context) over belief(k, bases(c)) ; held by k ; mind along story-time
  derive says(this, ?s, ?p, ?v) at story-time: ?m ; held ?m
    when sees-slot(k, ?s, ?p, ?m) and says(c, ?s, ?p, ?v) at story-time: ?m
```

Each binding for which the body holds adds a **derived statement** to the context's own
statements, at the coordinates the head names, with the derivation as its source. A derived
`says` keeps only the conditions in dimensions its predicate is `over`, so a learning at a moment
makes a belief about a `fixed` predicate that holds at every moment it is about, and a mind's
`; held` gives the point it is held from. A derived
statement joins `own(C)` as a stated one does, and a stated statement with the same slot hides it.
Derived statements are part of the program §9.3 grounds, so a chain of contexts deriving from each
other (two characters each learning from the other at later moments) has a well-founded meaning.

### 6.4 Relations between a party and a context

The kernel declares four relations, each a predicate in `packages/stave/kernel.stave`:

- `holds(p, C)`: `p` is the party the context is the view of. A context kind's `held by` derives
  it.
- `reads(p, C)`: `p` may be shown what `C` holds. By default the holder and every party holding a
  context over `C`; a `sealed from q` removes `q`, and a release (§6.5) adds its audience. The
  evaluator evaluates every context; `reads` decides only what a party is **shown** (§9.7).
- `asserts(p, s)`: `p` put statement `s` in its context, by the attestation the kernel already
  mints for it.
- `signs(p, n)`: `p` signed snapshot `n`. A party signs a snapshot, never a context, since a
  context moves and a signature holds over bytes.

### 6.5 The contexts musai uses

Each of these is a context kind its pack declares; none is a special case in the kernel.

| Context | Kind | Bases | Held by |
| --- | --- | --- | --- |
| A world's canon | `canon(w)` | none | its keeper |
| A what-if | `fork(w)` | its bases, live | its author |
| A proposal waiting for a yes | `fork(w)` over canon; its adoption is a hole (§8) | canon, live | its writer |
| A model's proposed fill | `proposal(c, p)` (§8.2) | the context it proposes into | the performer |
| A character's beliefs | `belief(k, c)` | the same knower's beliefs in `c`'s bases, so a fork's minds inherit and override | the character |
| A lie told to an audience | `lie(l, c)` | none: it holds the lie's one statement | the teller |
| A plans world | `fork(w)` never pushed | canon | the owner |
| A draft sealed from its own author | `draft(d)`, `sealed from` the author | canon | the writer, a performer under a grant |
| An export released to an audience | `release(r)`: a snapshot | none | read by the audience |
| A case's workspace | `workspace(r)` | none | the workspace's principals |

A belief context is based on beliefs, not on the truth, since a character does not believe
everything that holds. A learning writes into it: `tom learns mara.rank` at `night` is the
derived statement `rank(mara) = v` in `belief(tom, c)` at `night`, where `v` is the value of
`mara.rank` in `c` at `night`. Because it is derived, an author's later correction to the fact
moves the belief with it; because it is placed at `night`, the story's later changes do not.

## 7. Queries

### 7.1 Named queries

```stave
query present(e: event) -> (p: party)
  where in(?p) = place(e) at story-time: happens(e)

finding leak(s: secret) -> (k: party, m: moment)
  where some f in s.covers: k knows f at story-time: m
    and not keeper(s) has k at story-time: m
    and no m2: m2 before m and k knows f at story-time: m2
  says "{s} reaches {k} at {m}"
  severity error
```

A **query** has parameters, a result tuple, and a `where` body. Its result is the set of result
tuples for which the body evaluates to holds, each with its value and reason, and, apart from them,
the tuples for which it evaluates open (§9.1). A query MUST be finite: every result column is a
safe variable (§4.2).

Four kinds of query carry a use:

- A **finding** is a query that must come back empty. Each tuple that holds is a finding, at the
  file and line of the statement its reason names first, with its `says` text, its `severity`
  (`error`, the default, `warning`, or `lint`, one the author may want), its `group`, which names
  the reader that reports it (a build reports the findings with none), and its `edit` (§12.4). A
  tuple that evaluates open is a **possible** finding, shown at the solver level (§10.3) and never
  at build.
  A finding's `severity` may be a term over its columns in braces, as `severity {severity(r)}`,
  when the rule it checks is data; a term with no value gives `error`. A finding **names its
  place** with `located <span>`, a term of type `span` over its columns, so a rule checked on a
  sentence lands on the sentence and not on the rule; with none, it is placed at the statement its
  reason names first. A finding declared `; level types` reads only statements and declarations
  and calls no function: it is evaluated on every build with the type findings and reported as
  `type/<name>`, as the prose pack reports a limit whose measure means nothing in its unit.
- A **view** is a query shown to a person: `says` renders each row, `order by` sorts them.
- An **opening** is a query offered as a possibility: its rows are what the world makes possible
  now, as an open want, a secret one step from leaking, or a hole with candidates (§8). An opening
  is asked like a view and ranked by its `weight` expression.
- A **brief** is a query compiled for one reader: the party asking for it, as a writer, evaluates
  it under their own `reads` (§6.4), and its body names whom it is about, as a scene brief reads
  its point-of-view character's beliefs by name; `for <party>` evaluates it under that party's
  `reads` instead, and `budget <bytes>` bounds its rendering. Its result is pinned when a performer
  is given it (§9.4), so a scene written from a brief reads stale when the brief would say
  something else.

### 7.2 Examples

```stave
example a-leak
  uses musai.world@1
  world sample
  ...
  expect finding leak(cargo, bram, dusk)
  expect no finding unmet
  expect cargo.keeper has nell at story-time: dusk is holds
```

An example accepts every fill its statements make, whatever the filler, since it pins evaluation and
not authority. Lines and columns an example's `expect` names are counted in the example's body, its
own indentation removed, from 1; a column range `from-to` is 1-based and excludes `to`. Statements
in an example belong to the example's own context, sparse, unless it names one with `in`. An
**example** is a document inside a vocabulary with the findings and values it must produce. `expect`
takes `finding <name>(<args>)`, `no finding <name>`, `<expr> is <value> [because <reason>]`,
`canonical` followed by an indented block of text, and `solver <question> is <value> within
<steps>`. A vocabulary's examples are its own conformance cases, run on every build of the
vocabulary, and a failing one is `type/example-failed` at the `expect` line.

### 7.3 Questions

A **question** is an expression asked once, outside any document, as `bram.in = ?p at
story-time: dusk`: the query `query ask() -> * where <expression>`, its `?` variables its columns,
asked in the home context. Its answer is holds when a row holds (or, with no columns, when the
expression does), open when only open rows remain, and fails otherwise. Each row comes with the
placed statements it **rests on**: every statement the slots its evaluation read hold there,
whether written at that coordinate or persisting from an earlier one, and each a function cited;
a closed question names them whatever its value, so a question that fails names what it read.
Apart from the rows, the answer lists each slot read that a hole, a contest or an `open`
assumption leaves **unsettled**, with its values and its hole's fillers, and the stated predicates
the question **reads**, through every derive and query it names, with those assumed open: what a
reader of the sources must read them for before an answer of absence can hold.

A question naming a predicate, function or query no vocabulary in scope declares, or with a
column no positive test binds (§4.2), is refused rather than answered empty, since a question
asked of a name the documents never use answers fails for every value. A question proves what it
asks, not what was meant by it: the surface that takes one from a person or a model shows the
expression back with its answer.

## 8. Holes

### 8.1 Declaring a hole

```stave
hole past(mara) ; by ruling author, draw from candidates, proposal crew writer
  ; candidates ["a deserter", "a widow", "an heir"]
hole adopted(w: world) ; by ruling world-owner(base(w))
```

A **hole** is a slot whose value nobody has decided yet. It names what may decide it, its
**fillers**, each one of:

- `ruling <party or role>`: a person, or a policy a person set, decides.
- `run <recipe>`: a run decides, through the parser the recipe names; this is a check.
- `solver <question>`: the solver decides (§10.3), filling only a value it found forced, or one it
  chose from a satisfying set when the hole says `; solver may choose`.
- `draw from <set>`: a seeded draw from the candidate set (§8.4).
- `proposal <crew or model>`: a performer proposes a value.

`; candidates <set>` names the values a draw, a solver or an opening ranges over, from a list or a
query. `; sealed from <party>` keeps the fill from that party's reads.

Until it is filled, every test reading the hole evaluates open, reason `hole`, naming the hole and
its fillers. This is how an open claim, a pending check and a judgment awaiting a ruling
all read: open, with what would close it.

A hole placed at a point of an inertial dimension takes its slot from that point as a statement
there would (§5.2): a `one` value persisting into it ends there, and the slot reads the hole, or its
fill, until the next statement of the slot.

A hole may name **no filler**, as `hole real(cass)`: a question its author keeps open on purpose.
It reads open for good, every fill of it is `type/undeclared-filler`, the solver assigns it
nothing, and nothing asks for it: a query over the holes still to fill passes it by.

A hole's arguments may include the kernel's `digest(t)` of a text, so its fill is keyed by
content: a fill made for one text is the fill for the same text wherever it stands, and an edit
to the text asks again. The prose pack's judgments are holes of this shape.

### 8.2 Filling one

```stave
fill past(mara) = "a widow" ; by draw seed 7
fill adopted(harbour-dusk) = yes ; by ruling ana
```

A fill's arguments may be ground terms, as `digest(body(p1))`; the kernel evaluates them when it
records the fill, and the fill holds their values, so it stays keyed by what they were. A draw may
leave the value to the draw, `fill past(mara) ; by draw seed 7`; a draw that names a value other
than the one it draws from the candidate set it pinned is `type/draw-mismatch`. A draw's fill
**pins** its candidate set: when the set is a query's answer and the answer moves, the fill reads
stale (§9.4), `S(v)`, and drawing again over the new set is a new fill. A **fill** is a statement
into the hole's slot whose source is its filler: the party, run, solver question, seed or performer,
minted as an attestation as every assertion is. A filler the hole does not list is
`type/undeclared-filler`, and so is a plain statement into the hole's own slot, which names no
filler; a statement in a context over the hole's hides it, as §6.2 says.

A filler's **authority** decides which context its fill lands in. A ruling, a run, a solver and a
draw land in the hole's own context, subject to the kernel's authority matrix. A **proposal** never
fills a hole in a context the proposer cannot assert in: it lands in the context `proposal(C, p)`,
the kernel's context kind over `C` held by the proposer `p`, and filling the hole in the original
takes the ruling that adopts the proposal. A model's proposal is therefore always a proposal and
never canon.

A hole filled twice by fillers of one authority is contested; a ruling retires another ruling as
the kernel's rulings already do, and a ruling over a run's fill is a set-aside.

### 8.3 Claims as holes

A vocabulary computes a filler with a `filler` declaration, two derived conditions naming when
the hole holds and when it fails; where neither or both is true, it is open:

```stave
filler status(s: statement)
  holds when supported(s) and not refuted(s)
  fails when refuted(s) and not supported(s)
```

A predicate declaring `settled by` makes each of its statements asserted as a **claim** a hole of
its own truth: `reproduces(f) at version: 6.4.1` asserted as a claim is open until its filler
fills it. A `settled by run` predicate is a check; any other is a judgment, settled by the
kernel's status query over arguments and rulings (§9.3).

### 8.4 Seeded draws

A draw from candidate set `S` with seed `n` fills the hole with the candidate at index

```
i = uint64_be(sha256(canonical-json({"hole": <hole slot>, "seed": "<n>"}))[0..8]) mod |S|
```

where `S` is sorted by the canonical text of each candidate (§12.2), `canonical-json` is RFC 8785,
and `<hole slot>` is the object `{"context": <the context's canonical text>, "predicate": <the
predicate's qualified name>, "arguments": [<each argument's canonical text>], "conditions":
{<dimension>: <the point's canonical text>, …}}`. The seed is a string. Two implementations draw the
same value for the same hole, candidates and seed. A draw `; sealed from author` is made and
recorded without the author being shown its value; the findings it causes are shown to the author as
counts (§9.7).

## 9. Evaluation

### 9.1 Four values

Every expression evaluates to **holds** (H), **fails** (F), **open** (O) or **stale** (S), and
every value carries a **reason**: the statements, fills, derivations and rules that decided it.

Open means the record does not decide it: a hole, a contest, a slot of a predicate assumed `open`, a budget run
out, or a cycle the well-founded semantics leaves undefined.

Stale is not a truth value of the current state. It is the value of a **pinned** expression, one
whose result was recorded at an earlier head (a check's receipt, an asserted claim, a brief a
scene was written from, a signed snapshot), when what that result read has since moved (§9.4). A
stale value carries the value it was pinned at, `S(v)`, and the reads that moved. An expression
over the current state, pinning nothing, is never stale.

### 9.2 Connectives

`and`, `or` and `not` are Kleene's strong three-valued connectives over H, F and O:

| `a` | `b` | `a and b` | `a or b` |
| --- | --- | --- | --- |
| H | H | H | H |
| H | F | F | H |
| H | O | O | H |
| F | F | F | F |
| F | O | F | O |
| O | O | O | O |

`not` exchanges H and F and keeps O. `when a then b` is `not a or b`. `for every x in S: e` is the
conjunction, over each candidate member `x` of `S`, of `when x ∈ S then e`; `some` is the
disjunction of `x ∈ S and e`; `no` is `not some`. A candidate member is one whose membership is H
or O, so a member whose membership is open makes `for every` open where its body fails, and
nothing more.

A stale operand is handled by the **decisive-operand rule**: evaluate the expression once with
each stale operand `S(v)` read as `v`, giving `r1`, and once with each read as O, giving `r2`. If
`r1 = r2`, the result is `r1`, fresh, since no stale operand decided it. Otherwise the result is
`S(r1)`, whose reason names the stale operands. So `F and S(H)` is F, fresh; `H and S(H)` is
`S(H)`.

A comparison or a function call with an open operand is open. An aggregate (`count`,
`sum`, `min`, `max`) over a set with an open candidate member is open. A function call that runs
out of steps is open, reason `budget`.

### 9.3 Recursion and negation: the well-founded semantics

Derived predicates may be recursive, and recursion may pass through `not`. Their meaning is the
**well-founded model** of the program (Van Gelder, Ross and Schlipf, 1991): the derives of every
vocabulary in scope, grounded over the finite set of things, coordinates and values the statements
name, with:

- each stated slot that holds a fact asserted as H;
- each slot that evaluates open (a hole, a contest, a slot assumed open, a budget) given the rule
  `a :- not a`, which makes it undefined and nothing else;
- every other ground atom false.

An atom true in the well-founded model is H, false is F, undefined is O, reason `cycle` where no
hole or contest underlies it. The well-founded model exists, is unique, and is computed in time
polynomial in the number of ground atoms by the alternating fixpoint; an implementation MAY use
any algorithm with the same result.

This is the kernel's status computation already: the grounded extension of an argumentation
framework is the well-founded model of the program `accepted(a) :- not out(a)`, `out(a) :-
attacks(b, a), accepted(b)` and its preference refinement, and `packages/stave/kernel.stave` writes
musai's status as that program. A cycle of attacks leaving every claim in it open is a cycle the
well-founded model leaves undefined.

### 9.4 Pins and staleness

When a result is **pinned** (a run's receipt fills a check, a party asserts a claim citing
evidence, a performer is given a brief, a party signs a snapshot), the kernel records the
result's value and its **read-set**: each slot the evaluation read, in each context, with the
digest of the canonical text of the statements visible in that slot at the coordinates read, as
the kernel's read-sets already record each key and the digest of the bytes consumed.

A document pins an expression itself with `pin <name>: <expr>`, and `pinned(<name>)` reads the
pin. A pin is minted once, when its line first lands, and re-pinned only when its line's text
changes; this is how an author records what a scene or a decision assumed.

At a later head, a pinned result is **stale** if any read-set entry's digest differs when
recomputed, and fresh otherwise. A stale pin reads `S(v)`, never `v` and never O: what it said is
kept, and that it may no longer hold is said beside it. Re-pinning (re-running the check,
re-asserting the scene) clears it.

### 9.5 Termination

Every expression Stave evaluates finishes, because:

1. Every variable is safe (§4.2), so every derive is grounded over the finite set of names,
   coordinates and values the statements and declarations hold.
2. Stave has no arithmetic: a value is computed only by a function or an aggregate. No derive
   whose body calls an aggregate, or a function returning a value outside that set, may depend
   on itself, directly or through other derives (`type/unbounded-recursion`): no recursion
   invents a value.
3. An aggregate never ranges over a predicate that depends on the aggregate's own result
   (`type/unstratified-aggregate`): aggregates are stratified.
4. A function call is bounded by its declared steps, and the solver by its budget, each answering
   open when the bound is reached.

Negation through recursion needs no restriction, since the well-founded semantics gives it a
value. What finishes is the language: a function's own termination is its module's, and its step
bound is the guarantee the language gives about it.

### 9.6 Coordinates with a metric

A dimension with `metric duration` gives each pair of its coordinates a **span**, `span(a, b)`,
the interval of durations from `a` to `b` that the coordinates' `on`, `gap`, `lasts` and `within`
statements allow, computed over the simple temporal network they form, from the end of `a` to
the start of `b`; a coordinate with no `lasts` and none within it is a point. A span is an interval
`[lo, hi]`, either bound possibly unbounded, and comparing it with a duration is three-valued:
`span(a, b) >= 5h` holds when `lo >= 5h`, fails when `hi < 5h`, and is open otherwise; every
comparison of an interval with a duration holds when it holds for every duration in the interval,
fails when it fails for every one, and is open otherwise. So a law
that may or may not break, given what the story fixes about its times, is open and not a finding,
and the solver (§10.3) can say when it would break.

### 9.7 What a party is shown

The evaluator evaluates every context. A result shown to party `p` (a view's rows, a finding's
text, a brief) withholds every statement in a context `p` does not read: a row whose reason
includes one is shown as its count and the finding's name, never its arguments, and a brief omits
it, as the kernel's seals withhold today. A finding is never suppressed because its reason is
sealed: it is counted, so a sealed draw that breaks a rule tells the author that something broke,
and not what.

## 10. Checking

### 10.1 Level one: types, on every build

Every build checks every document against its vocabularies before evaluating anything. Each
finding names the file and line, and carries an edit where one can be determined (§12.4).

| Code | When |
| --- | --- |
| `type/undeclared-predicate` | a predicate no vocabulary in scope declares |
| `type/undeclared-attribute` | an attribute neither the kernel nor the predicate or form declares |
| `type/undeclared-thing` | a name where a closed kind's thing is expected, declared by nothing |
| `type/undeclared-dimension` | a condition in a dimension the predicate is not `over` |
| `type/undeclared-coordinate` | a coordinate of a `dimension … of <kind>` no statement declares |
| `type/undeclared-filler` | a fill by a filler its hole does not list |
| `type/wrong-kind` | a value or argument of another type than the one declared |
| `type/wrong-arity` | a predicate given the wrong number of arguments |
| `type/stated-derived` | a statement of a derived predicate |
| `type/unsafe` | a result or head variable no positive finite test binds |
| `type/unbounded-recursion` | recursion through an aggregate or a function returning a new value |
| `type/draw-mismatch` | a draw's fill naming another value than the draw gives over its pinned set |
| `type/absent-base` | lint: a workspace base this machine does not hold (§6.2) |
| `type/unstratified-aggregate` | an aggregate over its own result |
| `type/ambiguous-name` | a name two used vocabularies declare, unqualified |
| `type/ambiguous-form` | two forms of different vocabularies matching one line (§11.2) |
| `type/redeclared` | a predicate restated with other properties than its declaration's |
| `type/no-transition` | a state change its life cycle does not allow |
| `type/unversioned` | a document naming no vocabulary version |
| `type/migrated` | a document read through a migration |
| `type/example-failed` | a vocabulary example whose expectation fails |
| `type/near-name` | lint: two open-kind names a case or an edit apart |
| `type/bad-pattern` | a pattern that does not parse in its dialect (§3.3) |

A line no form matches is `parse/unread`, with what the nearest form expected, as the canon
compiler says today. A statement or declaration with a type finding other than a lint is left out
of evaluation, so one misspelt line does not cascade; a block whose header has one leaves its
children out without findings of their own; a lint leaves its line in.

### 10.2 Level two: evaluation, incremental

Evaluation computes every finding of every vocabulary in scope, in every context a document states
into, unsays in or opens a hole in, and whatever view the caller asks. A hole's slot is among the
slots a variable ranges over, so a finding that reads an unfilled hole is possible and one that
reads its fill holds.
After an edit (a set of statements added and removed, with declarations unchanged), an
implementation MUST give the same results as evaluating from nothing, and SHOULD redo only the
queries whose read-sets the edit touches: a statement touches a read-set entry when its slot matches
the entry's slot pattern in a context whose visible set includes it. An edit to a declaration
re-checks types for every document using it and re-evaluates everything depending on the
declaration. `conformance/incremental.case` pins the equivalence and the set of affected queries.

Evaluation is **on demand**: a build asks for the findings, and each pulls only the slots and
contexts its body reads, goal-directed with memo tables, which computes the well-founded model
for what was asked (SLG resolution). A mind is evaluated only for the knower and context a query
reaches, never for every knower in every fork. An implementation MUST hold these bounds on the
reference machine (four cores, 16 GB, Node 24):

| World | Cold build | Rebuild after a one-line edit | Memory |
| --- | --- | --- | --- |
| 500 statements, 20 knowers, 3 forks | 2 s | 200 ms | 256 MB |
| 50,000 statements, 500 knowers, 20 forks | 60 s | 2 s | 2 GB |

A bench generates both worlds from a seed, invented, and the build measures them through the module
host: a case pins meaning, the bench pins size. `packages/distribution/test/world-scale.test.ts`
builds them in the suite; its 50,000-statement world (500 knowers, 60 places, 14,000 moments,
moves, payments, handed things, tells and lies, a planted impossible journey every hundred moments)
builds in about 19 s under 2 GB. It holds no fork, since forks are records a canon folder does not
write, and the rebuild bound waits on a build that keeps what an edit leaves untouched.

### 10.3 Level three: solver questions, under a budget

A solver question is asked explicitly, never by a build, and runs under a **budget** of steps. A
step is one evaluation of the question's findings under one candidate assignment, so a budget
gives the same answer on every machine; a wall-clock limit would make open depend on the machine.
Candidate assignments are enumerated in a fixed order: holes by the canonical text of their slot,
candidates by their canonical text, the first hole varying slowest.

Each question answers holds, fails or open, with a witness or a reason:

- `consistent [in C]`: is there an assignment of the unfilled holes in scope, each from its
  candidates, under which no `error` finding holds and none is possible? Holds with the first
  such assignment; fails once every assignment is tried; open when the budget runs out first.
- `conflict [in C] [for <finding>]`: which statements together make the finding hold? Answers
  a **subset-minimal** set of statements, found by deleting statements one at a time in canonical
  order and keeping each whose deletion clears the finding. The answer is minimal, not
  necessarily the smallest: finding the smallest is NP-hard. If the budget allows, the solver
  then tries every subset of the statements smaller than its answer, by size and then in
  canonical order, one step each, and marks its answer `minimum` once none of them makes the
  finding hold.
- `can-learn <party> <statement-ref> [by <coordinate>]`: can the party come to know the
  statement, along the `channel` declarations of the vocabularies in scope (a channel is a
  derive of two parties at a coordinate, as `channel together(j, k) when j with k`, over which a
  belief may pass)? Holds with the chain of learnings (who, from whom, where, when) when the current
  statements already give it; otherwise searches assignments of the holes in scope (unknown
  whereabouts, unfilled events) for one that does. Fails when none can.
- `when <expr> [in <dimension>]`: at which coordinates could the expression hold? Answers the
  coordinates where it holds, those where it is open, and for a metric dimension the window the
  temporal network allows, as a span.

- `forced [in C]`: for each unfilled hole in scope a solver may fill, the values it takes across
  every assignment under which no `error` finding holds and none is possible. A hole that takes one
  value in all of them is forced, and the answer writes the fill that lands it, `fill <slot> = <v>
  ; by solver <question>`, which is how a `solver` filler fills only a value it found forced
  (§8.1); a hole that takes several is listed as free with them. Holds once every assignment is
  tried, fails when none leaves the world clean, open when the budget runs out first.

- `menu <hole> [in C]`: for each candidate of the hole, the findings filling it with that
  candidate would add and those it would clear, against the current state; one step per
  candidate, in canonical order, and a candidate past the budget reads open. It is what a choice
  put to a person is built from.

A solver answer is a result like any other: pinned when a fill cites it, stale when its reads move.

**Engines.** Levels one and two are the kernel's own evaluator. Off-the-shelf engines compute other
semantics (stratified Datalog cannot run the status program; answer-set solvers compute stable
models), and those that compute the well-founded one are native dependencies a stranger would
have to trust beside one small binary. At level three an outside solver MAY propose a witness: a
hole assignment, a learning chain or a coordinate. The evaluator checks it in one step and
answers holds with it only when it checks; a witness that does not check is set aside, and the
enumeration answers within the budget. An answer of fails, or a minimality mark, comes only from
the reference enumeration above.

### 10.4 Queries across packs

A pack's query names another pack's declarations by qualified name, and reaches every statement
of a predicate whatever vocabulary's form produced it, so no pack names its extenders: a pack
that declares `kind event is happening` makes every `happening` query see events. A pack that
needs another's answer computed by code it does not have declares the function; the module that
provides it fills the kernel's contribution point, as `fillPoint` does today. Whether a check is
written as a query or as a function is the pack author's choice and invisible to whoever asks it.

## 11. Grammar as data: forms

### 11.1 Two layers of syntax

The **core syntax** is §§2–8: every declaration and statement has exactly one core spelling, and
the canonical text (§12.2) uses it. A pack adds **forms**: surface syntax its users write, each a
pattern over a line and an expansion into core items. The canon language is the world pack's
forms. A form is data: it is a declaration whose canonical text is its record (§11.4), so an
editor, a language server, or a second implementation reads the grammar from the vocabulary and
never from code.

### 11.2 A form

```stave
form fact inside moment-block
  pattern {s: phrase} "." {p: name} "=" {v: value}
  means {p}({s}) = {v} at story-time: {block.at}
```

A form has a name, a position (top level, or `inside` the forms whose blocks it may appear in), a
**pattern**, the attributes it accepts beyond the kernel's and its predicate's, `opens` when its
line opens a block (naming the forms its children may be), and **means**: core text with `{slot}`
references, each replaced by the slot's matched text, quoted as core syntax requires. A `{name}`
that nothing in the form can fill (no slot, attribute, table or `for each` binder of that name, and
not `block.`) stays as written, so a form's meaning may declare a finding whose `says` names the
finding's own columns.

A pattern is a sequence of:

- a literal in quotes, matched as written, separated by any whitespace;
- `{x: name}`, `{x: value}` (a name, a quoted text, a number, a date or a duration),
  `{x: phrase}` (a run of words up to what follows), `{x: list of <class>}` (comma-separated, with
  quoting as §1.3), `{x: rest}` (the line to its attributes, trimmed; a rest that is one
  quoted token whole is that token's text), `{x: ref}` (a reference to a
  statement: `[k:] s.p [= v]` or `@label`, the `k:` reading it in `k`'s beliefs,
  an `@label` reference's sub-slots being those of the statement given that `; name`; its `v` runs
  to the attributes, as a `rest` does), and
  `{x: vocabulary}` (a vocabulary's name with its version, as `musai.world@1`, written into the
  core text as it stands), `{x: expr}` (an expression of §4, in which a value after `=` or `has` may be a phrase running
  to the next `and`, `or`, `then`, `)` or the attributes, as `cass.looks = a fisherman`);
- `[ … ]`, optional; `( … | … )`, alternatives tried in order; and `( … & … )`, each part at
  most once, in any order, as a moment's `after`, `on` and `gap` are written.

Matching is ordered and bounded by the line: alternatives are tried in order; a `phrase` takes the
longest run for which the rest of the pattern matches, so `the old ship.hull` reads subject `the old
ship`. A form with no `inside` may stand at the top level or inside any core `in` or `at` block.

Which reading a line gets: inside a block a form opened, a line is tried against the forms in
scope first, then as core syntax. Elsewhere, a line beginning with a reserved word that starts a
core item is read as that item when it parses as one, and is tried against the forms when it does
not; so `predicate looks many`, `rank author, picture, turn` and `fill s.p` reach the world
pack's forms, since none parses as the core item its first word begins, while `same a = b` parses
as core `same` and means what the form would. Any other line is tried against the forms, then as
a core statement.

Of the forms a line matches, the **most specific** wins. Two matches compare element by element
along what each matched: a literal is more specific than a slot taking one token (a name, value,
number, date, duration, coordinate, segments, ref, pattern or token class), which is more specific
than a list, which is more specific than a run (a phrase, rest or expr); the first element where
they differ decides. So `nell learns cass.trade` reads as a learning, whose pattern opens with a
name, and not as a flag on the phrase `nell learns cass`. Two matches that tie, from forms of one
vocabulary, are `type/ambiguous-form` at the line. Between vocabularies a tie goes to the one `uses`
lists first, and two forms of different vocabularies whose literal prefixes can tie are
`type/ambiguous-form` at the vocabulary that loaded second, found when the vocabularies are
loaded.

Patterns may also capture: `("a" | "b"):x` binds `x` to the literal that matched, and `"a":x`
binds `x` to `true` when the optional literal is there. Slot classes beyond those above are
`coordinate` (a coordinate with an optional `/step`), `segments` (a telling position, as `2/14`),
`pattern` (§1.3),
and any token class the vocabulary declares (§3.7).

In a `means` line, an attribute (`; key {k}`), an element of a list (`[{a}, {b}, {c}]`) and a
coordinate of an `at` (`face: {face}`) that name a slot which did not match are left out of the
line, and any other part naming one drops the line, so one form expands to only what its line said;
`when {x}` keeps a line only where `x` matched, and `unless {x}` only where it did not; a line may
carry several, and is kept where all of them hold. `table t by x` maps each value of slot `x` to
text that `{t}` inserts, with `default` naming the value an absent `x` takes.

A block form's slots are visible to its children as `{block.x}`, and `binds block.y = {x}` gives
a child form a name for one of its parent's slots. A `means` may expand to several
core items, and to one per member of a `list` slot with `for each {x} in {list}: …`; there is no
other iteration, and none over its own output, so expansion finishes.

### 11.3 The world pack's forms

`packages/packs/packs/world.stave` declares every line of the canon language as a form, so every canon file in
use parses as it does today and means what it means today. Its six predicate kinds are names for
property combinations:

| Kind | Cardinality | Persistence on story time | Change |
| --- | --- | --- | --- |
| `changes` | one | inertial | caused |
| `moves` | one | inertial | free |
| `fixed` | one | fixed | free |
| `once` | flag | once | free |
| `many` | many | inertial | free |
| `amount` | sum | inertial | free |

### 11.4 The grammar as records

Each form, like each declaration, is a record whose canonical JSON the kernel hashes as any
other (§12.1). `musai language grammar <vocabulary>` prints the forms of a vocabulary and those it
uses, in the order they are tried, as JSON with one object per form: `name`, `inside`, `opens`,
`pattern` as an array of `{"literal": …}`, `{"slot": …, "class": …}`, `{"optional": […]}` and
`{"either": [[…], …]}`, `attributes`, and `means` as text.

## 12. Records and canonical text

### 12.1 Statements are records

A statement is a claim record honouring the kernel's claim contract: `type` is
`<vocabulary>/<predicate>@<vocabulary version>`, `conditions` holds `context` and each dimension's
point or scope, the key arguments and the value sit in the claim's body, `rendering` is the
statement's canonical text (§12.2), and `from` and `voice` are attributes of the statement. Where
the statement was read (its file and line) is carried on the attestation that asserts it, not in the
statement, so moving a line within its file mints no new statement. A declaration is a record of the
kernel type `musai.kernel/declaration@1`; a vocabulary is a module record listing them. A fill is a
claim record whose attestation names the filler.

### 12.2 Canonical text

Every set of records prints to one **canonical text**, in core syntax, such that parsing the
canonical text gives back the same records (the same canonical JSON, the same ids). Printing:

1. Declarations first, in the order of their kinds in §3, then by name.
2. Then one `in <context>` block per context, by the context's canonical text.
3. Inside it, one `at` block per distinct point-condition tuple, ordered by each dimension in
   the order its predicate's `over` lists, each dimension's coordinates in a fixed topological
   order (by order, ties by name); statements with no conditions come first.
4. Inside it, statements sorted by predicate, then arguments, then value, by code point of their
   canonical text.
5. Attributes in a fixed order: kernel attributes as listed in §5.1, then the predicate's in
   declaration order.
6. A name or text is quoted exactly when it is not a bare name or holds a character outside one;
   numbers print as the string recorded; a date or a duration as written in its normal form
   (`1d6h`, never `30h`).
7. Indentation is two spaces per level; lines end in LF; the text ends with one LF.

The round trip holds from records: `parse(print(R)) = R`. It holds from text only for text already
canonical: `print(parse(T)) = T` when `T` is canonical. An author's files are sources, not
printouts: comments, Markdown prose, line grouping and surface forms are the author's, a tool
never reprints them, and a tool's change to them is an edit (§12.4). A pack MAY name, per form,
how to print a statement back in its surface syntax (`prints as`), which a tool uses to write a
new line in the author's register.

### 12.3 What a reprint keeps

The canonical text keeps exactly what is in the records: what a statement says, where it holds,
in which context, and its attributes. It keeps no comment, no prose and no form
choice, which is why tools edit the author's files rather than reprinting them.

### 12.4 Findings carry edits

A finding carries an **edit** where one can be determined: a list of `{file, line, column from,
column to, replacement}`, all against the text the finding was read from, which applied together
clear that finding. Edits a vocabulary can compute:

- a misspelt name: the declared name at the smallest edit distance, when it is at most 2 and
  unique (`look` for `looks`);
- an undeclared predicate: a `predicate` line inserted after the document's last predicate line;
- an unversioned document: the `uses` line;
- a migrated document: the rewritten lines (§13);
- any finding whose declaration gives `edit <template>`, a core-text template over the finding's
  columns, as `edit insert after {m}: "{k} learns {f}"`, or `edit replace <span>: "<text>"`.

An **excerpt** (`packages/stave/kernel.stave`) is text read from a file: its `body`, its `file-of` and its
`first-line`. Line `n` of its body is line `first-line + n - 1` of the file, at the same columns,
since a reader masks what is not the excerpt's text to spaces rather than removing it; a function
over an excerpt returns spans in the file's lines (§3.4). An excerpt with no file places its
finding at the statement of its body, with the span's lines and columns in the body. An edit may
span lines: `{file, line, column from, end line, column to, replacement}`. An edit
whose template names a column with no value is not determined, so a ban with no replacement
carries none.

An edit whose `column from` equals its `column to` inserts; inserting a line after line `n` is
the edit at line `n + 1`, column 1 to 1, whose replacement ends with LF. An edit is a suggestion:
applying it is the author's act, or an agent's in a proposal.

## 13. Versions and migrations

A vocabulary's version moves when a change would make a document written against the old version
mean something else or fail to type. A changed vocabulary ships a **migration** from each
earlier version still supported:

```stave
migration musai.world@1 -> musai.world@2
  rename predicate place -> in
  rewrite age(s) = v at story-time: m  =>  born(s) = birth-year(v, date(m))
  drop attribute chance
```

A migration is a finite list of `rename` (a predicate, a kind, a part, an attribute, a form),
`drop`, and `rewrite` lines, each a pattern over core statements and its replacement, which may
call declared functions and may not call itself, so a migration finishes. Reading a document
written against `@1` under `@2` applies the migration to its statements before evaluation, and
`type/migrated` carries the edit that rewrites the source lines it touched, each through the
rewritten statement's form's `prints as`. Records minted under `@1` stay as they are, since a
record is never edited; a reader reads them through the migration, and `musai language migrate`
mints new records superseding them when the author asks.

## 14. Conformance

`conformance/` holds the cases, and `conformance/README.md` how to run them. A `.case` file holds
one or more cases:

```
=== case <name> [partial]
--- vocabulary <path>
<text>
--- document <path>
<text>
--- expect
<expectations>
--- after edit
<edit lines>
--- expect
<expectations about the edited state>
```

A case has any number of vocabularies, one or more documents, and one `expect`; each `after
edit` applies its lines to the state the case has reached and is followed by an `expect` of its
own. An edit line is `- <path>:<line>`, removing the line, or `+ <path>:<line> "<text>"`,
inserting the text as that line; a case's edits apply in order, each to the file as the one before
left it. An expectation is one of:

- `finding <name>(<args>)`, `finding <name> at <path>:<line>`, or both, followed by zero or more
  `edit <path>:<line>:<from>-<to> "<replacement>"` (or `<line>:<from>-<end-line>:<to>` for an
  edit that spans lines); a span argument is written `<file>:<line>:<from>-<to>`, its text left
  out: a finding the evaluation must produce,
  carrying exactly the edits listed, and none where none is;
- `no finding <name>[(<args>)]`. A finding's arguments are its parameters, then its result
  columns; a list shorter than that is a prefix, matching every row that begins with it;
- `possible finding <name>(<args>)`: a row that evaluates open (§7.1);
- `<expr> is <value> [because <reason>]`, evaluated in the context the case's documents state
  into (a world document's is `canon(<world>)`) unless the expression names one with `in`; the
  reasons are `hole`, `contested`, `cycle`, `budget`, `assumed-open` and `stale`;
- `parse <path>:<line> unread`;
- `shown to <party> finding <name>(<args>)` and `shown to <party> finding <name> count <n>`:
  what that party is shown (§9.7), whole or as a count;
- `affected <query>, …`: exactly the queries an edit touches (§10.2);
- `solver menu <hole> [budget <n>] is`, followed by one line per candidate, `candidate <v> adds
  <finding>(<args>), … clears <finding>(<args>), …`, `candidate <v>` alone when it changes no
  finding, or `candidate <v> open`;
- `solver <question> [budget <n>] [witness <statement>, …] is <value>`, the witness one an outside
  solver proposes (§10.3), followed by `witness <statement>, …`,
  `lines <path>:<line>, …` with `minimal` or `minimum`, `at <coordinate>, …`, or for `forced`
  `fill <slot> = <v> ; by solver <question>` and `free <slot>: <v>, …`;
- `ask <expr> is <value>` (§7.3), followed by `row <values> [rests <path>:<line>, …]` per row,
  `open <values> [rests …]` per open row, `rests <path>:<line>, …` for a closed question, and
  `unsettled <hole|contested|open> <slot> [= <v> | …] [by <filler>, …] [rests …]`; or
  `ask <expr> is refused`;
- `canonical`, followed by an indented block: the canonical text of every record the documents
  produce (§12.2).

An implementation conforms when every expectation holds, and, in a case not marked `partial`,
when it produces no finding of severity `error` or `warning` and no type finding that the case
does not expect. Lints a case does not expect are allowed only in a `partial` case.

## 15. What changes in musai, and why

When this specification is approved, `DESIGN.md` changes as follows, in the commit that builds it:

- **Not chosen** loses "A declarative rule language". In its place, under **Decisions**: "One
  declarative language, Stave, for the kernel and every pack: statements under conditions,
  contexts, queries and holes; packs are vocabularies in it, with pure functions for what it cannot
  say", because a pack declared as data is typed before it runs, needs no sandbox, gives every pack
  one editor and one checker, and lets a model write a pack the kernel verifies before trusting it.
- **Conditions** gains persistence per dimension, since the axis that differs between story time
  and a version line is whether a statement carries forward, not how coordinates are ordered.
- **The model** says a claim is a statement of a declared predicate, and that `world` as an
  identity dimension becomes the kernel's `context`.
- **Status** says the labelling is the well-founded model of the status program, written in
  Stave, which is what grounded semantics already is, and adds stale as the value of a pin.
- **Packs** says the world pack is a vocabulary whose canon language is its forms, and that a
  what-if, a proposal, a mind, a lie, a sealed draft and a release are context kinds.
- The `dimension` contribution point is absorbed by `dimension` declarations; `fillPoint` stays
  for functions only; the world's `state-check` point becomes the findings the story vocabulary
  declares.
- The world pack's six predicate kinds become property combinations, so a second domain gets
  `caused` or `once` without inventing a kind.
- Rules over text (limits, banned patterns, required parts, repetitions, and judgments a reader
  makes) become statements of the prose pack, `musai.prose@1`, checked by its findings, so a
  person's rules need no code and nothing in musai names a rule it holds. The tickets pack's
  lesson about a tool named in a commit message becomes one such rule.
- A person's rules live in their **personal** context, in their local store; a repository is open,
  guarded or closed to them by what its workspace bases on and unsays (§6.2), so the rules bind
  where the person works and never enter the repository.
- A verb `musai prose check <kind> [--file <path>] [--change <range>]` reads one text on standard
  input, states it as a passage of that kind (and the kinds selected from it), evaluates the
  workspace's rules on it, and writes one JSON object per line: each finding with its code,
  severity, text, span and edits, then each judgment still open as `{"open": …}` and each a crew
  proposed as `{"proposed": …}`. It exits 0 with no `error` finding, 1 with one, and 2 when the
  kind is not declared. A hook hands it a commit message, a PR body or a branch name; with
  `--change` it reads a commit range or the index instead.
- A mind declares its clock (`; mind along story-time`) and holds each belief from the point it
  was learned, apart from what the belief is about, so a learned `fixed` fact is not believed
  before it is learned and several mind kinds share a scope (§6.1); knowing a slot means
  believing the value that holds (§4.3).
- A finding names its place with a `span`, a value type of its own (§3.3, §7.1), and edits may
  span lines.
- Source kinds are declared things, and a `many` predicate may be keyed (`looks` by aspect), so
  rank decides between sources on any slot that holds one value (§5.5).
- A draw pins its candidate set, and reads stale when a query's answer moves the set (§8.2).
- The solver gains `menu`, each candidate of a hole with the findings it would cause (§10.3), and
  may take a witness from an outside solver that the evaluator checks; it never takes a fails.
- Evaluation is on demand, with the size bounds of §10.2 as requirements a bench measures.
- A line whose first word is a core word reaches the forms when it is no core item, and the most
  specific matching form wins, so canon lines read as they do today (§11.2).
- The world pack's minds hold what holds of their own subject, keep a learned value and who said
  it, take a lie's one statement and not its other listeners' beliefs, learn that an event they
  witness happened, and may start from other minds (`inherits`), as a replica, a possession, a
  clone, an upload or an heir with a diary does; faces (`; face public`) are a dimension, and a
  relation is one thing whatever order its members are written in.
- A hole may name no filler, a question kept open on purpose (§8.1); a scene brief gives, for
  each fact a scene leans on, what holds and what its point of view believes there.
- A predicate a canon file uses without declaring it becomes `type/undeclared-predicate`, closing
  the gap `language.md` names under "What build does not catch".
- A statement's source file and line move from the statement onto its attestation, so the
  canonical text round-trips and a line move changes no record.
- Events become their own kind, separate from the subjects that can be present, so an event listed
  among the people present is a type finding instead of a silent pass.

## 16. Not in Stave

- Graded or probabilistic belief: a belief holds, fails or is open.
- Syntax that imitates free English: forms are patterns with literals and typed slots.
- Theorem proving: the solver enumerates finite candidates under a budget and proves nothing about
  infinite domains.
- Loops, assignment, and effects: a query reads; only the kernel writes, by minting records.
