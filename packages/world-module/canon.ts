const KINDS = ["changes", "moves", "fixed", "once", "many", "amount"] as const;

/** How a predicate's facts read: one value that changes for a reason or freely, one for all time,
 * one never undone, several at once, or a running sum. */
export type DeclaredKind = (typeof KINDS)[number];

/** How many of a passage's readings must write a statement for it to count: any one, more than
 * read the passage for its predicate and did not, or every one that read for it. */
export const READINGS = ["any", "majority", "all"] as const;

export type Readings = (typeof READINGS)[number];

const LAW_FORMS = ["travel", "elapsed", "bound", "requires"] as const;

type LawForm = (typeof LAW_FORMS)[number];

interface Route {
  readonly from: string;
  readonly to: string;
  readonly takes: string;
  readonly oneway?: boolean;
}

/** One statement of a canon source, as the verb that lands it takes it, without its world. */
export type Statement =
  | {
      readonly kind: "moment";
      readonly name: string;
      readonly after?: readonly string[];
      readonly within?: string;
      readonly on?: string;
      readonly gap?: string;
      readonly gaps?: Readonly<Record<string, string>>;
      readonly lasts?: string;
      readonly telling?: boolean;
    }
  | {
      readonly kind: "predicate";
      readonly name: string;
      readonly shape: DeclaredKind;
      readonly means?: string;
      readonly assume?: "open";
      readonly covered?: string;
      readonly readings?: Readings;
    }
  | {
      readonly kind: "law";
      readonly name: string;
      readonly form: LawForm;
      readonly predicate: string;
      readonly value?: string;
      readonly routes: Route[];
      readonly terms: Readonly<Record<string, string | readonly string[]>>;
    }
  | { readonly kind: "same"; readonly of: "subject" | "predicate"; readonly alias: string; readonly as: string }
  | { readonly kind: "rank"; readonly order: readonly string[] }
  | {
      readonly kind: "event";
      readonly name: string;
      readonly at: string;
      readonly place?: string;
      readonly with: string[];
      readonly sees: string[];
      readonly misses: string[];
    }
  | {
      readonly kind: "secret";
      readonly name: string;
      readonly at: string;
      readonly covers: readonly string[];
      readonly keepers: readonly string[];
      readonly closesAt?: string;
    }
  | {
      readonly kind: "clue";
      readonly secret: string;
      readonly at: string;
      readonly holder: string;
      readonly fragment: string;
    }
  | {
      readonly kind: "lie";
      readonly name: string;
      readonly at: string;
      readonly subject: string;
      readonly predicate: string;
      readonly value: string;
      readonly tellers: readonly string[];
      readonly audience: readonly string[];
    }
  | { readonly kind: "rule"; readonly name: string; readonly when: string; readonly require: string }
  | {
      readonly kind: "want";
      readonly name: string;
      readonly at: string;
      readonly wanter: string;
      readonly subject: string;
      readonly predicate: string;
      readonly value?: string;
      readonly by?: string;
    }
  | {
      readonly kind: "fact";
      readonly subject: string;
      readonly predicate: string;
      readonly at: string;
      readonly value?: string;
      readonly add?: string;
      readonly note?: string;
      readonly until?: string;
      readonly voice?: string;
      readonly cites?: string;
      readonly source?: string;
      /** The name a belief or a cause may call this fact by, as `@name`. */
      readonly label?: string;
      readonly face?: "public" | "private";
      /** The event whose block states it, which brings it about and shows it to who is there. */
      readonly by?: string;
    }
  | {
      readonly kind: "learn";
      readonly knower: string;
      readonly subject: string;
      readonly predicate: string;
      readonly at: string;
      readonly value?: string;
      readonly from?: string;
      readonly source?: string;
    }
  | {
      readonly kind: "cause";
      readonly subject: string;
      readonly predicate: string;
      readonly at: string;
      readonly value?: string;
      readonly because: readonly string[];
      readonly chance: boolean;
      readonly note?: string;
      readonly source?: string;
    }
  | {
      readonly kind: "scene";
      readonly name: string;
      readonly at: string;
      readonly order?: string;
      readonly pov?: string;
      readonly reads: string[];
      readonly relies: string[];
      readonly asks: string[];
      readonly hints: string[];
      readonly reveals: string[];
    }
  | {
      readonly kind: "setup";
      readonly subject: string;
      readonly predicate: string;
      readonly at: string;
      readonly value?: string;
      readonly note?: string;
      readonly source?: string;
    };

