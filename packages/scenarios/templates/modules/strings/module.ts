interface EnvelopeRequest {
  readonly protocol: number;
  readonly contribution: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
}

interface ContributionEntry {
  readonly kind: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
  readonly output: unknown;
  readonly documentation: string;
  readonly runsOnTree?: string;
}

const TEMPLATE_ID = "fixture-strings/locales";
const TRANSLATED_ID = "fixture-strings/translates";
const SOURCE_TEMPLATE_ID = "fixture-strings/source";
const REVIEWED_TEMPLATE_ID = "fixture-strings/reviewed";
const LOCALE_ITEMS_ID = "fixture-strings/locale-items";
const COLLIDES_TEMPLATE_ID = "fixture-strings/collides";

/** Every locale is held to the English file's keys. */
const SOURCE = "strings/en.json";

/** The core module's interpreter, which runs a recipe the claim's own conditions carry. */
const DECLARATIVE = "musai.core/declarative";

/** The base claim type the distribution declares, so a template needs no claim type of its own. */
const TRIPLE = "triple@1";

const PREDICATE = ["translates every key of", SOURCE].join(" ");

/** Exits 1 naming each key of the source the locale file lacks or leaves empty. */
const TRANSLATED_SCRIPT = [
  'const { readFileSync } = require("node:fs");',
  "const read = (path) => JSON.parse(readFileSync(path, 'utf8'));",
  ["const source = read(", JSON.stringify(SOURCE), ");"].join(""),
  "const locale = read(process.argv[1]);",
  "const missing = Object.keys(source).filter((key) => typeof locale[key] !== 'string' || locale[key] === '');",
  "if (missing.length > 0) { process.stdout.write('missing ' + missing.join(', ')); process.exit(1); }",
].join(" ");

/** The items the locale template's live claims name, so a second template can follow the first. */
const LOCALE_ITEMS_STATEMENT = [
  "SELECT DISTINCT json_extract(record_json, '$.conditions.item') AS item",
  "FROM claims",
  "WHERE json_extract(record_json, '$.conditions.template') = 'fixture-strings/locales'",
  "  AND json_extract(record_json, '$.conditions.vanished') IS NULL",
  "  AND id NOT IN (SELECT predecessor FROM succession)",
  "ORDER BY item",
].join("\n");

const REVIEWED = "has been read by a translator";

