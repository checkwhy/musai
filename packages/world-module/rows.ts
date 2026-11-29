import type { FoldInput, Stated } from "./inputs.ts";

export type RowKind =
  | "moment"
  | "fact"
  | "facts"
  | "amount"
  | "scene"
  | "fork"
  | "merge"
  | "drop"
  | "learn"
  | "predicate"
  | "cause"
  | "setup"
  | "law"
  | "same"
  | "reserve";

/** One row of the module's own table: a world record as the columns a read finds it by. */
export interface StoredRow {
  readonly kind: RowKind;
  readonly world: string;
  readonly name?: string;
  readonly subject?: string;
  readonly predicate?: string;
  readonly at?: string;
  readonly value?: string;
  readonly amount?: string;
  readonly note?: string;
  readonly until?: string;
  readonly correct: number;
  readonly retract: number;
  readonly after?: string;
  readonly within?: string;
  readonly telling?: string;
  readonly told?: string;
  readonly reads?: string;
  readonly seen?: string;
  readonly source?: string;
  readonly voice?: string;
  readonly cites?: string;
  readonly states?: string;
  readonly bases?: string;
  readonly question?: string;
  readonly knower?: string;
  readonly teller?: string;
  readonly relies?: string;
  readonly tells?: string;
  readonly because?: string;
  readonly chance?: string;
  readonly terms?: string;
  readonly declared?: string;
  readonly kept?: string;
  readonly yielded?: string;
  readonly assume?: string;
  readonly covered?: string;
  readonly readings?: string;
}

/** A stored row as a query answers it: every column present, and where it stands in the store. */
export type Row = { readonly [K in keyof StoredRow]-?: StoredRow[K] | null } & {
  readonly kind: RowKind;
  readonly world: string;
  readonly correct: number;
  readonly retract: number;
  readonly written: number;
  readonly retired: number | null;
  readonly landed: number | null;
  readonly record: string;
  readonly author: string | null;
  readonly by: string | null;
  readonly grants: string | null;
  readonly reviewed: number | null;
  readonly writings: number | null;
  readonly models: number | null;
  readonly disputes: number | null;
};

/** A row as one world's view holds it: `adopted` is where a merge took it in, if one did. */
export type ViewRow = Row & { readonly adopted: number | null };

export interface Answered {
  readonly id: string;
  readonly input: { readonly world?: string };
  readonly rows: readonly Row[];
}

export interface ReaderCall<A> {
  readonly arguments: A;
  readonly answers: readonly Answered[];
}

/** Who states a value of a holding, in which world, and where the text states it. */
export interface Statement {
  readonly world: string;
  readonly value: string | null;
  readonly at: string;
  readonly until: string | null;
  readonly voice: string | null;
  readonly source: string | null;
  readonly cites: string | null;
  /** Whether a person's attestation backs it, how many distinct machine writers and named models
   * wrote it. */
  readonly reviewed: boolean;
  readonly writings: number;
  readonly models: number;
  /** How many distinct writers read its source and wrote otherwise. */
  readonly disputes: number;
}

/** What holds for one subject and predicate at a moment; a contested one has several values. */
export interface Holding {
  readonly subject: string;
  readonly predicate: string;
  readonly kind: "one" | "many" | "sum";
  readonly values: readonly (string | null)[];
  readonly from: string;
  readonly contested: boolean;
  readonly stated: readonly Statement[];
  /** Of a sum: the least and most it comes to if each statement its readings leave unsettled
   * counts or not, and how many such statements there are. */
  readonly bounds?: { readonly low: string; readonly high: string; readonly unsettled: number };
}

export interface Change {
  readonly subject: string;
  readonly predicate: string;
  readonly was: Holding | null;
  readonly now: Holding | null;
}

export type ProseState =
  | "holds"
  | "contested"
  | "voiced"
  | "new"
  | "described"
  | "contradicts"
  | "ended"
  | "early"
  | "believed"
  | "hindsight"
  | "leak"
  | "unplaced";

