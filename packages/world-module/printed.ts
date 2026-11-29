import { appendTo, isFact, type ViewRow } from "./rows.ts";
import { clueOfValue } from "./story.ts";
import { isNarration } from "./words.ts";
import { speakingRows, stillSaid } from "./worlds.ts";

/** A world's records written as canon, and the record each line was written from. */
export interface Printed {
  readonly text: string;
  /** Where each line's record says it was stated, or the record itself, by line number from 1. */
  readonly places: readonly (string | null)[];
}

/** The predicates a reified thing's own facts are stated by, which its own line writes. */
const OWN = new Set([
  "happens",
  "takes-part",
  "witness",
  "misses",
  "covers",
  "keeper",
  "closes-at",
  "clue",
  "lie-of",
  "lie-value",
  "teller",
  "rule-when",
  "rule-require",
  "wanted-by",
  "aims-at",
  "wanted-until",
]);

function json<T>(text: string | null, empty: T): T {
  return text === null ? empty : (JSON.parse(text) as T);
}

/** A value as a canon line reads it back: quoted where its text would end or split the line. */
function quoted(value: string, inList = false): string {
  const plain = value === value.trim() && value !== "" && !/[;#"]/.test(value) && !value.startsWith("@");
  return plain && !(inList && value.includes(",")) ? value : '"' + value + '"';
}

/** A subject as a slot reads it back: quoted where a space or a mark would split the slot. */
function subjectOf(name: string): string {
  return /^[^\s;=#@",:]+$/.test(name) ? name : '"' + name + '"';
}

/** `subject/predicate[=value]`, as the records keep a fact named in a list, as a canon ref. */
function ref(key: string): string {
  const colon = key.indexOf(":");
  const knower = colon >= 0 && colon < key.indexOf("/") ? key.slice(0, colon) + ": " : "";
  const rest = knower === "" ? key : key.slice(colon + 1);
  const slash = rest.indexOf("/");
  const equals = rest.indexOf("=", slash);
  const slot = subjectOf(rest.slice(0, slash)) + "." + rest.slice(slash + 1, equals < 0 ? undefined : equals);
  return knower + slot + (equals < 0 ? "" : " = " + quoted(rest.slice(equals + 1), true));
}

function slotKey(subject: string | null, predicate: string | null, at: string | null, value: string | null): string {
  return [subject, predicate, at, value ?? ""].join("\u0000");
}

class Writer {
  readonly lines: string[] = [];
  readonly places: (string | null)[] = [null];

  constructor(private readonly sources: ReadonlyMap<string, string | null>) {}

  line(text: string, record: string | null = null): void {
    this.lines.push(text);
    this.places.push(record === null ? null : (this.sources.get(record) ?? record));
  }
}

const DECLARED_ONCE = new Set(["moment", "scene", "predicate", "law"]);

/** Writes one world's view as the canon a reader of the files would read: a reified thing's own
 * facts back as its event, secret, lie, rule or want, and causes and setups on their facts. */
export function printWorld(world: string, all: readonly ViewRow[]): Printed {
  // A correction or retraction silences what its slot said before it, and says nothing itself.
  const learned = speakingRows(all.filter((row) => row.kind === "learn"));
  const speaking = new Set([...stillSaid(all.filter(isFact)), ...learned.filter((row) => row.retract === 0)]);
  // A moment, scene, predicate or law declared again speaks as its latest record alone.
  const latest = new Map<string, ViewRow>();
  for (const row of all.filter((each) => DECLARED_ONCE.has(each.kind))) {
    latest.set(row.kind + "\u0000" + row.name, row);
  }
  const current = (row: ViewRow): boolean =>
    !DECLARED_ONCE.has(row.kind) || (latest.get(row.kind + "\u0000" + row.name) === row && row.retract === 0);
  const view = all.filter((row) => current(row) && (!(isFact(row) || row.kind === "learn") || speaking.has(row)));
  const out = new Writer(
    new Map(view.map((row) => [row.record, row.source?.startsWith("scene:") ? null : row.source])),
  );
  out.line("world " + world);
  const own = (row: ViewRow): boolean => isFact(row) && OWN.has(row.predicate as string);
  const things = new Map<string, ViewRow[]>();
  for (const row of view.filter(own)) {
    appendTo(things, row.subject as string, row);
  }
  const taken = new Set<ViewRow>();
  const of = (rows: readonly ViewRow[], predicate: string): ViewRow[] =>
    rows.filter((row) => row.predicate === predicate);
  for (const row of view) {
    if (row.kind === "predicate" && !OWN.has(row.name as string)) {
      const means = row.note === null ? "" : " ; means " + quoted(row.note);
      const assume =
        (row.assume === null ? "" : " ; assume " + row.assume) +
        (row.covered === null ? "" : " ; covered " + row.covered);
      const readings = row.readings === null ? "" : " ; readings " + row.readings;
      out.line("predicate " + row.name + " " + row.value + means + assume + readings, row.record);
    }
  }
  const momentNames = new Set(view.flatMap((row) => (row.kind === "moment" ? [row.name as string] : [])));
  // A step of a moment prints as its own `@moment/n` heading, never as a moment of its own.
  const step = (name: string): boolean => {
    const slash = name.lastIndexOf("/");
    return slash > 0 && momentNames.has(name.slice(0, slash)) && /^\d+$/.test(name.slice(slash + 1));
  };
  for (const row of view.filter((each) => each.kind === "moment" && !step(each.name as string))) {
    const terms = json<{ on?: string; gap?: string; gaps?: Record<string, string>; lasts?: string }>(row.terms, {});
    const after = json<string[]>(row.after, [])
      .filter((m) => !step(m))
      .map((m) => m + (terms.gaps?.[m] === undefined ? "" : " +" + terms.gaps[m]));
    const words = [
      "moment " + row.name,
      after.length === 0 ? "" : "after " + after.join(", "),
      row.within === null ? "" : "within " + row.within,
      terms.on === undefined ? "" : "on " + terms.on,
      terms.gap === undefined ? "" : "gap " + terms.gap,
      terms.lasts === undefined ? "" : "lasts " + terms.lasts,
      row.telling === null ? "" : "telling",
    ];
    out.line(words.filter((word) => word !== "").join(" "), row.record);
  }
  for (const row of view.filter((each) => each.kind === "law")) {
    const { routes = [], ...terms } = json<{
      routes?: { from: string; to: string; takes: string; oneway?: boolean }[];
    }>(row.terms, {}) as { routes?: { from: string; to: string; takes: string; oneway?: boolean }[] } & Record<
      string,
      unknown
    >;
    const { value, ...rest } = terms as Record<string, unknown>;
    const attributes = Object.entries(rest).map(
      ([key, given]) => " ; " + key + " " + (Array.isArray(given) ? given.join(", ") : String(given)),
    );
    const means = row.note === null ? "" : " ; means " + quoted(row.note);
    const equals = value === undefined ? "" : "=" + quoted(String(value));
    out.line(
      "law " + row.name + ": " + row.value + " " + row.predicate + equals + attributes.join("") + means,
      row.record,
    );
    for (const route of routes) {
      out.line(
        "  " + route.from + (route.oneway === true ? " -> " : " -- ") + route.to + " " + route.takes,
        row.record,
      );
    }
  }
  for (const row of view.filter((each) => each.kind === "same")) {
    out.line(
      "same " +
        (row.subject === null ? "predicate " : "") +
        quoted(row.subject ?? (row.predicate as string)) +
        " = " +
        quoted(row.value as string),
      row.record,
    );
  }
  for (const [name, rows] of things) {
    const when = of(rows, "rule-when")[0];
    const require = of(rows, "rule-require")[0];
    if (when !== undefined && require !== undefined) {
      out.line("rule " + name + ": whenever " + when.value + " ; require " + require.value, when.record);
    }
  }
  const causes = new Map<string, ViewRow>();
  const setups = new Map<string, ViewRow>();
  for (const row of view) {
    if (row.kind === "cause") {
      causes.set(slotKey(row.subject, row.predicate, row.at, row.value), row);
    }
    if (row.kind === "setup") {
      setups.set(slotKey(row.subject, row.predicate, row.at, row.value), row);
    }
  }
  const events = [...things].filter(([, rows]) => of(rows, "happens").length > 0);
  const eventOf = new Map<string, string>();
  const skippedLearns = new Set<ViewRow>();
  const learnsOf = (knower: string, subject: string, predicate: string, at: string, value: string | null): ViewRow[] =>
    view.filter(
      (row) =>
        row.kind === "learn" &&
        row.knower === knower &&
        row.subject === subject &&
        row.predicate === predicate &&
        row.at === at &&
        (row.value ?? null) === value,
    );
  for (const [name, rows] of events) {
    const at = (of(rows, "happens")[0] as ViewRow).at as string;
    const effects = view.filter((row) => {
      const cause = causes.get(slotKey(row.subject, row.predicate, row.at, row.value));
      return (
        isFact(row) && !own(row) && cause !== undefined && json<string[]>(cause.because, []).includes(name + "/happens")
      );
    });
    for (const effect of effects) {
      eventOf.set(slotKey(effect.subject, effect.predicate, effect.at, effect.value), name);
    }
    for (const row of rows.filter(
      (each) => each.at === at && ["happens", "takes-part", "witness", "misses"].includes(each.predicate as string),
    )) {
      taken.add(row);
    }
    for (const row of view.filter(
      (each) => isFact(each) && each.subject === name && each.predicate === "in" && each.at === at,
    )) {
      taken.add(row);
    }
    const present = [...of(rows, "takes-part"), ...of(rows, "witness")].map((row) => row.value as string);
    const missing = of(rows, "misses").map((row) => row.value as string);
    for (const who of present.filter((each) => !missing.includes(each))) {
      for (const learned of learnsOf(who, name, "happens", at, null)) {
        skippedLearns.add(learned);
      }
      for (const effect of effects) {
        for (const learned of learnsOf(who, effect.subject as string, effect.predicate as string, at, effect.value)) {
          skippedLearns.add(learned);
        }
      }
    }
  }
  const privateFaces = new Set<string>();
  for (const [name, rows] of things) {
    const tellers = of(rows, "teller").map((row) => row.value as string);
    const lie = of(rows, "lie-of")[0];
    for (const row of [...of(rows, "rule-when"), ...of(rows, "rule-require")]) {
      taken.add(row);
    }
    const wanted = of(rows, "wanted-by")[0];
    for (const row of wanted === undefined ? [] : [wanted, ...of(rows, "aims-at"), ...of(rows, "wanted-until")]) {
      taken.add(row);
    }
    const covers = of(rows, "covers");
    for (const row of covers) {
      taken.add(row);
    }
    for (const row of of(rows, "keeper").filter((each) => covers.some((c) => c.at === each.at))) {
      taken.add(row);
    }
    for (const row of covers.length === 0 ? [] : [...of(rows, "closes-at"), ...of(rows, "clue")]) {
      taken.add(row);
    }
    if (lie !== undefined) {
      for (const row of [lie, ...of(rows, "lie-value"), ...of(rows, "teller")]) {
        taken.add(row);
      }
      const [subject, predicate] = (lie.value as string).split("/") as [string, string];
      const value = of(rows, "lie-value")[0]?.value ?? null;
      for (const row of view) {
        if (
          row.kind === "learn" &&
          row.teller === (tellers[0] ?? null) &&
          row.subject === subject &&
          row.predicate === predicate &&
          row.at === lie.at &&
          row.value === value
        ) {
          skippedLearns.add(row);
        }
      }
    }
    if (name.includes("+")) {
      for (const covered of of(rows, "covers")) {
        privateFaces.add(covered.value as string);
      }
    }
  }
  const moments = view.filter((row) => row.kind === "moment").map((row) => row.name as string);
  const once = new Set(
    view.filter((row) => row.kind === "predicate" && row.value === "once").map((row) => row.name as string),
  );
  const factLine = (row: ViewRow): string => {
    const slot = subjectOf(row.subject as string) + "." + row.predicate;
    const head =
      row.kind === "amount"
        ? slot + ((row.amount as string).startsWith("-") ? " - " + (row.amount as string).slice(1) : " + " + row.amount)
        : row.value === null || (once.has(row.predicate as string) && row.value === "yes")
          ? slot
          : slot + " = " + quoted(row.value);
    const key = slotKey(row.subject, row.predicate, row.at, row.value);
    const cause = causes.get(key);
    const because = json<string[]>(cause?.because ?? null, []).filter((item) => item !== eventOf.get(key) + "/happens");
    const setup = setups.get(key);
    const face =
      row.voice !== null && row.voice === row.subject && (row.subject as string).includes("+")
        ? "public"
        : privateFaces.has(row.subject + "/" + row.predicate + (row.value === null ? "" : "=" + row.value))
          ? "private"
          : null;
    const attributes = [
      row.until === null ? "" : "until " + row.until,
      isNarration(row.voice) || face === "public" ? "" : "voice " + row.voice,
      row.cites === null ? "" : "from " + row.cites,
      row.note === null || row.note === "" ? "" : "note " + quoted(row.note),
      because.length === 0 ? "" : "because " + because.map(ref).join(", "),
      cause?.chance === null || cause === undefined ? "" : "chance",
      setup === undefined ? "" : "planted " + (setup.note === null ? "" : quoted(setup.note)),
      face === null ? "" : "face " + face,
    ];
    return [head, ...attributes.filter((each) => each !== "")].join(" ; ");
  };
  const learnLine = (row: ViewRow): string => {
    const value = row.value === null ? "" : " = " + quoted(row.value);
    const from = row.teller === null ? "" : " ; from " + row.teller;
    return (
      subjectOf(row.knower as string) +
      " learns " +
      subjectOf(row.subject as string) +
      "." +
      row.predicate +
      value +
      from
    );
  };
  const scenes = new Set(view.filter((row) => row.kind === "scene").map((row) => row.name));
  // A line told in a scene the view no longer holds is still canon, and prints with its moment.
  const inScene = (row: ViewRow): string | null => {
    const scene = row.source?.startsWith("scene:") ? row.source.slice(6) : null;
    return scene !== null && scenes.has(scene) ? scene : null;
  };
  const rowsAt = new Map<string, ViewRow[]>();
  for (const row of view) {
    if (typeof row.at === "string") {
      const list = rowsAt.get(row.at);
      if (list === undefined) {
        rowsAt.set(row.at, [row]);
      } else {
        list.push(row);
      }
    }
  }
  const dated = new Set(["covers", "clue", "lie-of", "wanted-by"]);
  const thingsAt = new Map<string, [string, ViewRow[]][]>();
  for (const [name, rows] of things) {
    if (name.includes("+")) {
      continue;
    }
    for (const at of new Set(rows.flatMap((row) => (dated.has(row.predicate as string) ? [row.at] : [])))) {
      if (typeof at === "string") {
        appendTo(thingsAt, at, [name, rows]);
      }
    }
  }
  for (const moment of moments) {
    const block: [string, string | null][] = [];
    for (const row of rowsAt.get(moment) ?? []) {
      if (inScene(row) !== null) {
        continue;
      }
      if ((isFact(row) || row.kind === "amount") && !taken.has(row)) {
        if (eventOf.has(slotKey(row.subject, row.predicate, row.at, row.value))) {
          continue;
        }
        block.push(["  " + factLine(row), row.record]);
      }
      if (row.kind === "learn" && !skippedLearns.has(row)) {
        block.push(["  " + learnLine(row), row.record]);
      }
    }
    for (const [name, rows] of thingsAt.get(moment) ?? []) {
      const covers = of(rows, "covers").filter((row) => row.at === moment);
      if (covers.length > 0) {
        const keepers = of(rows, "keeper")
          .filter((row) => row.at === moment)
          .map((row) => row.value as string);
        const listed = keepers.length === 0 ? "" : " ; keepers " + keepers.join(", ");
        const closes = of(rows, "closes-at").find((row) => row.at === moment);
        block.push([
          "  secret " +
            name +
            ": " +
            covers.map((row) => ref(row.value as string)).join(", ") +
            listed +
            (closes === undefined ? "" : " ; closes-at " + closes.value),
          (covers[0] as ViewRow).record,
        ]);
      }
      for (const row of of(rows, "clue").filter((each) => each.at === moment && taken.has(each))) {
        const { holder, fragment } = clueOfValue(row.value as string);
        block.push(["  clue " + name + ": " + holder + " ; has " + quoted(fragment), row.record]);
      }
      const lie = of(rows, "lie-of").find((row) => row.at === moment);
      if (lie !== undefined) {
        const value = of(rows, "lie-value")[0]?.value ?? "";
        const tellers = of(rows, "teller").map((row) => row.value as string);
        const audience = view
          .filter((row) => skippedLearns.has(row) && row.at === moment && row.teller === (tellers[0] ?? null))
          .filter((row) => (lie.value as string) === row.subject + "/" + row.predicate)
          .map((row) => row.knower as string);
        const by = tellers.length === 0 ? "" : " ; by " + tellers.join(", ");
        const to = audience.length === 0 ? "" : " ; to " + [...new Set(audience)].join(", ");
        block.push(["  lie " + name + ": " + ref((lie.value as string) + "=" + value) + by + to, lie.record]);
      }
      const wanted = of(rows, "wanted-by").find((row) => row.at === moment);
      if (wanted !== undefined) {
        const aim = of(rows, "aims-at")[0]?.value ?? "";
        const until = of(rows, "wanted-until")[0]?.value;
        const by = until === undefined || until === null ? "" : " ; by " + until;
        block.push(["  want " + name + ": " + wanted.value + " wants " + ref(aim) + by, wanted.record]);
      }
    }
    if (block.length > 0) {
      out.line("@" + moment);
      for (const [text, record] of block) {
        out.line(text, record);
      }
    }
  }
  for (const [name, rows] of events) {
    const happens = of(rows, "happens")[0] as ViewRow;
    const place = view.find((row) => taken.has(row) && row.subject === name && row.predicate === "in");
    out.line(
      "event " + name + " at " + happens.at + (place === undefined ? "" : " in " + quoted(place.value as string)),
      happens.record,
    );
    for (const [word, predicate] of [
      ["with", "takes-part"],
      ["sees", "witness"],
      ["misses", "misses"],
    ] as const) {
      const who = of(rows, predicate).map((row) => row.value as string);
      if (who.length > 0) {
        out.line("  " + word + " " + who.join(", "), (of(rows, predicate)[0] as ViewRow).record);
      }
    }
    for (const row of view) {
      if (
        (isFact(row) || row.kind === "amount") &&
        eventOf.get(slotKey(row.subject, row.predicate, row.at, row.value)) === name
      ) {
        out.line("  " + factLine(row), row.record);
      }
    }
  }
  for (const row of view.filter((each) => each.kind === "scene")) {
    const words = [
      "scene " + row.name + " at " + row.at,
      row.told === null ? "" : "order " + row.told,
      row.voice === null ? "" : "pov " + row.voice,
    ];
    out.line(words.filter((word) => word !== "").join(" "), row.record);
    const reads = json<string[]>(row.reads, []);
    if (reads.length > 0) {
      out.line(
        "  uses " + reads.map((item) => (item.includes("/") ? ref(item) : quoted(item, true))).join(", "),
        row.record,
      );
    }
    for (const relied of json<string[]>(row.relies, [])) {
      out.line("  relies " + ref(relied), row.record);
    }
    const tells = json<Record<string, string[]>>(row.tells, {});
    for (const mode of ["asks", "hints", "reveals"]) {
      for (const told of tells[mode] ?? []) {
        out.line("  " + mode + " " + ref(told), row.record);
      }
    }
    for (const stated of view) {
      if ((isFact(stated) || stated.kind === "amount") && inScene(stated) === row.name) {
        out.line("  " + factLine(stated), stated.record);
      }
      if (stated.kind === "learn" && !skippedLearns.has(stated) && inScene(stated) === row.name) {
        out.line("  " + learnLine(stated), stated.record);
      }
    }
  }
  const declared = new Set(view.filter((row) => row.kind === "predicate").map((row) => row.name as string));
  const used = new Map<string, string>();
  for (const row of view) {
    const written = (isFact(row) || row.kind === "amount") && !taken.has(row);
    if ((written || row.kind === "learn") && !declared.has(row.predicate as string)) {
      const kind = row.kind === "facts" ? "many" : row.kind === "amount" ? "amount" : "changes";
      used.set(row.predicate as string, used.get(row.predicate as string) ?? kind);
    }
    for (const relied of row.kind === "scene" ? json<string[]>(row.relies, []) : []) {
      const predicate = relied.slice(relied.indexOf("/") + 1).split("=")[0] as string;
      if (!declared.has(predicate) && !used.has(predicate)) {
        used.set(predicate, "changes");
      }
    }
  }
  for (const [predicate, kind] of [...used].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.line("predicate " + predicate + " " + kind);
  }
  return { text: out.lines.join("\n") + "\n", places: out.places };
}