/** A statement and where it stands: its file, its line, and the line's own words. */
export interface Declared {
  readonly path: string;
  readonly line: number;
  readonly words: string;
  readonly statement: Statement;
  /** The moment of the `@moment` line above a line written without indentation, where it stands. */
  readonly under?: string;
}

/** A line the compiler could not read, and why. */
export interface Problem {
  readonly path: string;
  readonly line: number;
  readonly words: string;
  readonly problem: string;
}

/** What one source file declares, and the world it names, if it names one. */
export interface Compiled {
  readonly path: string;
  readonly world: string | null;
  readonly declared: Declared[];
  readonly problems: Problem[];
}

class LineProblem extends Error {}

/** The line without its comment: a `#` opening the line or after a space, outside quotes. */
function uncommented(line: string): string {
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"') {
      quoted = !quoted;
    }
    if (char === "#" && !quoted && (index === 0 || /\s/.test(line[index - 1] as string))) {
      return line.slice(0, index);
    }
  }
  return line;
}

/** Splits on `separator` outside quotes. */
function split(line: string, separator: string): string[] {
  const found: string[] = [];
  let quoted = false;
  let from = 0;
  for (let index = 0; index < line.length; index++) {
    if (line[index] === '"') {
      quoted = !quoted;
    }
    if (line[index] === separator && !quoted) {
      found.push(line.slice(from, index));
      from = index + 1;
    }
  }
  found.push(line.slice(from));
  return found.map((part) => part.trim());
}

function parts(line: string): string[] {
  return split(line, ";");
}

/** A value as written, its quotes taken off where one quoted string is the whole of it. */
function unquoted(value: string): string {
  const trimmed = value.trim();
  return /^"[^"]*"$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

function listOf(text: string): string[] {
  return split(text, ",").filter((item) => item !== "");
}

const NAME = /^[^\s;=#@]+$/;

/** A name as a canon line writes it: quoted where a space or a mark would split it. */
export function written(name: string): string {
  return NAME.test(name) ? name : '"' + name + '"';
}

function nameOf(word: string | undefined, what: string): string {
  const name = word === undefined ? "" : unquoted(word);
  if (name === "" || (!word?.startsWith('"') && !NAME.test(name))) {
    throw new LineProblem(what + " needs a name");
  }
  return name;
}

/** `key value` attributes after the first `;`, each once. */
function attributesOf(rest: readonly string[], allowed: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of rest) {
    if (part === "") {
      continue;
    }
    const space = part.search(/\s/);
    const key = space < 0 ? part : part.slice(0, space);
    const value = space < 0 ? "" : unquoted(part.slice(space + 1));
    if (!allowed.includes(key)) {
      throw new LineProblem(
        "; " +
          key +
          " is no attribute here: this line takes " +
          allowed.map((each) => "; " + each).join(", ") +
          '; a value holding ; goes in double quotes, as x.look = "tall; lean"',
      );
    }
    if (found.has(key)) {
      throw new LineProblem("; " + key + " is given twice");
    }
    found.set(key, value);
  }
  return found;
}

/** `subject.predicate`: the predicate is the last dotted word, so a subject may hold dots. */
function slotOf(text: string): { readonly subject: string; readonly predicate: string } {
  const trimmed = unquoted(text);
  const dot = trimmed.lastIndexOf(".");
  const subject = dot < 0 ? "" : trimmed.slice(0, dot).trim();
  const predicate = dot < 0 ? "" : trimmed.slice(dot + 1).trim();
  if (subject === "" || unquoted(subject).includes('"') || !/^[\p{L}\p{N}_-]+$/u.test(predicate)) {
    throw new LineProblem(
      'expected subject.predicate, as ida.in, and read "' +
        trimmed +
        '"; a predicate is one word after the last dot, and a subject is quoted whole, as "the brewer".in',
    );
  }
  if (!subject.startsWith('"') && subject.split(/[\s.]+/).includes("learns")) {
    throw new LineProblem(
      'read "' + trimmed + '" as a subject holding learns: a learning reads knower learns subject.predicate = value',
    );
  }
  return { subject: unquoted(subject), predicate };
}

