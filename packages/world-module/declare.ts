import { compileSource, type Declared, type DeclaredKind, type Problem } from "./canon.ts";
import { lawPlan, lawRefusal, momentRefusal } from "./laws.ts";
import {
  causePlan,
  factPlan,
  learnPlan,
  momentPlan,
  type Planned,
  predicatePlan,
  samePlan,
  scenePlan,
  setupPlan,
} from "./plans.ts";
import { recordLine } from "./prose.ts";
import { causeRefusal, factRefusal, learnRefusal, sameRefusal, sceneRefusal } from "./refusals.ts";
import {
  appendTo,
  byText,
  COLUMNS,
  isFact,
  type ReaderCall,
  type Row,
  type StoredRow,
  storedRows,
  type ViewRow,
} from "./rows.ts";
import { lowered } from "./story.ts";
import { entryOf, kindsOf, spelling, typos } from "./vocabulary.ts";
import { bySaid, overrideKey, speaking, stillSaid, type Worlds } from "./worlds.ts";

interface SourcesInput {
  readonly world: string;
  readonly sources: readonly string[];
}

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** One point filled for a call: every installed module's answer at it, by module and id. */
export interface Filled {
  readonly point: string;
  readonly answers: readonly { readonly module: string; readonly id: string; readonly output: unknown }[];
}

export type SourcedCall = ReaderCall<SourcesInput> & {
  readonly files?: readonly SourceFile[];
  readonly filled?: readonly Filled[];
};

type Verb = "moment" | "predicate" | "law" | "same" | "fact" | "learn" | "cause" | "setup" | "scene";

/** One verb call a declaration compiles to: what it lands, and the line that states it. */
export interface Landing {
  readonly verb: Verb;
  readonly input: { readonly world: string } & Record<string, unknown>;
  readonly from: Declared | null;
  readonly change: "new" | "changes" | "unsays";
  /** What an unsaying takes back, as the record it unsays reads. */
  readonly was?: string;
}

/** A world as its canon files declare it, and what declaring them would land. */
export interface Compilation {
  readonly world: string;
  readonly files: readonly string[];
  readonly skipped: readonly { readonly path: string; readonly world: string }[];
  readonly declared: readonly Declared[];
  readonly problems: readonly Problem[];
  /** Each line a higher source states otherwise at its slot, by the line it yields to. */
  readonly overruled: readonly { readonly line: string; readonly words: string; readonly by: string }[];
  readonly landings: readonly Landing[];
  readonly unchanged: number;
  /** The records of lines the world already holds as written, which a declaring asserts again. */
  readonly held: readonly string[];
  /** In a partial reading, the held facts on a predicate it states that it did not state alike. */
  readonly disputed: readonly string[];
  readonly partial: boolean;
  /** Where each declared row stands, by its file and what it states. */
  readonly places: ReadonlyMap<string, string>;
}

export const CANON_SUFFIXES = [".canon", ".md"];

function verbPlan(name: string, verb: Verb, input: Record<string, unknown>): Planned {
  const plans: Record<Verb, (name: string, input: never) => unknown> = {
    moment: momentPlan,
    predicate: predicatePlan,
    law: lawPlan,
    same: samePlan,
    fact: factPlan,
    learn: learnPlan,
    cause: causePlan,
    setup: setupPlan,
    scene: scenePlan,
  };
  return plans[verb](name, input as never) as Planned;
}

function verbRefused(verb: Verb, input: Record<string, unknown>): string | null {
  const refusals: Partial<Record<Verb, (input: never) => string | null>> = {
    moment: momentRefusal,
    law: lawRefusal,
    same: sameRefusal,
    fact: factRefusal,
    learn: learnRefusal,
    cause: causeRefusal,
    scene: sceneRefusal,
  };
  return refusals[verb]?.(input as never) ?? null;
}

/** The rows a verb's input folds to, as the store would hold them once it lands, every column
 * the row leaves unsaid null as a query answers it. */
function foldedRows(name: string, verb: Verb, input: Record<string, unknown>): StoredRow[] {
  const unsaid = Object.fromEntries(COLUMNS.map((column) => [column, null]));
  return verbPlan(name, verb, input).put.flatMap((put) =>
    (
      storedRows(name, { kind: "claim", record: put["value"] as Record<string, unknown> }) as { rows: StoredRow[] }
    ).rows.map((row) => ({ ...unsaid, ...row }) as StoredRow),
  );
}

