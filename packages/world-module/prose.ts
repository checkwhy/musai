import type { Stated } from "./inputs.ts";
import {
  type Change,
  type Holding,
  isFact,
  lastSaid,
  type ProseState,
  type SceneState,
  type Statement,
  type Verdict,
  type ViewRow,
} from "./rows.ts";
import { holdingsOf } from "./stave.ts";
import {
  canonText,
  clipped,
  holdsValue,
  isNarration,
  matches,
  sameValue,
  spelled,
  substituted,
  valueList,
  valuesText,
  type Width,
  withBelow,
  wordsOf,
} from "./words.ts";
import { changesOf, readsOf, statementOf, statesOf, Timeline, type Worlds } from "./worlds.ts";

export const CONFLICTS: ReadonlySet<ProseState> = new Set(["contradicts", "ended", "early", "voiced", "leak"]);

/** Within a span, the verdicts canon agrees with somewhere, which outweigh a conflict elsewhere. */
export const SETTLED: readonly ProseState[] = ["holds", "contested", "believed", "hindsight"];

export function isConflict(verdict: Verdict): boolean {
  return CONFLICTS.has(verdict.state);
}

/** Each recorded claim canon contradicts now that it did not contradict when the scene landed. */
export function newConflicts(
  landed: readonly ViewRow[],
  now: readonly ViewRow[],
  at: string,
  states: readonly Stated[],
): Verdict[] {
  if (states.length === 0) {
    return [];
  }
  const then = new Timeline(landed);
  const current = new Timeline(now);
  return states
    .map((stated) => ({
      was: verdictOf(then, landed, stated.at ?? at, stated),
      now: verdictOf(current, now, stated.at ?? at, stated),
    }))
    .filter((pair) => isConflict(pair.now) && !isConflict(pair.was))
    .map((pair) => pair.now);
}

export function sceneState(worlds: Worlds, world: string, scene: ViewRow): SceneState {
  const now = worlds.view(world, null);
  const landed = worlds.view(scene.world, scene.seen === null ? lastSaid(scene) : Number(scene.seen));
  const at = scene.at as string;
  const reads = readsOf(scene);
  const states = statesOf(scene);
  const placed = new Timeline(now).has(at);
  return {
    name: scene.name as string,
    at,
    order: scene.told,
    reads,
    placed,
    changes: placed ? changesOf(holdingsOf(landed, at, reads), holdingsOf(now, at, reads)) : [],
    states: states.length,
    conflicts: placed ? newConflicts(landed, now, at, states) : [],
  };
}

/** A claim the world disagrees with: an error in narration or in a voice gainsaying itself. */
function disagreeing(
  stated: Stated,
  canon: readonly Statement[],
  why: string,
  state: "contradicts" | "ended" | "early" = "contradicts",
): Verdict {
  if (isNarration(stated.voice)) {
    return { ...stated, state, canon, reason: why + "; canon: " + canonText(canon) };
  }
  const own = canon.filter(
    (statement) => statement.voice !== null && spelled(statement.voice) === spelled(stated.voice ?? ""),
  );
  if (own.length > 0) {
    return {
      ...stated,
      state,
      canon,
      reason: why + ", against what canon records " + stated.voice + " saying: " + canonText(own),
    };
  }
  return {
    ...stated,
    state: "voiced",
    canon,
    reason:
      stated.voice +
      " says so, and canon holds " +
      canonText(canon) +
      ": a slip, or a lie or mistake the author means, which admitting it in " +
      stated.voice +
      "'s voice records",
  };
}

/** An amount prose adds holds where canon adds it at that moment, and is otherwise new. */
function changeVerdict(rows: readonly ViewRow[], asked: string, stated: Stated): Verdict {
  const added = rows.filter(
    (row) =>
      row.kind === "amount" && row.subject === stated.subject && row.predicate === stated.predicate && row.at === asked,
  );
  const canon = added.map(statementOf);
  if (stated.value !== null && added.some((row) => sameValue(row.amount as string, stated.value as string))) {
    return { ...stated, state: "holds", canon, reason: "canon adds this amount at " + asked };
  }
  return {
    ...stated,
    state: "new",
    canon,
    reason: "canon adds no such amount at " + asked + ": admit it with --add, or cut it",
  };
}