/** A cause as the cause verb takes it: `subject/predicate[=value]`, or `knower:` before it. */
function becauseOf(item: string): string {
  const named = /^(?:([^:]+):\s*)?(@\S+)$/.exec(item.trim());
  if (named !== null) {
    return (named[1] === undefined ? "" : named[1].trim() + ":") + named[2];
  }
  if (/\slearns\s/.test(item)) {
    throw new LineProblem(
      "a belief acted on reads knower: subject.predicate = value, as tamsin: ansel.rank = acquitted",
    );
  }
  const colon = item.indexOf(":");
  const knower = colon < 0 ? "" : item.slice(0, colon).trim();
  const fact = colon < 0 ? item : item.slice(colon + 1);
  const equals = fact.indexOf("=");
  const slot = (() => {
    try {
      return slotOf(equals < 0 ? fact : fact.slice(0, equals));
    } catch (error) {
      throw new LineProblem(
        (error as Error).message +
          '; a cause whose value holds a comma puts it in double quotes, as x.in = "Docks, east"',
      );
    }
  })();
  const value = equals < 0 ? "" : "=" + unquoted(fact.slice(equals + 1));
  if (knower !== "" && value === "") {
    throw new LineProblem(
      "a belief acted on names its value: " + knower + ": " + slot.subject + "." + slot.predicate + "=…",
    );
  }
  return (knower === "" ? "" : knower + ":") + slot.subject + "/" + slot.predicate + value;
}

const MOMENT_KEYS = ["after", "within", "on", "gap", "lasts", "telling"];

function momentOf(line: string): Statement {
  const [rest = "", ...more] = parts(line);
  // A note on a moment is for the reader of the file, as a comment is.
  attributesOf(more, ["note"]);
  const words = rest.split(/\s+/).filter((word) => word !== "");
  const name = nameOf(words[0], "a moment");
  const terms = new Map<string, string[]>();
  let key: string | null = null;
  for (const word of words.slice(1)) {
    if (MOMENT_KEYS.includes(word)) {
      if (terms.has(word)) {
        throw new LineProblem("moment " + name + " gives " + word + " twice");
      }
      key = word;
      terms.set(word, []);
      continue;
    }
    if (key === null || key === "telling") {
      throw new LineProblem(
        'moment takes a name, then any of: after <moments>, within <moment>, on <date>, gap <time>, lasts <time>, telling; read "' +
          word +
          '"',
      );
    }
    terms.get(key)?.push(word);
  }
  const one = (field: string): string | undefined => {
    const given = terms.get(field);
    if (given === undefined) {
      return undefined;
    }
    if (given.length !== 1) {
      throw new LineProblem("moment " + name + ": " + field + " takes one word");
    }
    return given[0];
  };
  const listed = terms.has("after") ? listOf((terms.get("after") ?? []).join(" ")) : undefined;
  if (listed !== undefined && listed.length === 0) {
    throw new LineProblem("moment " + name + ": after names the moments it comes after");
  }
  const gaps: Record<string, string> = {};
  const after = listed?.map((item) => {
    const own = /^(\S+)\s*\+\s*(\S+)$/.exec(item);
    if (own === null) {
      if (/\s/.test(item)) {
        throw new LineProblem(
          "moment " + name + ": after reads " + item + "; a gap of its own after one moment is written plaza +7d",
        );
      }
      return item;
    }
    gaps[own[1] as string] = own[2] as string;
    return own[1] as string;
  });
  const within = one("within");
  const on = one("on");
  const gap = one("gap");
  const lasts = one("lasts");
  return {
    kind: "moment",
    name,
    ...(after === undefined ? {} : { after }),
    ...(within === undefined ? {} : { within }),
    ...(on === undefined ? {} : { on }),
    ...(gap === undefined ? {} : { gap }),
    ...(Object.keys(gaps).length === 0 ? {} : { gaps }),
    ...(lasts === undefined ? {} : { lasts }),
    ...(terms.has("telling") ? { telling: true } : {}),
  };
}

function predicateOf(rest: string): Statement {
  const [head, ...more] = parts(rest);
  const words = (head ?? "").split(/\s+/).filter((word) => word !== "");
  const name = nameOf(words[0], "a predicate");
  const shape = (words[1] ?? "changes") as DeclaredKind;
  if (!KINDS.includes(shape) || words.length > 2) {
    throw new LineProblem(
      "predicate " + name + " is one of: " + KINDS.join(", ") + "; read " + words.slice(1).join(" "),
    );
  }
  const attributes = attributesOf(more, ["means", "assume", "covered", "readings"]);
  const means = attributes.get("means");
  const assume = attributes.get("assume");
  if (assume !== undefined && assume !== "open") {
    throw new LineProblem("; assume takes open, for a predicate whose record is not yet whole; read " + assume);
  }
  const covered = attributes.get("covered");
  if (covered !== undefined && assume === undefined) {
    throw new LineProblem("; covered names where an open predicate was read through: give it ; assume open");
  }
  const readings = attributes.get("readings");
  if (readings !== undefined && !(READINGS as readonly string[]).includes(readings)) {
    throw new LineProblem(
      "; readings is one of " +
        READINGS.join(", ") +
        ": how many of the readings of a passage must write a statement; read " +
        readings,
    );
  }
  return {
    kind: "predicate",
    name,
    shape,
    ...(means === undefined ? {} : { means }),
    ...(assume === undefined ? {} : { assume }),
    ...(covered === undefined ? {} : { covered }),
    ...(readings === undefined ? {} : { readings: readings as Readings }),
  };
}