/** A JSON value with every object's keys in order, as the store's canonical form keeps them. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortedKeys);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortedKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** What a row states, apart from where it is told or declared and whether it corrects or unsays. */
export function rowSignature(row: Partial<Row> | StoredRow): string {
  const held = row as Record<string, unknown>;
  const kept: [string, unknown][] = [["kind", held["kind"]]];
  for (const column of COLUMNS) {
    const value = held[column];
    if (column !== "source" && column !== "declared" && value !== undefined && value !== null) {
      kept.push([column, typeof value === "string" && /^[[{]/.test(value) ? sortedKeys(JSON.parse(value)) : value]);
    }
  }
  return JSON.stringify(kept);
}

/** A statement as two readings of one event write it alike: a note is the reader's own label. */
function alikeSignature(row: Partial<Row> | StoredRow): string {
  return rowSignature({ ...row, note: null } as Partial<Row>);
}

export function located(at: Declared): string {
  return at.path + ":" + at.line;
}

/** Each step a line places itself at, `@dawn/2`, as a moment of its own after the step before
 * it, and every moment after the stepped one after its last step too. */
function withSteps(declared: readonly Declared[]): Declared[] {
  const moments = new Set(declared.flatMap((at) => (at.statement.kind === "moment" ? [at.statement.name] : [])));
  const steps = new Map<string, Map<number, Declared>>();
  for (const at of declared) {
    const said = at.statement as { readonly at?: string; readonly until?: string };
    for (const named of [said.at, said.until]) {
      const step = named === undefined || moments.has(named) ? null : /^(.+)\/(\d+)$/.exec(named);
      if (step === null || !moments.has(step[1] as string)) {
        continue;
      }
      const of = steps.get(step[1] as string) ?? new Map<number, Declared>();
      if (!of.has(Number(step[2]))) {
        of.set(Number(step[2]), at);
      }
      steps.set(step[1] as string, of);
    }
  }
  const last = (moment: string): string => moment + "/" + Math.max(...(steps.get(moment)?.keys() ?? []));
  return declared.flatMap((at) => {
    const said = at.statement;
    if (said.kind !== "moment") {
      return [at];
    }
    const after = said.after?.flatMap((before) => (steps.has(before) ? [before, last(before)] : [before]));
    const own = after === undefined ? at : { ...at, statement: { ...said, after } };
    const numbers = [...(steps.get(said.name)?.keys() ?? [])].sort((a, b) => a - b);
    return [
      own,
      ...numbers.map((number, index) => {
        const from = steps.get(said.name)?.get(number) as Declared;
        const before = index === 0 ? said.name : said.name + "/" + numbers[index - 1];
        return { ...from, statement: { kind: "moment" as const, name: said.name + "/" + number, after: [before] } };
      }),
    ];
  });
}

/** Where one cited source stands against another under the world's rank: above, below, or neither
 * where no rank orders them; within one kind, a later turn or date stands above an earlier. */
function outranks(order: readonly string[], a: string | undefined, b: string | undefined): number {
  if (a === undefined || b === undefined) {
    return 0;
  }
  const [kindA = "", ...restA] = a.split(/\s+/);
  const [kindB = "", ...restB] = b.split(/\s+/);
  const placeA = order.indexOf(kindA);
  const placeB = order.indexOf(kindB);
  if (placeA < 0 || placeB < 0) {
    return 0;
  }
  if (placeA !== placeB) {
    return placeB - placeA;
  }
  const [x, y] = [restA.join(" "), restB.join(" ")];
  if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
    return Number(x) - Number(y);
  }
  return /^\d{4}-\d{2}/.test(x) && /^\d{4}-\d{2}/.test(y) ? byText(x, y) : 0;
}

/** Facts stated two ways at one slot and moment, each yielding to the one source the world's
 * `rank` line puts above every other there; a slot no rank settles is left to the author. */
function overruledBy(
  declared: readonly Declared[],
  shapeOf: (predicate: string) => DeclaredKind | null,
): Map<Declared, Declared> {
  const order = declared.flatMap((at) => (at.statement.kind === "rank" ? [at.statement.order] : [])).at(-1);
  const found = new Map<Declared, Declared>();
  if (order === undefined) {
    return found;
  }
  const slots = new Map<string, Declared[]>();
  for (const at of declared) {
    const fact = at.statement;
    if (fact.kind !== "fact" || fact.add !== undefined || shapeOf(fact.predicate) === "many") {
      continue;
    }
    const key = [fact.subject, fact.predicate, fact.at, fact.voice ?? ""].join("\u0000");
    appendTo(slots, key, at);
  }
  const citing = (at: Declared): string | undefined => (at.statement as { readonly cites?: string }).cites;
  const statedValue = (at: Declared): string | undefined => (at.statement as { readonly value?: string }).value;
  for (const lines of slots.values()) {
    if (new Set(lines.map(statedValue)).size < 2) {
      continue;
    }
    const top = lines.find((line) =>
      lines.every(
        (other) => statedValue(other) === statedValue(line) || outranks(order, citing(line), citing(other)) > 0,
      ),
    );
    for (const line of top === undefined ? [] : lines) {
      if (statedValue(line) !== statedValue(top as Declared)) {
        found.set(line, top as Declared);
      }
    }
  }
  return found;
}

/** What a restating reading testifies: both, or only what it reads otherwise, its own lines
 * asserted when they landed. */
export type Testifies = "both" | "disputes";

/** The declarations of every file read for `world` against what the world holds: the lines it
 * cannot read, and the calls that would bring the world to what the files say. */
export function compileWorld(
  name: string,
  world: string,
  sources: readonly string[],
  files: readonly SourceFile[],
  worlds: Worlds,
  partial = false,
  over: readonly string[] = [],
  of: readonly string[] = [],
  testifies: Testifies = "both",
  readAt: readonly string[] = [],
): Compilation {
  const compiled = files.map((file) => compileSource(file.path, file.text));
  const mine = compiled.filter((each) => each.world === null || each.world === world);
  const skipped = compiled.flatMap((each) =>
    each.world === null || each.world === world ? [] : [{ path: each.path, world: each.world }],
  );
  const reified = lowered(mine.flatMap((each) => each.declared));
  const declared = withSteps(reified.declared);
  const problems: Problem[] = [...mine.flatMap((each) => each.problems), ...reified.problems];
  const problem = (at: Declared, text: string): void => {
    problems.push({ path: at.path, line: at.line, words: at.words, problem: text });
  };
  const view = worlds.view(world, null);
  const secrets = new Set([
    ...mine.flatMap((each) =>
      each.declared.flatMap((at) => (at.statement.kind === "secret" ? [at.statement.name] : [])),
    ),
    ...view.flatMap((row) => (isFact(row) && row.predicate === "covers" ? [row.subject as string] : [])),
  ]);
  for (const at of mine.flatMap((each) => each.declared)) {
    if (at.statement.kind === "clue" && !secrets.has(at.statement.secret)) {
      problem(
        at,
        "no secret is named " +
          at.statement.secret +
          ": a clue is a fragment of a declared secret; declare it with secret " +
          at.statement.secret +
          ": <facts> ; keepers <who>",
      );
    }
  }
  const shapes = new Map<string, Declared>();
  for (const at of declared) {
    if (at.statement.kind !== "predicate") {
      continue;
    }
    const before = shapes.get(at.statement.name);
    if (
      before !== undefined &&
      before.statement.kind === "predicate" &&
      before.statement.shape !== at.statement.shape
    ) {
      problem(
        at,
        "predicate " + at.statement.name + " is declared " + before.statement.shape + " at " + located(before),
      );
      continue;
    }
    shapes.set(at.statement.name, at);
  }
  const kinds = kindsOf(view);
  const shapeOf = (predicate: string): DeclaredKind | null => {
    const declaring = shapes.get(predicate)?.statement;
    if (declaring !== undefined && declaring.kind === "predicate") {
      return declaring.shape;
    }
    if (view.some((row) => row.kind === "facts" && row.predicate === predicate)) {
      return "many";
    }
    if (view.some((row) => row.kind === "amount" && row.predicate === predicate)) {
      return "amount";
    }
    return kinds.get(predicate) ?? null;
  };
  const overruled = overruledBy(declared, shapeOf);
  const moments = new Set([
    ...view.filter((row) => row.kind === "moment").map((row) => row.name as string),
    ...declared.flatMap((at) => (at.statement.kind === "moment" ? [at.statement.name] : [])),
  ]);
  const unknownMoment = (at: Declared, names: readonly (string | undefined)[]): boolean => {
    const missing = names.find((each) => each !== undefined && !moments.has(each));
    if (missing === undefined) {
      return false;
    }
    const near = [...moments].find((each) => typos(spelling(each), spelling(missing)) <= 2);
    problem(
      at,
      "no moment " +
        missing +
        (near === undefined ? ": declare it with a moment line" : ": did you mean " + near + "?"),
    );
    return true;
  };
  const wanted: {
    readonly verb: Verb;
    readonly input: Record<string, unknown> & { world: string };
    readonly from: Declared;
  }[] = [];
  const want = (at: Declared, verb: Verb, input: Record<string, unknown>): void => {
    const full = { world, ...input, declared: at.path };
    const refused = verbRefused(verb, full);
    if (refused !== null) {
      problem(at, refused.replace(/--([a-z]+)/g, "$1"));
      return;
    }
    wanted.push({ verb, input: full, from: at });
  };
  const added = new Map<string, Declared>();
  for (const at of declared) {
    const said = at.statement;
    switch (said.kind) {
      case "moment": {
        const { kind: _kind, ...moment } = said;
        if (!unknownMoment(at, [...(said.after ?? []), said.within])) {
          want(at, "moment", moment);
        }
        break;
      }
      case "predicate":
        if (shapes.get(said.name) === at) {
          want(at, "predicate", {
            name: said.name,
            kind: said.shape,
            ...(said.means === undefined ? {} : { means: said.means }),
            ...(said.assume === undefined ? {} : { assume: said.assume }),
            ...(said.covered === undefined ? {} : { covered: said.covered }),
            ...(said.readings === undefined ? {} : { readings: said.readings }),
          });
        }
        break;
      case "law": {
        if (said.form === "travel" && said.routes.length === 0 && said.terms["apart"] === undefined) {
          problem(at, "law " + said.name + " lists its routes on the lines under it, as: Kettleby -- Marlow 5h");
          break;
        }
        want(at, "law", {
          name: said.name,
          form: said.form,
          predicate: said.predicate,
          ...(said.value === undefined ? {} : { value: said.value }),
          ...(said.routes.length === 0 ? {} : { routes: said.routes }),
          ...said.terms,
        });
        break;
      }
      case "same":
        want(at, "same", { [said.of]: said.alias, as: said.as });
        break;
      case "fact": {
        if (overruled.has(at) || unknownMoment(at, [said.at, said.until])) {
          break;
        }
        const shape = shapeOf(said.predicate);
        const slot = said.subject + "." + said.predicate;
        if (said.add !== undefined && shape !== null && shape !== "amount") {
          problem(at, slot + " adds an amount, and predicate " + said.predicate + " is " + shape);
          break;
        }
        if (said.add === undefined && shape === "amount") {
          problem(at, said.predicate + " is an amount: write " + slot + " + 12, or - 12");
          break;
        }
        if (said.add !== undefined) {
          const amount = [at.path, said.subject, said.predicate, said.at, said.voice ?? "", said.note ?? ""];
          const before = added.get(amount.join("\u0000"));
          if (before !== undefined) {
            problem(
              at,
              slot +
                " adds again at " +
                said.at +
                " under the note of line " +
                before.line +
                ", which this line would replace: give each amount its own note, as ; note " +
                said.at +
                " pay 2",
            );
            break;
          }
          added.set(amount.join("\u0000"), at);
        }
        if (shape === "many" && said.value === undefined) {
          problem(at, said.predicate + " holds many values: name the one this line states, as " + slot + " = <value>");
          break;
        }
        const { kind: _kind, ...fact } = said;
        want(at, "fact", { ...fact, ...(shape === "many" ? { multi: true } : {}) });
        break;
      }
      case "learn": {
        if (!unknownMoment(at, [said.at])) {
          const { kind: _kind, ...learn } = said;
          want(at, "learn", learn);
        }
        break;
      }
      case "cause": {
        if (!unknownMoment(at, [said.at])) {
          const { kind: _kind, ...cause } = said;
          want(at, "cause", cause);
        }
        break;
      }
      case "setup": {
        if (!unknownMoment(at, [said.at])) {
          const { kind: _kind, ...setup } = said;
          want(at, "setup", setup);
        }
        break;
      }
      case "scene": {
        if (!unknownMoment(at, [said.at])) {
          const { kind: _kind, asks, hints, reveals, ...scene } = said;
          want(at, "scene", {
            ...scene,
            ...(asks.length === 0 ? {} : { asks }),
            ...(hints.length === 0 ? {} : { hints }),
            ...(reveals.length === 0 ? {} : { reveals }),
          });
        }
        break;
      }
    }
  }
  const covered = (path: string | null): boolean =>
    path !== null &&
    (files.some((file) => file.path === path) ||
      sources.some((source) => {
        const folder = source.replace(/^\.\//, "").replace(/\/+$/, "");
        return folder === "." || path.startsWith(folder + "/");
      }));
  // A fact stands per file, since two readings of one passage may state one slot two ways.
  const perValue = (row: Row): boolean =>
    (row.kind === "cause" || row.kind === "setup") && shapeOf(row.predicate as string) === "many";
  const keptKey = (row: Row, path: string | null = row.declared): string =>
    overrideKey(row) + (perValue(row) ? "\u0000" + (row.value ?? "") : "") + (isFact(row) ? "\u0000" + path : "");
  const testified = new Set(of);
  const own = worlds.mine(world, null);
  const slots = new Map<string, ViewRow[]>();
  for (const row of own) {
    appendTo(slots, keptKey(row), row);
  }
  const standingDeclared = [...slots.values()].flatMap((slot) => {
    const first = slot[0] as Row;
    const now = isFact(first) && first.kind !== "amount" ? speaking(slot) : bySaid(slot).slice(-1);
    return now.filter(
      (row) =>
        row.retract === 0 &&
        (covered(row.declared) || testified.has(row.declared as string)) &&
        !(row.kind === "same" && row.value === (row.subject ?? row.predicate)),
    );
  });
  const ownDeclared = standingDeclared.filter((row) => !testified.has(row.declared as string));
  const held = new Map(ownDeclared.map((row) => [row.declared + "\u0000" + rowSignature(row), row]));
  // What the other readings of the passage wrote, so a line written alike is theirs, one for one.
  const elsewhere = standingDeclared.filter((row) => testified.has(row.declared as string));
  const taken = new Set<string>();
  const heldElsewhere = (row: Partial<Row> | StoredRow): Row | undefined => {
    const exact = rowSignature(row);
    const alike = alikeSignature(row);
    const free = elsewhere.filter((each) => !taken.has(each.record));
    const found =
      free.find((each) => rowSignature(each) === exact) ?? free.find((each) => alikeSignature(each) === alike);
    if (found !== undefined) {
      taken.add(found.record);
    }
    return found;
  };
  const heldKeys = new Set(ownDeclared.map((row) => row.declared + "\u0000" + overrideKey(row)));
  const landings: Landing[] = [];
  const keptKeys = new Set<string>();
  const stated = new Map<string, { readonly at: Declared; readonly value: string | null }>();
  const places = new Map<string, string>();
  const usedAt = new Map<string, Declared[]>();
  let unchanged = 0;
  const restated = new Set<string>();
  const spoken = new Set<string>(over);
  const read = readAt.length === 0 ? null : new Set(readAt);
  for (const each of wanted) {
    const rows = foldedRows(name, each.verb, each.input);
    for (const row of rows) {
      if (isFact(row as unknown as Row) && typeof row.predicate === "string") {
        spoken.add(row.predicate);
      }
      places.set(each.from.path + "\u0000" + rowSignature(row), located(each.from));
      for (const named of namesUsed(row as unknown as Row)) {
        appendTo(usedAt, named, each.from);
      }
    }
    const keys = rows.map((row) => overrideKey(row as unknown as Row));
    for (const row of rows) {
      keptKeys.add(keptKey(row as unknown as Row, each.from.path));
    }
    if (each.verb === "fact") {
      const key = keys[0] as string;
      const before = stated.get(key);
      const value = (rows[0] as StoredRow).value ?? null;
      if (before !== undefined && before.value !== value && (rows[0] as StoredRow).kind === "fact") {
        problem(
          each.from,
          "this slot is already stated as " +
            (before.value ?? "set") +
            " at " +
            located(before.at) +
            "; say one value there, or give it ; until",
        );
        continue;
      }
      stated.set(key, { at: each.from, value });
    }
    const holding = rows.map((row) => held.get(each.from.path + "\u0000" + rowSignature(row)) ?? heldElsewhere(row));
    if (holding.every((row) => row !== undefined)) {
      unchanged++;
      for (const row of holding) {
        restated.add((row as Row).record);
      }
      continue;
    }
    for (const row of holding) {
      taken.delete(row?.record ?? "");
    }
    // Answering a later reading, a reading landed already: what it wrote lands nothing again.
    if (testifies === "disputes") {
      continue;
    }
    const corrects =
      each.verb === "fact" &&
      keys.some((key) => heldKeys.has(each.from.path + "\u0000" + key)) &&
      (rows[0] as StoredRow).kind === "fact";
    landings.push({
      verb: each.verb,
      input: corrects ? { ...each.input, correct: true } : each.input,
      from: each.from,
      change: corrects || keys.some((key) => heldKeys.has(each.from.path + "\u0000" + key)) ? "changes" : "new",
    });
  }
  const unsaid: Landing[] = [];
  // A partial reading states only some of a file's lines, so a line it leaves out is not gone.
  for (const row of partial ? [] : standingDeclared) {
    if (keptKeys.has(keptKey(row))) {
      continue;
    }
    const gone = { path: row.declared as string, line: 0, words: recordLine(row).trim(), problem: "" };
    if (row.kind === "predicate" || row.kind === "moment") {
      const named = row.kind + ":" + row.name;
      const using = [
        ...new Map((usedAt.get(named) ?? []).map((at) => [located(at), at])).values(),
        ...stillSaid(view.filter((each) => !covered(each.declared))).filter((each) => namesUsed(each).includes(named)),
      ];
      for (const use of using) {
        const at =
          "statement" in use
            ? { path: use.path, line: use.line, words: use.words }
            : { path: use.declared ?? gone.path, line: 0, words: recordLine(use).trim() };
        problems.push({
          ...at,
          problem:
            "uses " +
            row.kind +
            " " +
            row.name +
            ", whose declaration is gone from " +
            gone.path +
            ": declare it again, or name another " +
            row.kind +
            " here",
        });
      }
      if (using.length > 0) {
        continue;
      }
    }
    const unsay = unsayingOf(row, perValue(row));
    unsaid.push({
      verb: unsay.verb,
      input: { world, ...unsay.input, declared: row.declared },
      from: null,
      change: "unsays",
      was: gone.words,
    });
  }
  const order: readonly Verb[] = ["moment", "predicate", "law", "same", "fact", "learn", "cause", "setup", "scene"];
  const byVerb = (verb: Verb): Landing[] => landings.filter((landing) => landing.verb === verb);
  return {
    world,
    files: mine.map((each) => each.path),
    skipped,
    declared,
    problems: [...problems].sort((a, b) => byText(a.path, b.path) || a.line - b.line),
    overruled: [...overruled].map(([at, by]) => ({
      line: located(at),
      words: at.words,
      by: located(by) + " (from " + (by.statement as { readonly cites: string }).cites + ")",
    })),
    landings: [...order.slice(0, 4).flatMap(byVerb), ...unsaid, ...order.slice(4).flatMap(byVerb)],
    unchanged,
    partial,
    held: testifies === "disputes" ? [] : [...restated],
    disputed: partial
      ? (testified.size > 0 ? standingDeclared.filter((row) => testified.has(row.declared as string)) : ownDeclared)
          .filter(
            (row) =>
              isFact(row) &&
              spoken.has(row.predicate as string) &&
              !restated.has(row.record) &&
              (read === null || read.has(row.at as string)),
          )
          .map((row) => row.record)
      : [],
    places,
  };
}

/** The call that unsays a landed row whose line is gone, where its kind can be unsaid. */
function unsayingOf(row: Row, perValue: boolean): { readonly verb: Verb; readonly input: Record<string, unknown> } {
  const slot = { subject: row.subject, predicate: row.predicate, at: row.at, retract: true };
  if (row.kind === "fact") {
    return { verb: "fact", input: { ...slot, ...(row.voice === null ? {} : { voice: row.voice }) } };
  }
  if (row.kind === "facts") {
    return { verb: "fact", input: { ...slot, multi: true, value: row.value } };
  }
  if (row.kind === "amount") {
    return { verb: "fact", input: { ...slot, add: "0", note: row.note } };
  }
  if (row.kind === "law") {
    return { verb: "law", input: { name: row.name, form: row.value, predicate: row.predicate, retract: true } };
  }
  if (row.kind === "learn") {
    const learned = { knower: row.knower, subject: row.subject, predicate: row.predicate, at: row.at };
    return { verb: "learn", input: { ...learned, ...(row.value === null ? {} : { value: row.value }), retract: true } };
  }
  if (row.kind === "predicate") {
    return { verb: "predicate", input: { name: row.name, kind: row.value, retract: true } };
  }
  if (row.kind === "moment") {
    return { verb: "moment", input: { name: row.name, retract: true } };
  }
  if (row.kind === "scene") {
    return { verb: "scene", input: { name: row.name, at: row.at, retract: true } };
  }
  if (row.kind === "cause" || row.kind === "setup") {
    return { verb: row.kind, input: { ...slot, ...(perValue && row.value !== null ? { value: row.value } : {}) } };
  }
  const alias = (row.subject ?? row.predicate) as string;
  return {
    verb: "same",
    input: { ...(row.subject === null ? { predicate: alias } : { subject: alias }), as: alias },
  };
}

/** The predicates a row states, learns, binds, brings about or aliases, and the moments it is
 * placed at, ends at, sits within or follows, each named once as kind:name. */
function namesUsed(row: Row): string[] {
  const predicates =
    row.kind === "predicate"
      ? []
      : row.kind === "same"
        ? row.predicate === null
          ? []
          : [row.value as string]
        : row.predicate === null
          ? []
          : [row.predicate];
  const because = (JSON.parse(row.because ?? "[]") as string[]).flatMap((entry) => entryOf(entry)?.predicate ?? []);
  const moments =
    row.kind === "moment"
      ? [...(JSON.parse(row.after ?? "[]") as string[]), ...(row.within === null ? [] : [row.within])]
      : [row.at, row.until, row.within].filter((moment): moment is string => moment !== null);
  return [
    ...new Set([
      ...[...predicates, ...because].map((name) => "predicate:" + name),
      ...moments.map((name) => "moment:" + name),
    ]),
  ];
}

/** A text fragment naming a declaration's own words in its file, kept as its evidence. */
function citationOf(at: Declared): string {
  return at.path + "#:~:text=" + encodeURIComponent(at.words.replace(/\s+/g, " ")).replaceAll("-", "%2D");
}

/** Every landing as one plan, each record backed by the line that declares it. */
export function declarePlan(name: string, compilation: Compilation): unknown {
  const put: Record<string, unknown>[] = [];
  const attest: {
    readonly subject: { readonly put: number } | { readonly record: string };
    readonly purpose: string;
  }[] = [];
  for (const landing of compilation.landings) {
    const plan = verbPlan(name, landing.verb, landing.input);
    const offset = put.length;
    const readFrom = landing.from === null ? undefined : [citationOf(landing.from)];
    put.push(...plan.put.map((entry) => (readFrom === undefined ? entry : { ...entry, readFrom })));
    attest.push(...plan.attest.map((intent) => ({ ...intent, subject: { put: intent.subject.put + offset } })));
  }
  attest.push(...compilation.held.map((record) => ({ subject: { record }, purpose: "asserted" })));
  return { put, attest, needs: [] };
}

/** A further reader's testimony: its new statements put, lines held alike asserted, the rest
 * disputed; a line that would correct a held one is a dispute, never a fix. */
export function restatePlan(name: string, compilation: Compilation): unknown {
  const own = declarePlan(name, {
    ...compilation,
    landings: compilation.landings.filter(
      (landing) => (landing.verb === "fact" || landing.verb === "learn") && landing.change === "new",
    ),
    held: [],
  }) as { readonly put: unknown[]; readonly attest: unknown[] };
  return {
    put: own.put,
    attest: [
      ...own.attest,
      ...compilation.held.map((record) => ({ subject: { record }, purpose: "asserted" })),
      ...compilation.disputed.map((record) => ({ subject: { record }, purpose: "disputed" })),
    ],
    needs: [],
  };
}

/** The world once the compilation lands, every row its files declare placed at its line. */
export function declaredWorlds(name: string, compilation: Compilation, worlds: Worlds): Worlds {
  const next = worlds.next();
  const landed: Row[] = compilation.landings
    .flatMap((landing) => foldedRows(name, landing.verb, landing.input))
    .map(
      (row, index) =>
        ({
          ...Object.fromEntries(COLUMNS.map((column) => [column, null])),
          ...row,
          written: next + index,
          retired: null,
          landed: next + index,
        }) as Row,
    );
  return worlds.declaring(compilation.world, landed, (row) => {
    const at = row.declared === null ? undefined : compilation.places.get(row.declared + "\u0000" + rowSignature(row));
    return at === undefined ? null : row.source === null ? at : row.source + " at " + at;
  });
}