/** What canon makes of one claim of prose at `asked`: decided by lookup, never by a model. */
export function verdictOf(timeline: Timeline, rows: readonly ViewRow[], asked: string, stated: Stated): Verdict {
  const key = stated.subject + "/" + stated.predicate;
  const holdings = holdingsOf(rows, asked, [key], timeline);
  const said = stated.value === null ? "it holds" : JSON.stringify(stated.value);
  if (stated.change) {
    return changeVerdict(rows, asked, stated);
  }
  if (holdings.length === 0) {
    const slot = rows.filter(
      (row) =>
        isFact(row) &&
        row.subject === stated.subject &&
        row.predicate === stated.predicate &&
        timeline.has(row.at as string),
    );
    const ended = slot.filter(
      (row) =>
        timeline.applies(row.at as string, asked) &&
        row.until !== null &&
        timeline.has(row.until) &&
        timeline.applies(row.until, asked) &&
        (stated.value === null || (row.value !== null && matches(row.value, stated.value))),
    );
    if (ended.length > 0 && !stated.denies) {
      return disagreeing(
        stated,
        ended.map(statementOf),
        "the prose says " + said + ", which canon has ended by " + asked,
        "ended",
      );
    }
    if (ended.length > 0) {
      return { ...stated, state: "holds", canon: ended.map(statementOf), reason: "canon has ended it by " + asked };
    }
    const later = slot.filter(
      (row) =>
        !timeline.applies(row.at as string, asked) &&
        timeline.standsAfter(row.at as string, asked) &&
        row.kind !== "amount" &&
        (stated.value === null || (row.value !== null && matches(row.value, stated.value))),
    );
    const frame = later.filter(
      (row) => isNarration(stated.voice) && isNarration(row.voice) && timeline.tells(row.at as string),
    );
    if (frame.length > 0 && frame.length === later.length && !stated.denies) {
      return {
        ...stated,
        state: "holds",
        canon: frame.map(statementOf),
        reason: "the narration is told from " + frame[0]?.at + ", where canon states it",
      };
    }
    if (later.length > 0 && !stated.denies) {
      return disagreeing(
        stated,
        later.map(statementOf),
        "the prose says " + said + " at " + asked + ", before canon makes it so",
        "early",
      );
    }
    return {
      ...stated,
      state: "new",
      canon: [],
      reason: "canon states nothing of " + key + " at " + asked + ": admit it as a fact, or cut it",
    };
  }
  const canon = holdings.flatMap((holding) => holding.stated);
  const matched = holdings.some((holding) => holdsValue(holding, stated.value));
  const texts = holdings
    .filter((holding) => holding.kind !== "sum")
    .flatMap((holding) => holding.values)
    .filter((held): held is string => held !== null);
  const descriptive = stated.value !== null && texts.some((held) => wordsOf(held).words.length > 3);
  const described: Verdict = {
    ...stated,
    state: "described",
    canon,
    reason: "canon describes " + key + " in words the prose doesn't repeat: a reader judges, not a lookup",
  };
  if (stated.denies && matched) {
    return disagreeing(stated, canon, "the prose denies " + said);
  }
  if (stated.denies) {
    return descriptive
      ? described
      : { ...stated, state: "holds", canon, reason: "canon holds otherwise, as the prose says" };
  }
  if (matched) {
    const contested = holdings.some((holding) => holding.contested);
    return contested
      ? { ...stated, state: "contested", canon, reason: "canon itself is contested here; the prose takes one side" }
      : { ...stated, state: "holds", canon, reason: "canon holds it" };
  }
  const changed =
    stated.value === null ? null : texts.map((held) => substituted(held, stated.value as string)).find(Boolean);
  if (changed) {
    return disagreeing(
      stated,
      canon,
      "the prose copies canon's words but says " +
        changed.map(([word, other]) => JSON.stringify(word) + " where canon says " + JSON.stringify(other)).join(", "),
    );
  }
  if (holdings.every((holding) => holding.kind === "many")) {
    return {
      ...stated,
      state: "new",
      canon,
      reason: key + " holds several values at once: a further one is new, not a contradiction",
    };
  }
  const sums = holdings.filter((holding) => holding.kind === "sum").map((holding) => holding.values[0]);
  if (descriptive) {
    return described;
  }
  return disagreeing(
    stated,
    canon,
    "the prose says " + said + (sums.length > 0 ? ", where canon sums to " + sums.join(", ") : ""),
  );
}

/** One line per holding, naming the worlds it comes from where they are not the one read. */
/** What a total rests on: its statements, those two writers wrote alike (and how many by two named
 * models), those another writer read otherwise, and those a person accepted. */
export function restsOn(stated: readonly Statement[]): string {
  const twice = stated.filter((each) => each.writings > 1);
  const models = twice.filter((each) => each.models > 1).length;
  return (
    "sum of " +
    stated.length +
    " statement(s): " +
    twice.length +
    " written twice alike" +
    (models === 0 ? "" : " (" + models + " by two models)") +
    ", " +
    stated.filter((each) => each.disputes > 0).length +
    " disputed, " +
    stated.filter((each) => each.reviewed).length +
    " accepted by a person"
  );
}

/** A holding only machine readings back, none of them reviewed by a person. */
export function unreviewed(holding: Holding): boolean {
  return holding.stated.length > 0 && holding.stated.every((each) => !each.reviewed && each.writings > 0);
}