const CONTRIBUTIONS: readonly ContributionEntry[] = [
  {
    kind: "claim-template",
    id: TEMPLATE_ID,
    version: "1",
    input: {
      over: { glob: "strings/*.json" },
      claim: {
        type: TRIPLE,
        conditions: {
          subject: "fixture-strings",
          predicate: PREDICATE,
          object: "$item",
          [DECLARATIVE]: {
            recipes: [{ name: "translated", kind: "run", recipe: translatedRecipe("$item") }],
            expectations: [{ kind: "exitCodeIs", recipe: "translated", value: 0 }],
          },
        },
        canonical: { subject: "fixture-strings", predicate: PREDICATE, object: "$item" },
        rendering: ["$item", PREDICATE].join(" "),
      },
      inputs: ["lockfile:$item", ["lockfile:", SOURCE].join("")],
    },
    output: true,
    documentation: ["one claim per locale file under strings/, read with the source: that it", PREDICATE].join(" "),
  },
  {
    kind: "claim-template",
    id: SOURCE_TEMPLATE_ID,
    version: "1",
    input: {
      over: { list: [SOURCE] },
      claim: {
        type: TRIPLE,
        conditions: {
          subject: "fixture-strings",
          predicate: "is the source",
          object: "$item",
          [TRANSLATED_ID]: "$item",
        },
        canonical: { subject: "fixture-strings", predicate: "is the source", object: "$item" },
        rendering: "$item is the source every locale file is held to",
      },
    },
    output: true,
    documentation: "one claim for the one source file the module names",
  },
  {
    kind: "query",
    id: LOCALE_ITEMS_ID,
    version: "1",
    input: {
      type: "object",
      additionalProperties: false,
      properties: {},
      statement: LOCALE_ITEMS_STATEMENT,
      tables: ["claims", "succession"],
    },
    output: {
      type: "object",
      required: ["rows"],
      properties: {
        rows: {
          type: "array",
          items: { type: "object", required: ["item"], properties: { item: { type: "string" } } },
        },
      },
    },
    documentation: "every locale file the locale template holds a live claim about",
  },
  {
    kind: "claim-template",
    id: REVIEWED_TEMPLATE_ID,
    version: "1",
    input: {
      over: { query: LOCALE_ITEMS_ID },
      claim: {
        type: TRIPLE,
        conditions: { subject: "fixture-strings", predicate: REVIEWED, object: "$item" },
        canonical: { subject: "fixture-strings", predicate: REVIEWED, object: "$item" },
        rendering: ["$item", REVIEWED].join(" "),
      },
    },
    output: true,
    documentation: "one claim, judged by no rule, for each locale file the locale template covers",
  },
  {
    kind: "claim-template",
    id: COLLIDES_TEMPLATE_ID,
    version: "1",
    input: {
      over: { list: [SOURCE, "strings/fr.json"] },
      claim: {
        type: TRIPLE,
        conditions: {
          subject: "fixture-strings",
          predicate: PREDICATE,
          object: "every locale",
          [TRANSLATED_ID]: "$item",
        },
        canonical: { subject: "fixture-strings", predicate: PREDICATE, object: "every locale" },
        rendering: ["every locale", PREDICATE].join(" "),
      },
    },
    output: true,
    documentation: "names the item only where the claim type does not identify a claim, so its items share one slot",
  },
  {
    kind: "rule",
    id: TRANSLATED_ID,
    version: "1",
    input: true,
    output: true,
    documentation: ["runs a check over the tree and holds when the locale file its condition names", PREDICATE].join(
      " ",
    ),
    runsOnTree: "always",
  },
];

interface Evidence {
  readonly runId: string;
  readonly exitCode: number;
  readonly output: string;
}

interface RuleInput {
  readonly claimId: string;
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly evidence: readonly Evidence[];
}

/** Stands on the working tree, so its receipt reads stale once the tree moves. */
function translatedRecipe(locale: string): unknown {
  return {
    command: ["node", "-e", TRANSLATED_SCRIPT, locale],
    workingDirectory: ".",
    environment: {},
    declared: [],
    substrates: [{ name: "tree", uri: "musai:tree" }],
    isolation: "hygiene",
  };
}

function translated(input: RuleInput): unknown {
  const locale = input.conditions[TRANSLATED_ID];
  if (typeof locale !== "string" || locale.length === 0) {
    return {
      kind: "error",
      error: {
        code: "invalid-input",
        data: { conditions: input.conditions },
        message: ["the rule's condition", TRANSLATED_ID, "must name a locale file"].join(" "),
      },
    };
  }
  if (input.evidence.length === 0) {
    return { kind: "request", needs: [{ kind: "run", recipe: translatedRecipe(locale) }] };
  }
  const { exitCode, output } = input.evidence[0]!;
  return exitCode === 0
    ? { kind: "verdict", label: "holds", reason: [locale, "carries every key of", SOURCE].join(" ") }
    : { kind: "verdict", label: "fails", reason: [locale, output].join(": ") };
}

function respond(output: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: true, output, diagnostics: [] }));
}

function respondError(code: string, data: unknown, message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: false, error: { code, data, message } }));
}

/** The one export the envelope defines: canonical-JSON bytes in, bytes out. */
export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond(CONTRIBUTIONS);
  }
  if (request.contribution === "rule" && request.id === TRANSLATED_ID) {
    return respond(translated(request.input as RuleInput));
  }
  return respondError(
    "unknown-contribution",
    { id: request.id, contribution: request.contribution },
    [request.id, "names a contribution this module does not answer"].join(" "),
  );
}
