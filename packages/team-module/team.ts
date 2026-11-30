interface EnvelopeRequest {
  readonly contribution: string;
  readonly id: string;
  readonly input: unknown;
}

interface FoldInput {
  readonly kind: string;
  readonly record: Readonly<Record<string, unknown>>;
}

type RowKind = "hold" | "release";

/** A hold or a release as the query answers it, with who the signatures behind it name. */
interface Row {
  readonly kind: RowKind;
  readonly name: string;
  readonly holder: string;
  readonly note: string | null;
  readonly written: number;
  readonly record: string;
  readonly author: string | null;
  readonly by: string | null;
  readonly grants: string | null;
}

interface Answered {
  readonly id: string;
  readonly rows: readonly Row[];
}

interface Call<A> {
  readonly arguments: A;
  readonly answers: readonly Answered[];
}

interface HoldInput {
  readonly name?: string;
  readonly series?: string;
  readonly holder: string;
  readonly for: string;
}

interface ReleaseInput {
  readonly name: string;
  readonly holder: string;
}

interface HoldsInput {
  readonly series?: string;
  readonly holder?: string;
}

/** A name as the records leave it: its first standing hold, and any landing beside it. */
interface Standing {
  readonly name: string;
  readonly hold: Row;
  readonly contested: readonly Row[];
}

type Plan = { readonly kind: "request"; readonly queries: readonly unknown[] } | Readonly<Record<string, unknown>>;

/** A literal, since a pack is handed no kernel constant: it moves when the claim kind moves. */
const CLAIM_SCHEMA_VERSION = 4;

/** A record's place in the store, so holds of one name stand in the order they landed. */
const PLACE = "(c.seq * 1000000 + r.position)";

/** The kernel answers each row's author from the signatures behind its record. */
const ATTESTED = { record: "record", principal: "author", shown: "by", actions: "grants" };

const NAME = {
  type: "string",
  minLength: 1,
  description: "the name held, such as a decision number, a finding number, a port or a branch",
};

const HOLDER = {
  type: "string",
  minLength: 1,
  description: "who holds it, as the team calls them: a session, a thread or a person",
};

const SERIES = {
  type: "string",
  minLength: 1,
  description:
    "hold the next number of a series instead of a name: D- takes one past the highest D-number ever held, never one released",
};

function ids(name: string) {
  return {
    hold: name + "/hold@1",
    release: name + "/release@1",
    fold: name + "/fold",
    query: name + "/query",
    holdVerb: name + "/hold",
    releaseVerb: name + "/release",
    holds: name + "/holds",
  };
}

/** The table name the kernel renders for a fold: its id, lowercased, every other character `_`. */
function tableOf(foldId: string): string {
  return foldId.toLowerCase().replace(/[^a-z0-9]/g, "_");
}

function contributions(name: string): readonly unknown[] {
  const id = ids(name);
  const table = tableOf(id.fold);
  return [
    {
      kind: "claim-type",
      id: id.hold,
      version: "1",
      input: { identityDimensions: ["name", "round"] },
      output: true,
      documentation: "a name one holder of a team takes, so no other takes it while the hold stands",
    },
    {
      kind: "claim-type",
      id: id.release,
      version: "1",
      input: { identityDimensions: ["name", "hold"] },
      output: true,
      documentation: "a hold given up by its holder, leaving the name free",
    },
    {
      kind: "fold",
      id: id.fold,
      version: "1",
      input: true,
      output: {
        type: "object",
        properties: {
          rows: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind", "name", "holder"],
              properties: {
                kind: { type: "string" },
                name: { type: "string" },
                holder: { type: "string" },
                note: { type: "string" },
              },
            },
          },
        },
        indexes: [["name"]],
      },
      documentation: "one row per hold or release, by the name it is about",
    },
    {
      kind: "query",
      id: id.query,
      version: "1",
      input: {
        type: "object",
        additionalProperties: false,
        properties: {},
        statement: [
          "SELECT t.kind, t.name, t.holder, t.note, " + PLACE + " AS written,",
          "  t.record_id AS record, NULL AS author, NULL AS by, NULL AS grants",
          "FROM " + table + " t JOIN records r ON r.id = t.record_id JOIN commits c ON c.sha = r.commit_sha",
          "ORDER BY written, t.ordinal",
        ].join("\n"),
        tables: [table, "records", "commits", "attestations"],
        attested: ATTESTED,
      },
      output: {
        type: "object",
        additionalProperties: false,
        required: ["rows"],
        properties: {
          rows: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind", "name", "holder", "note", "written", "record", "author", "by", "grants"],
              properties: {
                kind: { type: "string" },
                name: { type: "string" },
                holder: { type: "string" },
                note: { type: ["string", "null"] },
                written: { type: "integer" },
                record: { type: "string" },
                author: { type: ["string", "null"] },
                by: { type: ["string", "null"] },
                grants: { type: ["string", "null"] },
              },
            },
          },
        },
      },
      documentation: "every hold and release, in the order they landed, with who signed each",
    },
    {
      kind: "operation",
      id: id.holdVerb,
      version: "1",
      input: {
        type: "object",
        additionalProperties: false,
        required: ["holder", "for"],
        properties: {
          name: NAME,
          series: SERIES,
          holder: HOLDER,
          for: { type: "string", minLength: 1, description: "what the name is held for: the decision, the finding" },
        },
      },
      output: true,
      documentation:
        "takes a name (a decision or finding number, a port, a branch) for one holder of a team, refused with the holder named where another holds it; with --series, the next free number",
      effect: "write",
      authority: null,
    },
    {
      kind: "operation",
      id: id.releaseVerb,
      version: "1",
      input: {
        type: "object",
        additionalProperties: false,
        required: ["name", "holder"],
        properties: { name: NAME, holder: HOLDER },
      },
      output: true,
      documentation: "gives up a name its holder holds, so another may take it",
      effect: "write",
      authority: null,
    },
    {
      kind: "reader",
      id: id.holds,
      version: "1",
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          series: { type: "string", minLength: 1, description: "only names that begin so, such as D-" },
          holder: { type: "string", minLength: 1, description: "only names this holder holds" },
        },
      },
      output: true,
      documentation:
        "who holds which name, for what, signed by whom; any name two holders took apart, and the next free number of a series",
    },
  ];
}

