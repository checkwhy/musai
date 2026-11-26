# Conformance

What a second implementation of musai's record form runs to stay the kernel's
twin. The kernel's own suites hold every file here to what its generators write.
Nothing here is edited by hand.

| File | What it pins | Written by |
| --- | --- | --- |
| `canonical.json` | the kernel's canonical vectors: each input, its RFC 8785 text and its id | `pnpm --filter @musai/records conformance` |
| `differential.json` | a few thousand random values, each spelled as a non-canonical JSON text, with the canonical text and id the kernel gives the value (fixed seed; no lone surrogates, no non-finite numbers, which both sides refuse), then, each under a `name`, a reading of every subject form, a later reading of one, the clock reading, a receipt and an evaluation reading them by id, an invariance claim and a refusal; a verifier reads the named ones together as one workspace's records with no error | the same |
| `frozen.json` | one record of each kind whose bytes are frozen (the claim, the run, the attestation) at its current version, with every optional field and without, and the canonical text and id the kernel gives it; the kernel mints each today and a verifier reads each with no error | `pnpm --filter @musai/records conformance` |
| `references.json` | per record kind, the paths that hold record ids, the id-shaped paths that do not, the subtrees whose strings are data, and the paths that hold blob ids; and `receipts`, where a check claim and a run each carry the recipe whose id joins them | the same |
| `anchors.json` | artifact texts, each with every footnote its body references in first-reference order: the record id its receipts section defines (or `null`), its sentence, that sentence's digest, the digest its binding line names (or `null`) and whether the two agree | `pnpm --filter @musai/records conformance` |
| `allowed-signers.json` | allowed-signers lines, each with what the kernel reads in it (its principals, `cert-authority`, `namespaces` and window, in seconds since the epoch) or the class of the reason it refuses it, which a verifier names alike | `pnpm --filter @musai/trust conformance` |
| `recipes.json` | receipts of runs, each with its command as the shell line the kernel prints: each argument bare where nothing in it splits, expands or assigns (`=` and `%` quoted), in POSIX.1-2024 `$'…'` with each byte a terminal would act on in three octal digits where it holds one, else in single quotes | `pnpm --filter @musai/run conformance` |
| `printable.json` | texts with what the kernel prints for each on a terminal: every C0 and C1 control, the line and paragraph separators and the bidirectional formatting characters (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) as `\uXXXX`, everything else, a backslash among it, kept; written with every character past `~` escaped, so the file holds none a terminal acts on | the same |
| `steering.json` | what a recipe may set: the pattern a settable name matches, the names the kernel sets itself, and the prefixes of the names a loader or interpreter reads, which no recipe may set | `pnpm --filter @musai/run conformance` |

A path in `references.json` is `$` followed by `.name` and `[*]` steps, every
array index written as `[*]`. Paths are the union over every schema version a
stored record may declare: a verifier reads stored bytes and never normalises.

`receipts` is no reference: a run is a receipt of a claim when the RFC 8785 id of the recipe at
`run.recipe` is the id of one of the recipes at `claim.recipes` inside the JSON text of the claim's
declarative-rule condition. A verifier's trace shows a claim's receipts beneath it.

A claim the kernel refuses to hold is `record.unreadable`, as such an attestation is: one whose
`conditions.repository` is not a string, one whose condition keyed by a contribution id (a key
holding `/`) is JSON text that is not I-JSON (RFC 7493: an object naming one member twice, the two
names compared unescaped, a string escaping an unpaired surrogate, or a number past the range of a
double), or one holding, in such a condition's JSON text, a recipe at `claim.recipes` standing on a
working tree (a substrate whose `uri` is `musai:tree`) whose `annotations.repository` differs from
the claim's `conditions.repository`, is absent where the claim names one, or is present where the
claim names none, or whose `annotations.reads` names the paths the tree is narrowed to in other
than their one form: RFC 8785 text of an array of relative paths, possibly empty, each segment non-empty
and neither `.` nor `..`, no backslash or NUL, sorted by UTF-16 code unit, each once, none under
another. Text that is not JSON is passed over.

A reference's `role` is `citation` when its target must be held beside it and
`pin` when a distribution may hold it instead. A reference with `grammar: "receipts"`
holds text whose trailing `## Receipts` section defines anchors as record ids.
A line `<!-- sentence [^label] sha256:<hex> -->` there binds a footnote to its
sentence: every paragraph (a run of lines not blank, where a blank line holds
only spaces, tabs and carriage returns) holding a reference to the label, its
footnote references removed, each run of spaces, tabs, carriage returns and line
feeds made one space and the ends trimmed, the paragraphs joined by a line feed
in body order. The digest is SHA-256 over that text's UTF-8 bytes with no
Unicode normalisation; a label no line binds, or two lines bind, is unbound,
and an unbound or differing footnote is unchecked. The binding line is no
citation. The heading and the definition lines are found as the kernel's
JavaScript multiline patterns find them: a line starts and ends at a line feed,
a carriage return, U+2028 or U+2029, and white space is ECMAScript's, the
Unicode space separators and U+FEFF among it.
An id-shaped string (the whole string matching `idPattern`) at no listed path
and under no `opaque` subtree is a finding: a new field that carries an id
cannot slip past the table.