/** A claim of prose set against what holds at the scene's moment, canon's side quoted. */
export interface Verdict extends Stated {
  readonly state: ProseState;
  readonly canon: readonly Statement[];
  readonly reason: string;
}

export interface SceneState {
  readonly name: string;
  readonly at: string;
  readonly order: string | null;
  readonly reads: readonly string[];
  readonly placed: boolean;
  readonly changes: readonly Change[];
  readonly states: number;
  readonly conflicts: readonly Verdict[];
}

export const COLUMNS = [
  "name",
  "subject",
  "predicate",
  "at",
  "value",
  "amount",
  "note",
  "until",
  "after",
  "within",
  "telling",
  "told",
  "reads",
  "seen",
  "source",
  "voice",
  "cites",
  "states",
  "bases",
  "question",
  "knower",
  "teller",
  "relies",
  "tells",
  "because",
  "chance",
  "terms",
  "declared",
  "kept",
  "yielded",
  "assume",
  "covered",
  "readings",
] as const;

export const STORED_ROW = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "world", "correct", "retract"],
  properties: {
    kind: { type: "string" },
    world: { type: "string" },
    correct: { type: "integer" },
    retract: { type: "integer" },
    ...Object.fromEntries(COLUMNS.map((column) => [column, { type: "string" }])),
  },
};

const ROW = {
  type: "object",
  additionalProperties: false,
  required: [
    "kind",
    "world",
    "correct",
    "retract",
    "written",
    "retired",
    "landed",
    "record",
    "author",
    "by",
    "grants",
    "reviewed",
    "writings",
    "models",
    "disputes",
    ...COLUMNS,
  ],
  properties: {
    kind: { type: "string" },
    world: { type: "string" },
    correct: { type: "integer" },
    retract: { type: "integer" },
    written: { type: "integer" },
    retired: { type: ["integer", "null"] },
    landed: { type: ["integer", "null"] },
    record: { type: "string" },
    author: { type: ["string", "null"] },
    by: { type: ["string", "null"] },
    grants: { type: ["string", "null"] },
    reviewed: { type: ["integer", "null"] },
    writings: { type: ["integer", "null"] },
    models: { type: ["integer", "null"] },
    disputes: { type: ["integer", "null"] },
    ...Object.fromEntries(COLUMNS.map((column) => [column, { type: ["string", "null"] }])),
  },
};

export const ROWS = {
  type: "object",
  additionalProperties: false,
  required: ["rows"],
  properties: { rows: { type: "array", items: ROW } },
};

/** The table name the kernel renders for a fold: its id, lowercased, every other character `_`. */
export function tableOf(foldId: string): string {
  return foldId.toLowerCase().replace(/[^a-z0-9]/g, "_");
}

/** The kernel answers each row's author from the signatures behind its record, what trust grants
 * them, whether a person accepted it, and how many machine writers and named models wrote it. */
export const ATTESTED = {
  record: "record",
  principal: "author",
  shown: "by",
  actions: "grants",
  reviewed: "reviewed",
  writings: "writings",
  models: "models",
  disputes: "disputes",
};

/** A record's place in the store, one integer, so a read can ask what stood before a scene. */
const PLACE = "(c.seq * 1000000 + r.position)";

/** Records of a world, or of every world's forks, retired ones included, with when each was
 * written and retired. */
