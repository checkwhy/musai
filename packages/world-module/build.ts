import type { Problem } from "./canon.ts";
import { zoned } from "./clock.ts";
import { type Compilation, declaredWorlds, type Filled, type Landing, located, rowSignature } from "./declare.ts";
import { begins, breakLine, breaksOf, ends, fallsAfter, fallsOn, Lawbook, lawsOf, StoryClock, ZERO } from "./laws.ts";
import { type Finding, gapOfBook, lintOf, Manuscript } from "./lint.ts";
import { namesThatMayBeOne } from "./names.ts";
import { recordLine } from "./prose.ts";
import { isFact } from "./rows.ts";
import { type Brought, type Found, type FoundRow, type StaveChecks, staveChecks } from "./stave.ts";
import { readingsAsked, type Worlds } from "./worlds.ts";

/** Asked of the author, never counted against the world: two spellings may be two people. */
const NAMES = "names that may be one";

/** Statements the readings of their passage wrote differently: listed, counted toward nothing. */
const READINGS_GROUP = "readings";
const UNREAD_GROUP = "unread";

/** Each statement of the built files some reader read otherwise: how many readings wrote it, how
 * many did not, and whether its predicate's ; readings lets it count. */
function readingsOf(compilation: Compilation, worlds: Worlds): Found {
  const mine = worlds.mine(compilation.world, null);
  const asked = readingsAsked(mine);
  const counted = new Set(worlds.view(compilation.world, null).map((row) => row.record));
  const files = new Set(compilation.files);
  const rows = [
    ...new Map(
      mine
        .filter(
          (row) => isFact(row) && row.retract === 0 && files.has(row.declared as string) && (row.disputes ?? 0) > 0,
        )
        .map((row) => [row.record, row]),
    ).values(),
  ];
  const found = rows.map((row) => {
    const counts = counted.has(row.record);
    const at = compilation.places.get(row.declared + "\u0000" + rowSignature(row)) ?? (row.declared as string);
    const says =
      recordLine(row).trim() +
      ": " +
      (row.writings ?? 0) +
      " reading(s) wrote it, " +
      (row.disputes ?? 0) +
      " read the passage otherwise; under ; readings " +
      (asked.get(row.predicate as string) ?? "any") +
      (counts ? " it counts" : " it does not count");
    return { at, code: counts ? "settled" : "unsettled", says, restsOn: [] };
  });
  return { lines: found.map((each) => each.at + ": " + each.says), rows: found };
}

const UNREAD: StaveChecks = {
  checks: new Map(),
  disputes: { lines: [], rows: [] },
  views: new Map(),
  types: [],
  data: { findings: [], types: [] },
};

/** A problem as a person reads it: where, what is wrong, and the line's own words. */
export function problemLine(found: Problem): string {
  return (
    (found.line === 0 ? found.path : found.path + ":" + found.line) + ": " + found.problem + "\n    " + found.words
  );
}

const LOCATION = /[^\s(),]+\.(?:canon|md):\d+/g;

/** A check's findings, each led by the line of the first declaration it rests on, and each moment
 * or law it cites followed by the line that declares it. */