class VerbRefusal extends Error {
  constructor(
    message: string,
    readonly next: readonly { readonly operation: string; readonly input: unknown }[] = [],
  ) {
    super(message);
  }
}

/** A row no verified signature backs is no one's, so it holds nothing. */
function signed(rows: readonly Row[]): Row[] {
  return rows.filter((row) => row.author !== null);
}

/** The first hold of a name stands until its holder releases it; one landing beside it, as two
 * machines that never saw each other make, is shown as contesting it. */
function standingOf(rows: readonly Row[]): Map<string, Standing> {
  const standing = new Map<string, Standing>();
  for (const row of signed(rows)) {
    const held = standing.get(row.name);
    if (row.kind === "hold") {
      standing.set(
        row.name,
        held === undefined
          ? { name: row.name, hold: row, contested: [] }
          : { ...held, contested: [...held.contested, row] },
      );
      continue;
    }
    if (held !== undefined && held.hold.holder === row.holder) {
      const [next, ...rest] = held.contested;
      if (next === undefined) {
        standing.delete(row.name);
      } else {
        standing.set(row.name, { name: row.name, hold: next, contested: rest });
      }
    }
  }
  return standing;
}

/** One past the highest number of the series ever held, so a released number is never reused. */
function nextOf(rows: readonly Row[], series: string): string {
  let highest = 0;
  for (const row of signed(rows)) {
    const tail = row.name.startsWith(series) ? row.name.slice(series.length) : "";
    if (row.kind === "hold" && /^[0-9]+$/.test(tail)) {
      highest = Math.max(highest, Number(tail));
    }
  }
  return series + String(highest + 1);
}

/** The series a numbered name belongs to: its text before the trailing digits. */
function seriesOf(name: string): string | null {
  const tail = /[0-9]+$/.exec(name);
  return tail === null || tail.index === 0 ? null : name.slice(0, tail.index);
}

function signer(row: Row): string {
  return row.by ?? row.author ?? "no one";
}

function heldLine(row: Row): string {
  return row.name + " is held by " + row.holder + " (signed by " + signer(row) + ") for: " + (row.note ?? "");
}

function claim(type: string, conditions: Record<string, string>, canonical: unknown, rendering: string): Plan {
  return {
    put: [
      {
        kind: "claim",
        value: {
          kind: "claim",
          schemaVersion: CLAIM_SCHEMA_VERSION,
          type,
          about: [],
          conditions,
          canonical,
          rendering,
          evidence: [],
          exclusiveGroup: null,
          supersedes: [],
        },
      },
    ],
    attest: [{ subject: { put: 0 }, purpose: "asserted" }],
    needs: [],
  };
}

function holdPlan(name: string, input: HoldInput, rows: readonly Row[]): Plan {
  if ((input.name === undefined) === (input.series === undefined)) {
    throw new VerbRefusal("a hold names one --name or one --series, not both and not neither");
  }
  const held = input.name ?? nextOf(rows, input.series as string);
  const standing = standingOf(rows).get(held);
  if (standing !== undefined) {
    const series = seriesOf(held);
    throw new VerbRefusal(
      heldLine(standing.hold) +
        (standing.hold.holder === input.holder
          ? ". It is already yours"
          : ". Hold another name, or ask " + standing.hold.holder + " to release it"),
      series === null || standing.hold.holder === input.holder
        ? []
        : [{ operation: ids(name).holdVerb, input: { series, holder: input.holder, for: input.for } }],
    );
  }
  const round = String(signed(rows).filter((row) => row.kind === "hold" && row.name === held).length);
  return claim(
    ids(name).hold,
    { name: held, round },
    { name: held, round, holder: input.holder, for: input.for },
    held + " held by " + input.holder + " for: " + input.for,
  );
}