export function rowsStatement(table: string, where: string): string {
  return [
    "SELECT t.kind, t.world, t.correct, t.retract, " + COLUMNS.map((column) => "t." + column).join(", ") + ",",
    "  " + PLACE + " AS written,",
    "  (SELECT MIN(c2.seq * 1000000 + r2.position) FROM succession s",
    "     JOIN records r2 ON r2.id = s.successor JOIN commits c2 ON c2.sha = r2.commit_sha",
    "     WHERE s.predecessor = t.record_id) AS retired,",
    "  (SELECT MAX(c3.seq * 1000000 + r3.position) FROM attestations a",
    "     JOIN records r3 ON r3.id = a.id JOIN commits c3 ON c3.sha = r3.commit_sha",
    "     WHERE a.subject = t.record_id AND a.purpose <> 'disputed') AS landed,",
    "  t.record_id AS record, NULL AS author, NULL AS by, NULL AS grants, NULL AS reviewed,",
    "  NULL AS writings, NULL AS models, NULL AS disputes",
    "FROM " + table + " t JOIN records r ON r.id = t.record_id JOIN commits c ON c.sha = r.commit_sha",
    "WHERE " + where,
    "ORDER BY written, t.ordinal",
  ].join("\n");
}

export function ids(name: string) {
  return {
    moment: name + "/moment@1",
    single: name + "/fact@1",
    multi: name + "/facts@1",
    amount: name + "/amount@1",
    scene: name + "/scene@1",
    predicate: name + "/predicate@1",
    fork: name + "/fork@1",
    merge: name + "/merge@1",
    drop: name + "/drop@1",
    learn: name + "/learn@1",
    cause: name + "/cause@1",
    setup: name + "/setup@1",
    law: name + "/law@1",
    same: name + "/same@1",
    reserve: name + "/reserve@1",
    query: name + "/rows",
    forks: name + "/forks",
    fold: name + "/records",
    momentVerb: name + "/moment",
    factVerb: name + "/fact",
    sceneVerb: name + "/scene",
    predicateVerb: name + "/predicate",
    lawVerb: name + "/law",
    laws: name + "/laws",
    forkVerb: name + "/fork",
    mergeVerb: name + "/merge",
    dropVerb: name + "/drop",
    learnVerb: name + "/learn",
    causeVerb: name + "/cause",
    setupVerb: name + "/setup",
    sameVerb: name + "/same",
    reserveVerb: name + "/reserve",
    importVerb: name + "/import",
    declareVerb: name + "/declare",
    build: name + "/build",
    schedule: name + "/schedule",
    playVerb: name + "/play",
    compare: name + "/compare",
    branches: name + "/branches",
    review: name + "/review",
    at: name + "/at",
    brief: name + "/brief",
    stale: name + "/stale",
    overview: name + "/overview",
    contradictions: name + "/contradictions",
    check: name + "/check",
    vocabulary: name + "/vocabulary",
    knows: name + "/knows",
    gaps: name + "/gaps",
    reveals: name + "/reveals",
    reading: name + "/reading",
    timeline: name + "/timeline",
    holes: name + "/holes",
    why: name + "/why",
    ask: name + "/ask",
    solve: name + "/solve",
    plot: name + "/plot",
    probes: name + "/probes",
    mind: name + "/mind",
    stage: name + "/stage",
    wall: name + "/wall",
    said: name + "/said",
    viewpoint: name + "/viewpoint",
    contract: name + "/contract",
    cut: name + "/cut",
    move: name + "/move",
    lint: name + "/lint",
  };
}

export function claimType(id: string, identity: readonly string[], documentation: string): unknown {
  return { kind: "claim-type", id, version: "1", input: { identityDimensions: identity }, output: true, documentation };
}

/** A world's readers and operations read the whole world, so each asks what a long book read by
 * three readers needs. */
const WORLD_LIMITS = { timeLimitMs: 300_000, memoryLimitMb: 6144 };

export function operation(id: string, input: unknown, documentation: string, authority: string | null = null): unknown {
  return {
    kind: "operation",
    id,
    version: "1",
    input,
    output: true,
    documentation,
    effect: "write",
    authority,
    limits: WORLD_LIMITS,
  };
}