export function holdingLine(holding: Holding, world: string, width: Width = "line"): string {
  const voices = [...new Set(holding.stated.map((statement) => statement.voice).filter((voice) => voice !== null))];
  const from = [...new Set(holding.stated.map((statement) => statement.world))].filter((each) => each !== world);
  const contested = holding.contested ? "  CONTESTED: " + holding.values.length + " values in one slot" : "";
  const values = valueList(holding.values, width);
  const line =
    holding.subject +
    " " +
    holding.predicate +
    " " +
    values.inline +
    (holding.bounds === undefined
      ? ""
      : " (between " +
        holding.bounds.low +
        " and " +
        holding.bounds.high +
        ": " +
        holding.bounds.unsettled +
        " statement(s) its readings leave unsettled)") +
    (holding.kind === "sum" ? " (" + restsOn(holding.stated) + ")" : "") +
    "  (from " +
    holding.from +
    (voices.length > 0 ? ", per " + voices.join(", ") : "") +
    (from.length > 0 ? ", in " + from.sort().join(", ") : "") +
    ")" +
    contested;
  return withBelow(line, values.below);
}

export function changeLine(change: Change, width: Width = "line"): string {
  return (
    "  " +
    change.subject +
    " " +
    change.predicate +
    ": was " +
    valuesText(change.was, width) +
    ", now " +
    valuesText(change.now, width)
  );
}

/** A change between two worlds, each named, rather than between before and after. */
export function betweenLine(change: Change, against: string, world: string): string {
  return (
    "  " +
    change.subject +
    " " +
    change.predicate +
    ": " +
    against +
    " " +
    valuesText(change.was) +
    ", " +
    world +
    " " +
    valuesText(change.now)
  );
}

/** A world's own record as one line, the way a what-if lists the changes it makes. */
export function recordLine(row: ViewRow): string {
  const taken = row.adopted === null ? "" : ", adopted from " + row.world;
  if (row.kind === "moment") {
    const after = JSON.parse(row.after ?? "[]") as string[];
    return (
      "  moment " +
      row.name +
      (after.length > 0 ? ", after " + after.join(", ") : "") +
      (row.within === null ? "" : ", within " + row.within) +
      taken
    );
  }
  if (row.kind === "scene") {
    return "  scene " + row.name + " at " + row.at + taken;
  }
  if (row.kind === "law" || row.kind === "predicate") {
    const said = row.retract === 1 ? "withdrawn" : row.value + (row.predicate === null ? "" : " over " + row.predicate);
    return "  " + row.kind + " " + row.name + " " + said + taken;
  }
  if (row.kind === "cause" || row.kind === "setup") {
    const because = (JSON.parse(row.because ?? "[]") as string[]).join(", ");
    const what = row.kind === "cause" ? (row.chance === null ? "because " + because : "by chance") : "planted";
    return "  " + row.kind + " of " + row.subject + " " + row.predicate + " at " + row.at + ": " + what + taken;
  }
  if (row.kind === "learn") {
    const from = row.teller === null ? "" : " from " + row.teller;
    return "  " + row.knower + " learns " + row.subject + " " + row.predicate + " at " + row.at + from + taken;
  }
  if (row.kind === "reserve") {
    return "  " + (row.name as string) + " reserved" + (row.at === null ? "" : " from " + row.at);
  }
  const value =
    row.retract === 1
      ? "unsaid"
      : row.kind === "amount"
        ? "adds " + row.amount + (row.note === "" ? "" : " for " + row.note)
        : row.value === null
          ? "(set)"
          : clipped(row.value);
  return "  " + row.subject + " " + row.predicate + " " + value + ", from " + row.at + taken;
}

const MARKS: Readonly<Record<ProseState, string>> = {
  holds: "\u2713",
  contested: "\u2248",
  voiced: "\u201c",
  new: "+",
  described: "~",
  contradicts: "\u2717",
  ended: "\u2717",
  early: "\u2717",
  believed: "\u2713",
  hindsight: "\u2713",
  leak: "\u2717",
  unplaced: "?",
};

export const PROSE_STATES: readonly ProseState[] = [
  "leak",
  "contradicts",
  "ended",
  "early",
  "voiced",
  "contested",
  "described",
  "new",
  "believed",
  "hindsight",
  "holds",
  "unplaced",
];

export function verdictLine(verdict: Verdict): string {
  return (
    MARKS[verdict.state] +
    " " +
    verdict.state +
    " \u00b7 " +
    JSON.stringify(clipped(verdict.sentence)) +
    " \u00b7 " +
    verdict.subject +
    " " +
    verdict.predicate +
    (verdict.denies ? " not" : "") +
    (verdict.change ? " adds" : "") +
    (verdict.value === null ? "" : " " + clipped(verdict.value)) +
    (verdict.voice === null ? "" : " (" + verdict.voice + ")") +
    (verdict.implied ? " [implied]" : "") +
    " \u2014 " +
    verdict.reason
  );
}