function releasePlan(name: string, input: ReleaseInput, rows: readonly Row[]): Plan {
  const standing = standingOf(rows).get(input.name);
  if (standing === undefined) {
    throw new VerbRefusal(input.name + " is held by no one, so there is nothing to release");
  }
  if (standing.hold.holder !== input.holder) {
    throw new VerbRefusal(heldLine(standing.hold) + ", not by " + input.holder + ": only its holder releases it");
  }
  return claim(
    ids(name).release,
    { name: input.name, hold: standing.hold.record },
    { name: input.name, hold: standing.hold.record, holder: input.holder },
    input.name + " released by " + input.holder,
  );
}

function answerHolds(call: Call<HoldsInput>, rows: readonly Row[]): unknown {
  const { series, holder } = call.arguments;
  const listed = [...standingOf(rows).values()]
    .filter((standing) => series === undefined || standing.name.startsWith(series))
    .filter((standing) => holder === undefined || standing.hold.holder === holder)
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const lines = listed.map(
    (standing) =>
      heldLine(standing.hold) +
      standing.contested
        .map(
          (row) =>
            "\n  contested: " + row.holder + " (signed by " + signer(row) + ") took it apart, for: " + (row.note ?? ""),
        )
        .join(""),
  );
  const next = series === undefined ? null : nextOf(rows, series);
  const head =
    listed.length === 0 ? "nothing is held" + (series === undefined ? "" : " in " + series) : listed.length + " held";
  return {
    kind: "answer",
    text: [head + (next === null ? "" : "; next free: " + next), ...lines].join("\n"),
    data: {
      next,
      holds: listed.map((standing) => ({
        name: standing.name,
        holder: standing.hold.holder,
        for: standing.hold.note,
        record: standing.hold.record,
        signer: signer(standing.hold),
        contested: standing.contested.map((row) => ({
          holder: row.holder,
          for: row.note,
          record: row.record,
          signer: signer(row),
        })),
      })),
    },
  };
}

function foldRows(name: string, input: FoldInput): unknown {
  const id = ids(name);
  const kinds: Record<string, RowKind> = { [id.hold]: "hold", [id.release]: "release" };
  const kind = kinds[String(input.record["type"])];
  if (input.kind !== "claim" || kind === undefined) {
    return { rows: [] };
  }
  const stated = input.record["canonical"] as Record<string, unknown>;
  const row: Record<string, unknown> = { kind, name: stated["name"], holder: stated["holder"] };
  if (typeof stated["for"] === "string") {
    row["note"] = stated["for"];
  }
  return { rows: [row] };
}

function respond(output: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: true, output, diagnostics: [] }));
}

function respondError(code: string, data: unknown, message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: false, error: { code, data, message } }));
}

export function teamModule(name: string): (requestBytes: Uint8Array) => Uint8Array {
  const id = ids(name);
  const declared = contributions(name);
  const plans: Record<string, (input: never, rows: readonly Row[]) => Plan> = {
    [id.holdVerb]: (input: HoldInput, rows) => holdPlan(name, input, rows),
    [id.releaseVerb]: (input: ReleaseInput, rows) => releasePlan(name, input, rows),
  };
  return (requestBytes) => {
    const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
    if (request.contribution === "describe") {
      return respond(declared);
    }
    if (request.contribution === "fold" && request.id === id.fold) {
      const { records } = request.input as { readonly records: readonly FoldInput[] };
      return respond({ answers: records.map((record) => foldRows(name, record)) });
    }
    const plan = request.contribution === "operation" ? plans[request.id] : undefined;
    const reads = plan !== undefined || (request.contribution === "reader" && request.id === id.holds);
    if (!reads) {
      return respondError(
        "unknown-contribution",
        { id: request.id, contribution: request.contribution },
        request.id + " names a contribution this module does not answer",
      );
    }
    const call = request.input as Call<never>;
    const answered = call.answers.find((answer) => answer.id === id.query);
    if (answered === undefined) {
      return respond({ kind: "request", queries: [{ id: id.query, input: {} }] });
    }
    if (plan === undefined) {
      return respond(answerHolds(call, answered.rows));
    }
    try {
      return respond(plan(call.arguments, answered.rows));
    } catch (error) {
      if (error instanceof VerbRefusal) {
        return respondError("invalid-input", { ...(call.arguments as object), next: error.next }, error.message);
      }
      throw error;
    }
  };
}