/** A reader marked public is listed by a surface outside `lab`: the tools a model starts from. */
export function reader(id: string, input: unknown, documentation: string, listed?: "public"): unknown {
  return {
    kind: "reader",
    id,
    version: "1",
    input,
    output: true,
    documentation,
    limits: WORLD_LIMITS,
    ...(listed === "public" ? { public: true } : {}),
  };
}

export const DECIMAL = /^-?\d+(\.\d+)?$/;

function optional(row: Record<string, unknown>, values: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string") {
      row[key] = value;
    }
  }
  return row;
}

/** Total over every record the fold applies: a claim naming no world yields none. */
export function storedRows(name: string, input: FoldInput): unknown {
  const id = ids(name);
  const kinds: Record<string, RowKind> = {
    [id.moment]: "moment",
    [id.single]: "fact",
    [id.multi]: "facts",
    [id.amount]: "amount",
    [id.scene]: "scene",
    [id.fork]: "fork",
    [id.merge]: "merge",
    [id.drop]: "drop",
    [id.learn]: "learn",
    [id.predicate]: "predicate",
    [id.cause]: "cause",
    [id.setup]: "setup",
    [id.law]: "law",
    [id.same]: "same",
    [id.reserve]: "reserve",
  };
  const kind = kinds[String(input.record["type"])];
  if (input.kind !== "claim" || kind === undefined) {
    return { rows: [] };
  }
  const stated = input.record["canonical"] as Record<string, unknown>;
  if (typeof stated["world"] !== "string") {
    return { rows: [] };
  }
  const row: Record<string, unknown> = {
    kind,
    world: stated["world"],
    correct: stated["correct"] === true ? 1 : 0,
    retract: stated["retract"] === true ? 1 : 0,
  };
  optional(row, {
    name: stated["name"],
    subject: stated["subject"],
    predicate: stated["predicate"],
    at: kind === "reserve" ? stated["from"] : stated["at"],
    value: kind === "predicate" ? stated["kind"] : kind === "law" ? stated["form"] : stated["value"],
    amount: stated["add"],
    note: kind === "predicate" || kind === "law" ? stated["means"] : stated["note"],
    until: stated["until"],
    within: stated["within"],
    telling: stated["telling"] === true ? "telling" : undefined,
    told: stated["order"],
    source: stated["source"],
    voice: kind === "scene" ? stated["pov"] : stated["voice"],
    cites: stated["cites"],
    question: stated["question"],
    knower: stated["knower"],
    teller: kind === "reserve" ? undefined : stated["from"],
    declared: stated["declared"],
    assume: stated["assume"],
    covered: stated["covered"],
    readings: stated["readings"],
  });
  if (kind === "merge") {
    row["name"] = stated["branch"];
    row["reads"] = JSON.stringify(stated["only"]);
    row["kept"] = JSON.stringify(stated["keep"] ?? []);
    row["yielded"] = JSON.stringify(stated["yield"] ?? []);
    if (typeof stated["over"] === "string") {
      row["note"] = stated["over"];
    }
  }
  if (Array.isArray(stated["bases"])) {
    row["bases"] = JSON.stringify(stated["bases"]);
  }
  if (Array.isArray(stated["after"])) {
    row["after"] = JSON.stringify(stated["after"]);
  }
  if (typeof stated["asOf"] === "number") {
    row["seen"] = String(stated["asOf"]);
  }
  if (Array.isArray(stated["reads"])) {
    row["reads"] = JSON.stringify(stated["reads"]);
  }
  if (Array.isArray(stated["states"])) {
    row["states"] = JSON.stringify(stated["states"]);
  }
  if (Array.isArray(stated["relies"])) {
    row["relies"] = JSON.stringify(stated["relies"]);
  }
  if (TELL_MODES.some((mode) => Array.isArray(stated[mode]))) {
    row["tells"] = JSON.stringify(Object.fromEntries(TELL_MODES.map((mode) => [mode, stated[mode] ?? []])));
  }
  if (Array.isArray(stated["because"])) {
    row["because"] = JSON.stringify(stated["because"]);
  }
  if (stated["chance"] === true) {
    row["chance"] = "chance";
  }
  if (typeof stated["terms"] === "object" && stated["terms"] !== null) {
    row["terms"] = JSON.stringify(stated["terms"]);
  }
  if (kind === "scene" && TERM_NAMES.some((term) => Array.isArray(stated[term]))) {
    row["terms"] = JSON.stringify(
      Object.fromEntries(TERM_NAMES.flatMap((term) => (Array.isArray(stated[term]) ? [[term, stated[term]]] : []))),
    );
  }
  if (kind === "moment" && ["on", "gap", "gaps", "lasts"].some((key) => stated[key] !== undefined)) {
    row["terms"] = JSON.stringify(
      Object.fromEntries(["on", "gap", "gaps", "lasts"].flatMap((key) => (key in stated ? [[key, stated[key]]] : []))),
    );
  }
  return { rows: [row] };
}