const LAW_KEYS: Readonly<Record<LawForm, readonly string[]>> = {
  travel: ["apart", "where", "means"],
  elapsed: ["since", "unit", "where", "means"],
  bound: ["least", "most", "where", "means"],
  requires: ["needs", "excludes", "where", "means"],
};

const LISTED = ["where", "needs", "excludes"];

function lawOf(rest: string): Statement {
  const colon = rest.indexOf(":");
  if (colon < 0) {
    throw new LineProblem("a law reads: law <name>: <travel|elapsed|bound|requires> <predicate>, then ; terms");
  }
  const name = nameOf(rest.slice(0, colon).trim(), "a law");
  const [head, ...more] = parts(rest.slice(colon + 1));
  const words = (head ?? "").split(/\s+/).filter((word) => word !== "");
  const form = words[0] as LawForm;
  if (!LAW_FORMS.includes(form) || words.length !== 2) {
    throw new LineProblem("law " + name + " reads <" + LAW_FORMS.join("|") + "> <predicate>, then ; terms");
  }
  const bound = words[1] as string;
  const equals = bound.indexOf("=");
  if (equals >= 0 && form !== "requires") {
    throw new LineProblem("law " + name + ": only a requires law binds one value, as casts=fire");
  }
  const attributes = attributesOf(more, LAW_KEYS[form]);
  const terms: Record<string, string | string[]> = {};
  for (const [key, value] of attributes) {
    terms[key] = LISTED.includes(key) ? listOf(value).map((item) => item.replace(/\s*=\s*/, "=")) : value;
  }
  if (form === "elapsed" && terms["since"] === undefined) {
    throw new LineProblem("law " + name + ": an elapsed law counts ; since <predicate>, as ; since born");
  }
  return {
    kind: "law",
    name,
    form,
    predicate: equals < 0 ? bound : bound.slice(0, equals),
    ...(equals < 0 ? {} : { value: bound.slice(equals + 1) }),
    routes: [],
    terms,
  };
}

const ROUTE = /^(.+?)\s+(--|->)\s+(.+?)\s+(\S+)$/;

function sameOf(rest: string): Statement {
  const predicate = rest.startsWith("predicate ");
  const body = predicate ? rest.slice("predicate ".length) : rest;
  const equals = body.indexOf("=");
  if (equals < 0) {
    throw new LineProblem("same reads: same <alias> = <name>, or same predicate <alias> = <name>");
  }
  const alias = unquoted(body.slice(0, equals));
  const as = unquoted(body.slice(equals + 1));
  if (alias === "" || as === "") {
    throw new LineProblem("same names both the alias and the name it files under");
  }
  return { kind: "same", of: predicate ? "predicate" : "subject", alias, as };
}