function locatedFindings(text: string, compilation: Compilation): string[] {
  const declaring = new Map<string, string>();
  for (const at of compilation.declared) {
    if (at.statement.kind === "moment" || at.statement.kind === "law") {
      declaring.set(at.statement.kind + " " + at.statement.name, located(at));
    }
  }
  const cited = (line: string): string => {
    const named = /^\s*-?\s*(moment|law) (\S+?)[:,]?(\s|$)/.exec(line);
    const at = named === null ? undefined : declaring.get(named[1] + " " + named[2]);
    return at === undefined || line.includes(at) ? line : line + " (" + at + ")";
  };
  const items: string[][] = [];
  for (const line of text.split("\n").slice(1)) {
    if (/^\s/.test(line) && items.length > 0) {
      (items.at(-1) as string[]).push(cited(line));
    } else {
      items.push([line]);
    }
  }
  return items.map((item) => {
    const moment = /breaks at (\S+?)[:,]/.exec(item[0] as string)?.[1];
    const facts = item.filter((line) => /stated at |\(narration|\(per /.test(line));
    const there = facts.filter((line) => moment !== undefined && line.includes(" at " + moment + ","));
    const where =
      [...there, ...facts].flatMap((line) => line.match(LOCATION) ?? []).at(there.length > 0 ? 0 : -1) ??
      item.join("\n").match(LOCATION)?.[0];
    const head = item[0] as string;
    return [(where === undefined ? "" : where + ": ") + head.replace(/^- /, ""), ...item.slice(1)].join("\n");
  });
}

/** Each lint finding led by the line declaring the scene it is found at; a finding at no scene,
 * such as a point of view's run, leads with nothing. */
function lintPlaces(findings: readonly Finding[], compilation: Compilation): (string | null)[] {
  const scenes = new Map<string, string>();
  const lines = new Set<string>();
  for (const at of compilation.declared) {
    lines.add(located(at));
    if (at.statement.kind === "scene") {
      scenes.set(at.statement.name, located(at));
    }
  }
  return findings.map((item) => {
    const own = item.source !== undefined && lines.has(item.source) ? item.source : undefined;
    return (item.scene === null ? own : (scenes.get(item.scene) ?? own)) ?? null;
  });
}

/** What every other module's state check found, by check, each check's findings in one list. */
export function answerBuild(
  name: string,
  compilation: Compilation,
  worlds: Worlds,
  files: readonly { path: string; text: string }[],
  filled: readonly Filled[],
  placesOf: () => ReadonlyMap<string, string>,
  checks?: readonly string[],
): unknown {
  const world = compilation.world;
  const declared = declaredWorlds(name, compilation, worlds);
  const brought = filled.flatMap((fill) => fill.answers.map((answer) => answer.output as Brought));
  // Unread lines and disagreeing readings are found with no Stave program read and no lint.
  const unchecked = checks !== undefined && checks.every((check) => check === READINGS_GROUP || check === UNREAD_GROUP);
  const stave = unchecked
    ? UNREAD
    : staveChecks(
        compilation,
        files,
        brought,
        declared.view(world, null),
        placesOf(),
        checks === undefined ? undefined : new Set(checks),
      );
  const findings: { readonly check: string; readonly found: readonly string[]; readonly data: unknown }[] = [];
  const push = (check: string, found: Found | undefined): void => {
    findings.push({ check, found: found?.lines ?? [], data: { rows: found?.rows ?? [] } });
  };
  for (const check of ["laws", "contradictions"]) {
    push(check, stave.checks.get(check));
  }
  push("disputes, where a character says otherwise", stave.disputes);
  push("holes", stave.checks.get("holes"));
  push("plot", stave.checks.get("plot"));
  push("story order", stave.checks.get("story-order"));
  const listed = new Set(["laws", "contradictions", "holes", "plot", "story-order"]);
  push("story", stave.checks.get("story"));
  for (const [group, found] of stave.checks) {
    if (!listed.has(group) && group !== "story") {
      push(group, found);
    }
  }
  for (const [title, found] of stave.views) {
    push(title, found);
  }
  push(NAMES, unchecked ? undefined : namesThatMayBeOne(declared.view(world, null), compilation.declared));
  push(READINGS_GROUP, readingsOf(compilation, worlds));
  const book = new Manuscript(declared.view(world, null));
  // The plot lists a setup nothing pays off, so the lint leaves it out.
  const linted = unchecked
    ? []
    : lintOf(book, gapOfBook(book, undefined)).filter((item) => item.kind !== "empty" && item.kind !== "unfired");
  const lintAt = lintPlaces(linted, compilation);
  const lintRows: FoundRow[] = linted.map((item, i) => ({
    at: lintAt[i] ?? null,
    code: item.kind,
    says: item.text,
    restsOn: [],
  }));
  const lintLines = lintRows.map((row) => (row.at === null ? "" : row.at + ": ") + "[" + row.code + "] " + row.says);
  findings.push({ check: "lint", found: lintLines, data: { findings: linted, rows: lintRows } });
  findings.push({ check: "types", found: stave.types, data: stave.data });
  const count = (change: Landing["change"]): number =>
    compilation.landings.filter((landing) => landing.change === change).length;
  const landing = {
    new: count("new"),
    changes: count("changes"),
    unsays: count("unsays"),
    unchanged: compilation.unchanged,
  };
  // A type lint, a dispute and a brought view are listed and count toward no finding.
  const uncounted = new Set([
    "types",
    "disputes, where a character says otherwise",
    NAMES,
    READINGS_GROUP,
    ...stave.views.keys(),
  ]);
  const broken =
    findings.filter((each) => !uncounted.has(each.check)).reduce((total, each) => total + each.found.length, 0) +
    stave.data.types.filter((each) => each.severity !== "lint").length;
  const head =
    world +
    ": " +
    compilation.declared.length +
    " statement(s) in " +
    compilation.files.length +
    " file(s); " +
    compilation.problems.length +
    " line(s) unread, " +
    broken +
    " finding(s)";
  const lands =
    "declare would land " +
    landing.new +
    " new, " +
    landing.changes +
    " changed, " +
    landing.unsays +
    " unsaid; " +
    landing.unchanged +
    " unchanged";
  // A partial reading lands nothing, so each line it states otherwise is listed, new ones too.
  const changes = compilation.landings.flatMap((each) =>
    each.change === "new" && !compilation.partial
      ? []
      : [
          {
            change: each.change,
            verb: each.verb,
            at: each.from === null ? (each.input["declared"] as string) : located(each.from),
            words: each.from === null ? (each.was as string) : each.from.words,
          },
        ],
  );
  const sections = [
    ...(compilation.problems.length === 0 ? [] : ["unread lines:", ...compilation.problems.map(problemLine)]),
    ...(changes.length === 0
      ? []
      : [
          "changed since the last declare:",
          ...changes.map((each) => each.at + ": " + each.change + "\n    " + each.words),
        ]),
    ...(compilation.overruled.length === 0
      ? []
      : [
          "overruled, a higher source stating otherwise:",
          ...compilation.overruled.map((each) => each.line + ": yields to " + each.by + "\n    " + each.words),
        ]),
    ...findings.flatMap((each) => (each.found.length === 0 ? [] : [each.check + ":", ...each.found])),
    ...compilation.skipped.map((each) => "skipped " + each.path + ": it declares world " + each.world),
  ];
  return {
    kind: "answer",
    text: [head, lands, ...sections].join("\n"),
    data: {
      world,
      files: compilation.files,
      skipped: compilation.skipped,
      statements: compilation.declared.length,
      problems: compilation.problems,
      overruled: compilation.overruled,
      landing,
      changes,
      findings: Object.fromEntries(
        findings.map((each) => [each.check.split(",")[0] as string, { found: each.found, data: each.data }]),
      ),
    },
  };
}

/** A calendar read from files alone: its breaks as proofs, else when each moment starts. */
export function answerSchedule(name: string, compilation: Compilation, worlds: Worlds): unknown {
  const declared = declaredWorlds(name, compilation, worlds);
  const now = declared.view(compilation.world, null);
  const laws = lawsOf(now);
  const book = new Lawbook(now, [], null, declared.next());
  const found = breaksOf(book, laws);
  const breaks = locatedFindings(["", ...found.map(breakLine)].join("\n"), compilation);
  const clock = new StoryClock(book);
  const moments = [...book.timeline.moments.keys()];
  const first = compilation.declared.find((at) => at.statement.kind === "moment")?.statement;
  const anchor = first?.kind === "moment" ? first.name : (moments[0] as string);
  const dated = moments.some((moment) => clock.network.most(ZERO, ends(moment)) < Number.POSITIVE_INFINITY);
  const earliest = (moment: string): number =>
    dated ? -clock.network.most(begins(moment), ZERO) : -clock.network.most(begins(moment), begins(anchor));
  const schedule = moments
    .sort((a, b) => {
      const [x, y] = [earliest(a), earliest(b)];
      return x === y
        ? a.localeCompare(b)
        : x === Number.NEGATIVE_INFINITY
          ? 1
          : y === Number.NEGATIVE_INFINITY
            ? -1
            : x - y;
    })
    .map((moment) => ({ moment, falls: dated ? fallsOn(clock, moment) : fallsAfter(clock, anchor, moment) }));
  const placed = now.filter((row) => row.kind === "fact" || row.kind === "facts" || row.kind === "amount").length;
  const head =
    compilation.files.join(", ") +
    ": " +
    moments.length +
    " moment(s), " +
    laws.length +
    " law(s), " +
    placed +
    " fact(s); " +
    (compilation.problems.length === 0 ? "" : compilation.problems.length + " line(s) unread, ") +
    (found.length === 0 ? "no breaks" : found.length + " break(s)");
  const width = Math.max(0, ...schedule.map((each) => each.moment.length));
  const inZones = now.some(
    (row) => row.kind === "moment" && zoned((JSON.parse(row.terms ?? "{}") as { on?: string }).on ?? ""),
  );
  const sections = [
    ...compilation.problems.map(problemLine),
    ...breaks,
    ...(found.length > 0 || compilation.problems.length > 0
      ? []
      : [
          "when each moment starts" + (inZones ? ", in UTC:" : ":"),
          ...schedule.map((each) => "  " + each.moment.padEnd(width) + "  " + each.falls),
        ]),
    ...compilation.skipped.map((each) => "skipped " + each.path + ": it declares world " + each.world),
  ];
  return {
    kind: "answer",
    text: [head, ...sections].join("\n"),
    data: {
      files: compilation.files,
      moments: moments.length,
      laws: laws.map((law) => law.name),
      problems: compilation.problems,
      breaks: found.map((each, index) => ({ ...each, line: breaks[index] as string })),
      schedule: found.length > 0 ? [] : schedule,
    },
  };
}