/** The records that stood at a place in the store: written before it and not yet retired. */
function standingAt(rows: readonly Row[], place: number): Row[] {
  return rows.filter((row) => row.written < place && (row.retired === null || row.retired >= place));
}

export function standingNow(rows: readonly Row[]): Row[] {
  return rows.filter((row) => row.retired === null);
}

/** Standing at a place in the store, or now where the place is `null`. */
export function standing(rows: readonly Row[], place: number | null): Row[] {
  return place === null ? standingNow(rows) : standingAt(rows, place);
}

/** Where a record was last asserted: restating identical content mints no record, only a new
 * attestation, and that is what relands a scene. */
export function lastSaid(row: Row): number {
  return Math.max(row.written, row.landed ?? row.written);
}

/** Where a row stands in its view: where a merge took it in, or where it was last said. */
export function effective(row: ViewRow): number {
  return row.adopted ?? lastSaid(row);
}

export function latestOf(rows: readonly Row[], kind: RowKind): Row | null {
  let latest: Row | null = null;
  for (const row of rows) {
    if (row.kind === kind && (latest === null || lastSaid(row) >= lastSaid(latest))) {
      latest = row;
    }
  }
  return latest;
}

/** Latest said under each key, since restating a moment, a scene or a cause replaces it. */
export function latestBy<R extends Row>(
  rows: readonly R[],
  kind: RowKind,
  keyOf: (row: R) => string | null,
): Map<string, R> {
  const keyed = new Map<string, R>();
  const at = (row: R): number => ("adopted" in row ? effective(row as unknown as ViewRow) : lastSaid(row));
  for (const row of rows) {
    const key = row.kind === kind ? keyOf(row) : null;
    const held = key === null ? undefined : keyed.get(key);
    if (key !== null && (held === undefined || at(row) >= at(held))) {
      keyed.set(key, row);
    }
  }
  return keyed;
}

export function latestByName<R extends Row>(rows: readonly R[], kind: RowKind): Map<string, R> {
  return latestBy(rows, kind, (row) => row.name);
}

/** Adds `value` to the list `map` holds under `key`, in place, so a long list is never copied. */
export function appendTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

export function byText(a: string | null, b: string | null): number {
  return (a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0;
}

export function isFact(row: Row): boolean {
  return row.kind === "fact" || row.kind === "facts" || row.kind === "amount";
}

/** The reader is no character: what it knows is what the telling has stated, by book position. */
export const READER = "reader";

export const TELL_MODES = ["asks", "hints", "reveals"] as const;

/** How a scene gives the reader a slot: it states it, reveals it, asks it, or hints at it. */
export type TellingMode = "states" | (typeof TELL_MODES)[number];

/** A term of a scene's contract: what holds as it opens, when it ends, and what it keeps back. */
export type Term = "before" | "after" | "keeps";

export const TERM_NAMES: readonly Term[] = ["before", "after", "keeps"];