/** `@name`, a fact a `; name` line gives a name to. */
function labelOf(word: string): string {
  if (!/^@[^\s;=#@]+$/.test(word)) {
    throw new LineProblem("a named fact is called by @ and its one-word name, as @first-kiss");
  }
  return word;
}

function learnOf(knowerText: string, rest: string, at: string): Statement {
  const [head, ...more] = parts(rest);
  if (head?.startsWith("@")) {
    const from = attributesOf(more, ["from"]).get("from");
    return {
      kind: "learn",
      knower: unquoted(knowerText),
      subject: "",
      predicate: "",
      at,
      value: labelOf(head),
      ...(from === undefined ? {} : { from }),
    };
  }
  const equals = (head ?? "").indexOf("=");
  const slot = slotOf(equals < 0 ? (head ?? "") : (head ?? "").slice(0, equals));
  const said = equals < 0 ? undefined : (head ?? "").slice(equals + 1).trim();
  const value = said === undefined ? undefined : said.startsWith("@") ? said : unquoted(said);
  const from = attributesOf(more, ["from"]).get("from");
  return {
    kind: "learn",
    knower: unquoted(knowerText),
    ...slot,
    at,
    ...(value === undefined ? {} : { value }),
    ...(from === undefined ? {} : { from }),
  };
}

const AMOUNT = /^(.+?)\s+([+-])\s*(\d+(?:\.\d+)?)$/;

const FACT_KEYS = ["until", "voice", "from", "note", "because", "chance", "planted", "name", "face"];

/** A fact line, and the cause and setup its attributes add. */
function factOf(line: string, at: string): Statement[] {
  const [head, ...more] = parts(line);
  const attributes = attributesOf(more, FACT_KEYS);
  const amount = AMOUNT.exec(head ?? "");
  const equals = (head ?? "").indexOf("=");
  const unjoined = /^(\S*\.[\p{L}\p{N}_-]+)\s+([^=+-].*)$/u.exec(head ?? "");
  if (amount === null && equals < 0 && unjoined !== null) {
    throw new LineProblem("a value follows =: write " + unjoined[1] + " = " + unjoined[2]);
  }
  const slot = slotOf(
    amount !== null ? (amount[1] as string) : equals < 0 ? (head ?? "") : (head ?? "").slice(0, equals),
  );
  const value = amount === null && equals >= 0 ? unquoted((head ?? "").slice(equals + 1)) : undefined;
  if (value === "") {
    throw new LineProblem(slot.subject + "." + slot.predicate + " = names no value; a flag is written without =");
  }
  const add = amount === null ? undefined : (amount[2] === "-" ? "-" : "") + (amount[3] as string);
  const note = attributes.get("note");
  if (note !== undefined && add === undefined) {
    throw new LineProblem(
      "; note tells two amounts at one moment apart; a fact happens at its moment, so put it under a moment on its own date",
    );
  }
  const until = attributes.get("until");
  const voice = attributes.get("voice");
  const cites = attributes.get("from");
  if (cites === "") {
    throw new LineProblem("; from names where the author's material says it, as ; from picture mara-1.jpg");
  }
  const label = attributes.get("name");
  if (label !== undefined && !NAME.test(label)) {
    throw new LineProblem("; name gives the fact one word a belief calls it by, as ; name first-kiss");
  }
  const face = attributes.get("face");
  if (face !== undefined && face !== "public" && face !== "private") {
    throw new LineProblem("; face is public, what a pair shows others, or private, what only the pair knows");
  }
  if (face !== undefined && !slot.subject.includes("+")) {
    throw new LineProblem("; face belongs to a relation, a subject naming its pair as ana+tom");
  }
  const fact: Statement = {
    kind: "fact",
    ...slot,
    at,
    ...(value === undefined ? {} : { value }),
    ...(add === undefined ? {} : { add, note: note ?? "" }),
    ...(until === undefined ? {} : { until }),
    ...(voice === undefined ? {} : { voice }),
    ...(cites === undefined ? {} : { cites }),
    ...(label === undefined ? {} : { label }),
    ...(face === undefined ? {} : { face: face as "public" | "private" }),
  };
  const told = value === undefined ? {} : { value };
  const because = attributes.get("because");
  const chance = attributes.has("chance");
  const planted = attributes.get("planted");
  if (because !== undefined && chance) {
    throw new LineProblem("a fact comes about ; because of something, or by ; chance, not both");
  }
  if (because !== undefined && listOf(because).length === 0) {
    throw new LineProblem("; because names what brings it about, as ; because tobias.owes");
  }
  const cause: Statement[] =
    because === undefined && !chance
      ? []
      : [
          {
            kind: "cause",
            ...slot,
            at,
            ...told,
            because: listOf(because ?? "").map(becauseOf),
            chance,
            ...(add === undefined && note !== undefined ? { note } : {}),
          },
        ];
  const setup: Statement[] =
    planted === undefined
      ? []
      : [{ kind: "setup", ...slot, at, ...told, ...(planted === "" ? {} : { note: planted }) }];
  return [fact, ...cause, ...setup];
}

/** `event <name> at <moment> [in <place>]`, whose block names who is there and what it changes. */
function eventOf(rest: string): Statement & { readonly kind: "event" } {
  const head = /^(\S+)\s+at\s+(\S+)(?:\s+in\s+(.+))?$/.exec(rest);
  if (head === null) {
    throw new LineProblem("an event reads: event <name> at <moment> [in <place>]");
  }
  return {
    kind: "event",
    name: nameOf(head[1], "an event"),
    at: nameOf(head[2], "an event's moment"),
    ...(head[3] === undefined ? {} : { place: unquoted(head[3]) }),
    with: [],
    sees: [],
    misses: [],
  };
}

/** A line inside an event block: who takes part, sees it or is there and misses it, or else
 * what the event brings about, at its moment. */
function eventLine(event: Statement & { readonly kind: "event" }, words: string): Statement[] {
  const space = words.search(/\s/);
  const first = space < 0 ? words : words.slice(0, space);
  if (first === "with" || first === "sees" || first === "misses") {
    event[first].push(...listOf(words.slice(first.length)).map(unquoted));
    return [];
  }
  return statementAt(words, event.at).map((statement) =>
    statement.kind === "fact" ? { ...statement, by: event.name } : statement,
  );
}

/** `secret <name>: <facts> ; keepers <who> [; closes-at <n>]`: facts only the keepers may know,
 * from this moment. */
function secretOf(rest: string, at: string): Statement {
  const colon = rest.indexOf(":");
  if (colon < 0) {
    throw new LineProblem("a secret reads: secret <name>: <subject.predicate[ = value]>, … ; keepers <who>, …");
  }
  const [head, ...more] = parts(rest.slice(colon + 1));
  const covers = listOf(head ?? "").map((item) => keyOf(item, "may"));
  const attributes = attributesOf(more, ["keepers", "closes-at"]);
  const keepers = attributes.get("keepers");
  if (covers.length === 0 || keepers === undefined) {
    throw new LineProblem("a secret names the facts it hides and ; keepers, who may know them");
  }
  const closesAt = attributes.get("closes-at");
  if (closesAt !== undefined && !/^[1-9][0-9]*$/.test(closesAt)) {
    throw new LineProblem("; closes-at is how many clues close the secret: a whole number, 1 or more");
  }
  return {
    kind: "secret",
    name: nameOf(rest.slice(0, colon).trim(), "a secret"),
    at,
    covers,
    keepers: listOf(keepers).map(unquoted),
    ...(closesAt === undefined ? {} : { closesAt }),
  };
}

/** `clue <secret>: <holder> ; has <fragment>`: a fragment of a secret held from this moment, which
 * is evidence of it and never knowledge of it. */
function clueOf(rest: string, at: string): Statement {
  const colon = rest.indexOf(":");
  const [head, ...more] = parts(colon < 0 ? "" : rest.slice(colon + 1));
  const fragment = attributesOf(more, ["has"]).get("has");
  if (colon < 0 || fragment === undefined || fragment === "") {
    throw new LineProblem("a clue reads: clue <secret>: <holder> ; has <fragment>");
  }
  return {
    kind: "clue",
    secret: nameOf(rest.slice(0, colon).trim(), "a clue's secret"),
    at,
    holder: nameOf((head ?? "").trim(), "a clue's holder"),
    fragment,
  };
}

/** `lie <name>: subject.predicate = value ; by <tellers> [; to <audience>]`, told here. */
function lieOf(rest: string, at: string): Statement {
  const colon = rest.indexOf(":");
  const [head, ...more] = parts(colon < 0 ? "" : rest.slice(colon + 1));
  const equals = (head ?? "").indexOf("=");
  if (colon < 0 || equals < 0) {
    throw new LineProblem("a lie reads: lie <name>: subject.predicate = value ; by <tellers> ; to <audience>");
  }
  const attributes = attributesOf(more, ["by", "to"]);
  const by = attributes.get("by");
  if (by === undefined) {
    throw new LineProblem("a lie names who tells it: ; by <who>, …");
  }
  return {
    kind: "lie",
    name: nameOf(rest.slice(0, colon).trim(), "a lie"),
    at,
    ...slotOf((head ?? "").slice(0, equals)),
    value: unquoted((head ?? "").slice(equals + 1)),
    tellers: listOf(by).map(unquoted),
    audience: listOf(attributes.get("to") ?? "").map(unquoted),
  };
}

/** `rule <name>: whenever <conditions> ; require <conditions>`, checked at every moment. */
function ruleOf(rest: string): Statement {
  const colon = rest.indexOf(":");
  const [head, ...more] = parts(colon < 0 ? "" : rest.slice(colon + 1));
  const require = attributesOf(more, ["require"]).get("require");
  const when = /^whenever\s+(.+)$/.exec(head ?? "")?.[1];
  if (colon < 0 || when === undefined || require === undefined || require === "") {
    throw new LineProblem("a rule reads: rule <name>: whenever <conditions> ; require <conditions>");
  }
  return { kind: "rule", name: nameOf(rest.slice(0, colon).trim(), "a rule"), when, require };
}

/** `want <name>: <who> wants subject.predicate[ = value] [; by <moment>]`, open from here. */
function wantOf(rest: string, at: string): Statement {
  const colon = rest.indexOf(":");
  const [head, ...more] = parts(colon < 0 ? "" : rest.slice(colon + 1));
  const wants = /^(.+?)\s+wants\s+(.+)$/.exec(head ?? "");
  if (colon < 0 || wants === null) {
    throw new LineProblem("a want reads: want <name>: <who> wants subject.predicate = value ; by <moment>");
  }
  const aim = wants[2] as string;
  const equals = aim.indexOf("=");
  const by = attributesOf(more, ["by"]).get("by");
  return {
    kind: "want",
    name: nameOf(rest.slice(0, colon).trim(), "a want"),
    at,
    wanter: unquoted(wants[1] as string),
    ...slotOf(equals < 0 ? aim : aim.slice(0, equals)),
    ...(equals < 0 ? {} : { value: unquoted(aim.slice(equals + 1)) }),
    ...(by === undefined ? {} : { by }),
  };
}

const SCENE_KEYS = ["at", "order", "pov"];

function sceneOf(rest: string): Statement & { readonly kind: "scene" } {
  const words = rest.split(/\s+/).filter((word) => word !== "");
  const name = nameOf(words[0], "a scene");
  const terms = new Map<string, string>();
  for (let index = 1; index < words.length; index += 2) {
    const key = words[index] as string;
    const value = words[index + 1];
    if (!SCENE_KEYS.includes(key) || value === undefined || terms.has(key)) {
      throw new LineProblem("a scene reads: scene <name> at <moment> [order <position>] [pov <character>]");
    }
    terms.set(key, value);
  }
  const at = terms.get("at");
  if (at === undefined) {
    throw new LineProblem("scene " + name + " happens at a moment: scene " + name + " at <moment>");
  }
  const order = terms.get("order");
  const pov = terms.get("pov");
  return {
    kind: "scene",
    name,
    at,
    ...(order === undefined ? {} : { order }),
    ...(pov === undefined ? {} : { pov }),
    reads: [],
    relies: [],
    asks: [],
    hints: [],
    reveals: [],
  };
}

/** `subject.predicate[ = value]` as a scene's lists spell it, subject/predicate[=value]. */
function keyOf(text: string, valued: "never" | "may" | "must"): string {
  const equals = text.indexOf("=");
  if (equals >= 0 && valued === "never") {
    throw new LineProblem("this line names a fact, not its value: drop the = and what follows");
  }
  if (equals < 0 && valued === "must") {
    throw new LineProblem("reveals names the value told, as reveals ida.in = Marlow");
  }
  const slot = slotOf(equals < 0 ? text : text.slice(0, equals));
  return slot.subject + "/" + slot.predicate + (equals < 0 ? "" : "=" + unquoted(text.slice(equals + 1)));
}

/** A line inside a scene block: what the scene leans on or tells the reader, or else a statement
 * the scene tells, at the scene's moment. */
function sceneLine(scene: Statement & { readonly kind: "scene" }, words: string): Statement[] {
  const space = words.search(/\s/);
  const first = space < 0 ? words : words.slice(0, space);
  const rest = space < 0 ? "" : words.slice(space + 1).trim();
  if (first === "uses") {
    scene.reads.push(...listOf(rest).map((item) => (item.includes(".") ? keyOf(item, "never") : unquoted(item))));
    return [];
  }
  if (first === "relies") {
    const colon = rest.indexOf(":");
    if (colon < 0) {
      throw new LineProblem("relies names who acts on what: relies ida: tobias.in = Marlow");
    }
    scene.relies.push(unquoted(rest.slice(0, colon)) + ":" + keyOf(rest.slice(colon + 1), "may"));
    return [];
  }
  if (first === "asks" || first === "hints") {
    scene[first].push(keyOf(rest, "never"));
    return [];
  }
  if (first === "reveals") {
    scene.reveals.push(keyOf(rest, "must"));
    return [];
  }
  return statementAt(words, scene.at).map((statement) => ({ ...statement, source: "scene:" + scene.name }));
}

const BLOCK_ENDS = [
  "world",
  "moment",
  "predicate",
  "law",
  "same",
  "rank",
  "scene",
  "event",
  "rule",
  "secret",
  "clue",
  "lie",
  "want",
];

/** The lines of a file the compiler reads: every line of a canon file, and in Markdown only those
 * inside ```canon fences, each with its line number in the file. */
function canonLines(path: string, text: string): [number, string][] {
  const lines = text.split(/\r?\n/);
  if (!path.endsWith(".md")) {
    return lines.map((line, index) => [index + 1, line]);
  }
  const kept: [number, string][] = [];
  let inside = false;
  lines.forEach((line, index) => {
    const fence = /^\s*(```|~~~)\s*(\S*)/.exec(line);
    if (fence !== null) {
      inside = !inside && fence[2] === "canon";
      return;
    }
    if (inside) {
      kept.push([index + 1, line]);
    }
  });
  return kept;
}

/** Reads one source file into its statements and the lines it could not read; pure, total. */
export function compileSource(path: string, text: string): Compiled {
  const declared: Declared[] = [];
  const problems: Problem[] = [];
  let world: string | null = null;
  let at: string | null = null;
  let law: { routes: Route[] } | null = null;
  let scene: (Statement & { readonly kind: "scene" }) | null = null;
  let event: (Statement & { readonly kind: "event" }) | null = null;
  for (const [line, raw] of canonLines(path, text)) {
    const words = uncommented(raw).trim();
    if (words === "") {
      continue;
    }
    const place = { path, line, words };
    try {
      const route = law === null ? null : ROUTE.exec(words);
      if (law !== null && route !== null) {
        law.routes.push({
          from: unquoted(route[1] as string),
          to: unquoted(route[3] as string),
          takes: route[4] as string,
          ...(route[2] === "->" ? { oneway: true } : {}),
        });
        continue;
      }
      law = null;
      const space = words.search(/\s/);
      const first = space < 0 ? words : words.slice(0, space);
      const rest = space < 0 ? "" : words.slice(space + 1).trim();
      const add = (statement: Statement): void => {
        declared.push({ ...place, statement });
      };
      if (BLOCK_ENDS.includes(first) || first.startsWith("@")) {
        scene = null;
        event = null;
      }
      if (first === "hole" || first === "fill") {
        // An open question and its answer are read by Stave alone, and land nothing.
        continue;
      }
      if (first === "world") {
        // The vocabularies a world line names after `uses` are Stave's to read.
        const named = nameOf(rest.split(/\s+uses\s+/)[0]?.trim(), "world");
        if (world !== null && world !== named) {
          throw new LineProblem("this file already names world " + world);
        }
        world = named;
      } else if (first === "moment") {
        add(momentOf(rest));
      } else if (first === "predicate") {
        add(predicateOf(rest));
      } else if (first === "law") {
        const stated = lawOf(rest);
        law = stated as { routes: Route[] };
        add(stated);
      } else if (first === "same") {
        add(sameOf(rest));
      } else if (first === "event") {
        const opened = eventOf(rest);
        event = opened;
        add(opened);
      } else if (first === "rule") {
        add(ruleOf(rest));
      } else if (["secret", "clue", "lie", "want"].includes(first) && at === null) {
        throw new LineProblem("a " + first + " starts at a moment: put @<moment> on a line above it");
      } else if (first === "secret") {
        add(secretOf(rest, at as string));
      } else if (first === "clue") {
        add(clueOf(rest, at as string));
      } else if (first === "lie") {
        add(lieOf(rest, at as string));
      } else if (first === "want") {
        add(wantOf(rest, at as string));
      } else if (first === "rank") {
        const order = listOf(rest);
        if (order.length < 2) {
          throw new LineProblem("rank orders two kinds of source or more, highest first: rank author, picture, turn");
        }
        add({ kind: "rank", order });
      } else if (first === "scene") {
        const opened = sceneOf(rest);
        scene = opened;
        add(opened);
      } else if (first.startsWith("@")) {
        const moment = nameOf(first.slice(1), "@ names a moment and");
        if (rest === "") {
          at = moment;
        } else {
          statementAt(rest, moment).forEach(add);
        }
      } else if (scene !== null) {
        sceneLine(scene, words).forEach(add);
      } else if (event !== null) {
        eventLine(event, words).forEach(add);
      } else {
        if (at === null) {
          throw new LineProblem("no moment for this line: put @<moment> on a line above it, or before it");
        }
        const under = /^\s/.test(raw) ? {} : { under: at };
        for (const statement of statementAt(words, at)) {
          declared.push({ ...place, statement, ...under });
        }
      }
    } catch (error) {
      if (!(error instanceof LineProblem)) {
        throw error;
      }
      problems.push({ ...place, problem: error.message });
    }
  }
  return { path, world, declared, problems };
}

/** A statement placed at a moment: a learning or a fact, with what its attributes add. */
function statementAt(words: string, at: string): Statement[] {
  const learns = /^(.+?)\s+learns\s+(.+)$/.exec(words);
  if (learns !== null && !(learns[1] as string).includes(".")) {
    return [learnOf(learns[1] as string, learns[2] as string, at)];
  }
  return factOf(words, at);
}
