import { refusal } from "./errors.ts";
import type { PredicateKind, Stated } from "./inputs.ts";
import {
  appendTo,
  byText,
  effective,
  type Holding,
  isFact,
  latestByName,
  READER,
  type Row,
  TELL_MODES,
  type TellingMode,
  type ViewRow,
} from "./rows.ts";
import { type Hole, heldOf, readHolding } from "./stave.ts";
import { clueOfValue } from "./story.ts";
import { entryOf, kindsOf, reliancesOf, slotKey, splitSlot } from "./vocabulary.ts";
import { clipped, holdsValue, matches, sameValue, spelled, valueList, type Width, withBelow } from "./words.ts";
import {
  comparePosition,
  holdingsAt,
  keyMatches,
  knownMoment,
  landedScene,
  speakingRows,
  statesOf,
  Timeline,
} from "./worlds.ts";

/** One thing the telling gives the reader at a book position, about a slot at a moment. */
export interface Telling {
  readonly position: string;
  readonly scene: string | null;
  readonly subject: string;
  readonly predicate: string;
  readonly value: string | null;
  readonly voice: string | null;
  readonly at: string;
  readonly mode: TellingMode;
}

const MODE_ORDER: readonly TellingMode[] = ["states", "reveals", "asks", "hints"];

/** How a value the reader was told stands against what holds, by the prose's looser match. */
export function toldStanding(value: string | null, holds: Holding | null): Standing {
  if (holds === null) {
    return "unfounded";
  }
  if (holds.contested) {
    return "contested";
  }
  return holdsAny(holds.values, value) ? "knows" : "wrong";
}

function tellsOfScene(scene: Row): Record<(typeof TELL_MODES)[number], string[]> {
  const parsed = JSON.parse(scene.tells ?? "{}") as Partial<Record<(typeof TELL_MODES)[number], string[]>>;
  return { asks: parsed.asks ?? [], hints: parsed.hints ?? [], reveals: parsed.reveals ?? [] };
}

/** How a belief stands against what holds; outdated was true where learned, and is not now. */
export type Standing = "knows" | "wrong" | "outdated" | "unfounded" | "contested" | "unknown";

export interface Belief {
  readonly knower: string;
  readonly subject: string;
  readonly predicate: string;
  readonly values: readonly (string | null)[];
  readonly learned: string;
  readonly from: string | null;
  readonly holds: readonly (string | null)[] | null;
  readonly standing: Standing;
}

export function sameValues(a: readonly (string | null)[], b: readonly (string | null)[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function standingOf(
  values: readonly (string | null)[],
  holds: Holding | null,
  was: readonly (readonly (string | null)[])[],
): Standing {
  if (values.length === 0) {
    return "unknown";
  }
  if (holds === null) {
    return "unfounded";
  }
  if (holds.contested) {
    return "contested";
  }
  const many = holds.kind === "many";
  if (heldAs(values, holds.values, many)) {
    return "knows";
  }
  return was.some((held) => heldAs(values, held, many)) ? "outdated" : "wrong";
}

/** A belief holds canon's values where each reads as one of them, as prose is read; of a predicate
 * of many, a belief naming some of them holds too. */
function heldAs(values: readonly (string | null)[], held: readonly (string | null)[], many: boolean): boolean {
  return (
    (many || values.length === held.length) &&
    values.every((value) =>
      held.some((other) => value === other || (value !== null && other !== null && matches(other, value))),
    )
  );
}

export type Gap = "irony" | "mystery" | "shared misbelief";

/** How a character's words stand against their own mind; a leak holds what they cannot know. */
export type Hearing = "believed" | "lie" | "invented" | "leak";

/** Where a leaked value is held: the world at a moment, or another character's mind there. */
export interface Origin {
  readonly at: string;
  readonly when: "here" | "earlier" | "later" | "apart";
  readonly knower: string | null;
  readonly values: readonly (string | null)[];
}

export interface Judgment {
  readonly hearing: Hearing;
  readonly believes: readonly (string | null)[] | null;
  readonly origin: Origin | null;
  readonly learns: readonly string[];
}

export function holdsAny(values: readonly (string | null)[], value: string | null): boolean {
  return value === null ? values.length > 0 : values.some((held) => held !== null && matches(held, value));
}

/** What each character of a world believes when, derived from what they learn and what holds. */
export class Minds {
  readonly timeline: Timeline;
  readonly scenes: ReadonlyMap<string, ViewRow>;
  readonly learnings: readonly ViewRow[];
  private readonly now: readonly ViewRow[];
  private readonly bySlot = new Map<string, ViewRow[]>();
  private readonly truths = new Map<string, Holding | null>();
  private readonly facts = new Map<string, ViewRow[]>();
  private readonly place: ReadonlyMap<string, number>;
  private readonly kinds: ReadonlyMap<string, PredicateKind>;
  private readonly read: ReturnType<typeof heldOf>;
  private tellingList: readonly Telling[] | undefined;
  private tellingSlots: ReadonlyMap<string, readonly Telling[]> | undefined;

  constructor(now: readonly ViewRow[]) {
    this.now = now;
    this.read = heldOf(now);
    this.kinds = kindsOf(now);
    this.timeline = new Timeline(now);
    this.scenes = latestByName(now, "scene");
    this.learnings = speakingRows(now.filter((row) => row.kind === "learn")).filter((row) => row.retract === 0);
    for (const row of this.learnings) {
      const key = (row.knower as string) + "\u0000" + slotKey(row.subject as string, row.predicate as string);
      appendTo(this.bySlot, key, row);
    }
    for (const row of now.filter(isFact)) {
      const key = slotKey(row.subject as string, row.predicate as string);
      appendTo(this.facts, key, row);
    }
    this.place = new Map(this.timeline.storyOrder().map((moment, index) => [moment, index]));
  }

  knowers(): string[] {
    return [...new Set(this.learnings.map((row) => row.knower as string))].sort();
  }

  /** Each secret at a moment: who keeps it, and apart from them, who holds which of its clues. */
  secrets(at: string): Secret[] {
    const names = [
      ...new Set(
        this.now.filter((row) => isFact(row) && row.predicate === "covers").map((row) => row.subject as string),
      ),
    ].sort(byText);
    return names.map((secret) => {
      const keepers = [...(this.truth(secret, "keeper", at)?.values ?? [])].filter((v): v is string => v !== null);
      const fragments = new Map<string, string[]>();
      for (const value of this.truth(secret, "clue", at)?.values ?? []) {
        const { holder, fragment } = clueOfValue(value as string);
        if (!keepers.includes(holder)) {
          appendTo(fragments, holder, fragment);
        }
      }
      const closes = this.truth(secret, "closes-at", at)?.values[0] ?? null;
      return {
        secret,
        keepers: keepers.sort(byText),
        holders: [...fragments]
          .map(([holder, held]) => ({ holder, fragments: held.sort(byText) }))
          .sort((a, b) => byText(a.holder, b.holder)),
        closesAt: closes === null ? null : Number(closes),
      };
    });
  }

  /** Everyone who holds a clue of some secret at some moment, keepers or not. */
  clueHolders(): string[] {
    return [
      ...new Set(
        this.now
          .filter((row) => isFact(row) && row.predicate === "clue")
          .map((row) => clueOfValue(row.value as string).holder),
      ),
    ].sort(byText);
  }

  slotsOf(knower: string): string[] {
    return [
      ...new Set(
        this.learnings
          .filter((row) => row.knower === knower)
          .map((row) => slotKey(row.subject as string, row.predicate as string)),
      ),
    ].sort();
  }

  /** Every slot some character learns or some scene has a character act on. */
  tracked(): string[] {
    const relied = [...this.scenes.values()].flatMap(reliancesOf);
    return [
      ...new Set([
        ...this.learnings.map((row) => slotKey(row.subject as string, row.predicate as string)),
        ...relied.map((reliance) => slotKey(reliance.subject, reliance.predicate)),
      ]),
    ].sort();
  }

  storyPlace(moment: string): number {
    return this.place.get(moment) ?? Number.MAX_SAFE_INTEGER;
  }

  inStoryOrder(rows: readonly ViewRow[]): ViewRow[] {
    return [...rows].sort(
      (a, b) => this.storyPlace(a.at as string) - this.storyPlace(b.at as string) || byText(a.knower, b.knower),
    );
  }

  truth(subject: string, predicate: string, at: string): Holding | null {
    const key = at + "\u0000" + slotKey(subject, predicate);
    if (!this.truths.has(key)) {
      const found = holdingsAt(this.facts.get(slotKey(subject, predicate)) ?? [], at, [], this.timeline)[0] ?? null;
      const kind: Holding["kind"] = this.kinds.get(predicate) === "many" ? "many" : "one";
      this.truths.set(
        key,
        readHolding(found, subject, predicate, kind, this.read.holds(subject, predicate, this.timeline.end(at)), at),
      );
    }
    return this.truths.get(key) ?? null;
  }

  /** The moments a slot's facts start or end at, in story order: the only places it can change. */
  turns(subject: string, predicate: string): string[] {
    const placed = (this.facts.get(slotKey(subject, predicate)) ?? []).flatMap((row) => [row.at, row.until]);
    return [...new Set(placed)]
      .filter((moment): moment is string => moment !== null && this.timeline.has(moment))
      .sort((a, b) => this.storyPlace(a) - this.storyPlace(b) || byText(a, b));
  }

  /** The later moments alone at which the world holds a value believed, untold, at `at`. */
  foreknown(value: string | null, from: string | null, subject: string, predicate: string, at: string): string[] {
    const now = this.truth(subject, predicate, at);
    if (value === null || from !== null || (now !== null && holdsValue(now, value))) {
      return [];
    }
    return this.turns(subject, predicate).filter((moment) => {
      const then = this.truth(subject, predicate, moment);
      return this.timeline.standsAfter(moment, at) && then !== null && holdsValue(then, value);
    });
  }

  /** The moments a character learns a slot at, in story order. */
  learnsAt(knower: string, subject: string, predicate: string): string[] {
    const rows = this.bySlot.get(knower + "\u0000" + slotKey(subject, predicate)) ?? [];
    return [...new Set(this.inStoryOrder(rows).map((row) => row.at as string))];
  }

  /** The learnings of a slot at `asked`: the latest in story time on each branch reaching it, every
   * value learned there for a predicate of many, the last said for one of one. */
  latest(knower: string, subject: string, predicate: string, asked: string): ViewRow[] {
    const many = this.kinds.get(predicate) === "many";
    const byAt = new Map<string, ViewRow[]>();
    for (const row of this.bySlot.get(knower + "\u0000" + slotKey(subject, predicate)) ?? []) {
      const at = row.at as string;
      if (this.timeline.has(at) && this.timeline.applies(at, asked)) {
        const there = byAt.get(at) ?? [];
        byAt.set(at, many ? [...there, row] : [...there, row].sort((a, b) => effective(a) - effective(b)).slice(-1));
      }
    }
    const rows = [...byAt.values()].flat();
    return rows.filter(
      (row) => !rows.some((other) => other !== row && this.timeline.standsAfter(other.at as string, row.at as string)),
    );
  }

  belief(knower: string, subject: string, predicate: string, asked: string): Belief | null {
    const rows = this.latest(knower, subject, predicate, asked);
    if (rows.length === 0) {
      return null;
    }
    const values = this.read.believed(knower, subject, predicate, asked);
    const holds = this.truth(subject, predicate, asked);
    const was = rows.map((row) => this.truth(subject, predicate, row.at as string)?.values ?? []);
    const tellers = [...new Set(rows.map((row) => row.teller).filter((teller) => teller !== null))].sort();
    return {
      knower,
      subject,
      predicate,
      values,
      learned: rows
        .map((row) => row.at as string)
        .sort()
        .join(" | "),
      from: tellers.length === 0 ? null : tellers.join(" | "),
      holds: holds?.values ?? null,
      standing: standingOf(values, holds, was),
    };
  }

  /** What a character acts on or tells: their belief, or for a fact about themselves what holds. */
  acting(knower: string, subject: string, predicate: string, at: string): Belief | null {
    const belief = this.belief(knower, subject, predicate, at);
    const own = belief === null && spelled(knower) === spelled(subject) ? this.truth(subject, predicate, at) : null;
    return own === null
      ? belief
      : {
          knower,
          subject,
          predicate,
          values: own.values,
          learned: own.from,
          from: null,
          holds: own.values,
          standing: "knows",
        };
  }

  /** Where the telling states a fact: its source, or for `scene:<name>` that scene's position. */
  private toldAt(row: ViewRow): string | null {
    if (row.source === null) {
      return null;
    }
    return row.source.startsWith("scene:") ? (this.scenes.get(row.source.slice(6))?.told ?? null) : row.source;
  }

  toldFacts(through: (position: string) => boolean): ViewRow[] {
    return this.now.filter((row) => {
      const told = isFact(row) ? this.toldAt(row) : null;
      return told !== null && through(told);
    });
  }

  /** Every told statement of a slot, in telling order. */
  tellings(subject: string, predicate: string): { readonly position: string; readonly row: ViewRow }[] {
    return this.now
      .filter((row) => isFact(row) && row.subject === subject && row.predicate === predicate)
      .flatMap((row) => {
        const position = this.toldAt(row);
        return position === null ? [] : [{ position, row }];
      })
      .sort((a, b) => comparePosition(a.position, b.position));
  }

  /** All the telling gives the reader, in book order: facts, claims, asks, hints, reveals. */
  tellingsAll(): readonly Telling[] {
    if (this.tellingList === undefined) {
      const facts = this.now.flatMap((row): Telling[] => {
        const position = isFact(row) && row.kind !== "amount" && row.retract === 0 ? this.toldAt(row) : null;
        if (position === null || !this.timeline.has(row.at as string)) {
          return [];
        }
        const source = row.source as string;
        return [
          {
            position,
            scene: source.startsWith("scene:") ? source.slice(6) : null,
            subject: row.subject as string,
            predicate: row.predicate as string,
            value: row.value,
            voice: row.voice,
            at: row.at as string,
            mode: "states",
          },
        ];
      });
      const scenes = [...this.scenes.values()].flatMap((scene): Telling[] => {
        const position = scene.told;
        const at = scene.at as string;
        if (position === null || !this.timeline.has(at)) {
          return [];
        }
        const told = (
          subject: string,
          predicate: string,
          value: string | null,
          voice: string | null,
          when: string,
        ) => ({
          position,
          scene: scene.name as string,
          subject,
          predicate,
          value,
          voice,
          at: when,
        });
        const claims = statesOf(scene)
          .filter((stated) => !stated.denies && stated.value !== null)
          .map(
            (stated): Telling => ({
              ...told(stated.subject, stated.predicate, stated.value, stated.voice, stated.at ?? at),
              mode: "states",
            }),
          );
        const tells = tellsOfScene(scene);
        const marked = TELL_MODES.flatMap((mode) =>
          tells[mode].flatMap((text): Telling[] => {
            const entry = entryOf(text);
            if (entry === null) {
              return [];
            }
            const held = this.truth(entry.subject, entry.predicate, at)?.values ?? [];
            const value = entry.value ?? (mode === "reveals" && held.length === 1 ? (held[0] ?? null) : null);
            return [{ ...told(entry.subject, entry.predicate, value, null, at), mode }];
          }),
        );
        return [...claims, ...marked];
      });
      this.tellingList = [...facts, ...scenes].sort(
        (a, b) =>
          comparePosition(a.position, b.position) ||
          MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode) ||
          byText(a.subject + "/" + a.predicate, b.subject + "/" + b.predicate),
      );
    }
    return this.tellingList;
  }

  fixed(predicate: string): boolean {
    return this.kinds.get(predicate) === "fixed";
  }

  slotTellings(subject: string, predicate: string): readonly Telling[] {
    if (this.tellingSlots === undefined) {
      const slots = new Map<string, Telling[]>();
      for (const telling of this.tellingsAll()) {
        const key = slotKey(telling.subject, telling.predicate);
        appendTo(slots, key, telling);
      }
      this.tellingSlots = slots;
    }
    return this.tellingSlots.get(slotKey(subject, predicate)) ?? [];
  }

  /** What the telling has given the reader by the positions `through` admits. */
  toldThrough(through: (position: string) => boolean): Telling[] {
    return this.tellingsAll().filter((telling) => through(telling.position));
  }

  /** The telling the reader holds a slot by at `asked`: latest in story time, then latest told. */
  readerHolds(
    subject: string,
    predicate: string,
    asked: string,
    through: (position: string) => boolean,
    narrated = false,
  ): Telling | null {
    const fixed = this.fixed(predicate);
    let held: Telling | null = null;
    for (const telling of this.slotTellings(subject, predicate)) {
      if (
        !through(telling.position) ||
        telling.value === null ||
        (narrated && telling.voice !== null) ||
        (telling.mode !== "states" && telling.mode !== "reveals") ||
        !(fixed || this.timeline.applies(telling.at, asked))
      ) {
        continue;
      }
      const gainsaid =
        held !== null &&
        held.voice === null &&
        telling.voice !== null &&
        (fixed || held.at === telling.at) &&
        !sameValue(held.value as string, telling.value);
      if (!gainsaid && (held === null || fixed || !this.timeline.standsAfter(held.at, telling.at))) {
        held = telling;
      }
    }
    return held;
  }

  /** What the reader holds at `asked`, from only what the telling gave within `through`. */
  readerBeliefs(asked: string, through: (position: string) => boolean, reads: readonly string[]): Belief[] {
    const slots = [...new Set(this.toldThrough(through).map((telling) => slotKey(telling.subject, telling.predicate)))]
      .filter((slot) => reads.length === 0 || reads.some((key) => keyMatches(key, ...splitSlot(slot))))
      .sort();
    return slots.flatMap((slot): Belief[] => {
      const [subject, predicate] = splitSlot(slot);
      const telling = this.readerHolds(subject, predicate, asked, through);
      if (telling === null) {
        return [];
      }
      const holds = this.truth(subject, predicate, asked);
      const values = [telling.value];
      return [
        {
          knower: READER,
          subject,
          predicate,
          values,
          learned: telling.at,
          from: telling.voice,
          holds: holds?.values ?? null,
          standing: toldStanding(telling.value, holds),
        },
      ];
    });
  }

  /** What a character holds of a slot: their belief, or of themselves, what holds there. */
  held(knower: string, subject: string, predicate: string, at: string): (string | null)[] | null {
    const belief = this.belief(knower, subject, predicate, at);
    if (belief !== null) {
      return [...belief.values];
    }
    return subject === knower ? [...(this.truth(subject, predicate, at)?.values ?? [])] : null;
  }

  /** Every slot a character holds at all: what they learn, and every fact about themselves. */
  heldSlots(knower: string): string[] {
    const own = [...this.facts.keys()].filter((slot) => splitSlot(slot)[0] === knower);
    return [...new Set([...this.slotsOf(knower), ...own])].sort();
  }

  /** A claim in a character's own words at `at`, set against their mind there and nothing else. */
  judge(knower: string, at: string, stated: Stated): Judgment {
    const { subject, predicate, value } = stated;
    const believes = this.held(knower, subject, predicate, at);
    const learns = this.learnsAt(knower, subject, predicate);
    const judged = (hearing: Hearing, origin: Origin | null = null): Judgment => ({
      hearing,
      believes,
      origin,
      learns,
    });
    if (stated.denies) {
      if (believes === null) {
        return judged("invented");
      }
      return (value === null ? believes.length > 0 : holdsAny(believes, value)) ? judged("lie") : judged("believed");
    }
    if (believes !== null && holdsAny(believes, value)) {
      return judged("believed");
    }
    const holding = believes !== null && believes.length > 0;
    const origin = this.origin(knower, subject, predicate, at, value);
    // Saying what held at another moment, against what one believes now, is a lie, not a leak.
    if (origin !== null && !(holding && origin.when !== "here")) {
      return judged("leak", origin);
    }
    return judged(holding ? "lie" : "invented");
  }

  /** Where a value a character does not hold is held: the world, another mind, any moment. */
  private origin(knower: string, subject: string, predicate: string, at: string, value: string | null): Origin | null {
    const here = this.truth(subject, predicate, at);
    if (here !== null && holdsAny(here.values, value)) {
      return { at, when: "here", knower: null, values: here.values };
    }
    for (const other of this.knowers().filter((name) => name !== knower)) {
      const belief = this.belief(other, subject, predicate, at);
      // A belief the speaker told the other is the speaker's own word repeated, never a leak.
      if (belief !== null && belief.from !== knower && holdsAny(belief.values, value)) {
        return { at, when: "here", knower: other, values: belief.values };
      }
    }
    for (const moment of this.turns(subject, predicate).filter((name) => name !== at)) {
      const held = this.truth(subject, predicate, moment);
      if (held !== null && holdsAny(held.values, value)) {
        const when = this.timeline.standsAfter(moment, at)
          ? "later"
          : this.timeline.standsAfter(at, moment)
            ? "earlier"
            : "apart";
        return { at: moment, when, knower: null, values: held.values };
      }
    }
    return null;
  }
}

export function gapOf(reader: Belief | null, belief: Belief | null): Gap | null {
  const readerKnows = reader?.standing === "knows";
  const knowerKnows = belief?.standing === "knows";
  if (readerKnows && !knowerKnows) {
    return "irony";
  }
  if (knowerKnows && !readerKnows) {
    return "mystery";
  }
  const misled = (standing: Standing | undefined) => standing === "wrong" || standing === "outdated";
  return misled(reader?.standing) && misled(belief?.standing) ? "shared misbelief" : null;
}

export function listed(values: readonly (string | null)[] | null, width: Width = "line"): string {
  return values === null || values.length === 0
    ? "(nothing)"
    : values.map((value) => (value === null ? "(set)" : clipped(value, width))).join(" | ");
}

export function beliefLine(belief: Belief, width: Width = "line"): string {
  const how =
    belief.knower === READER
      ? "as told, from " + belief.learned
      : "learned at " + belief.learned + (belief.from === null ? "" : " from " + belief.from);
  const values = valueList(belief.values, width);
  const holds = valueList(belief.holds, width);
  const standing: Record<Standing, string> = {
    knows: "",
    wrong: "  WRONG: holds " + holds.inline,
    outdated: "  OUTDATED: true where learned, holds " + holds.inline,
    unfounded: "  UNFOUNDED: the world states nothing for it here",
    contested: "  CONTESTED: holds " + holds.inline,
    unknown: "  UNKNOWN: whoever told it holds nothing for it",
  };
  const showsHolds = belief.standing === "wrong" || belief.standing === "outdated" || belief.standing === "contested";
  return withBelow(
    belief.subject + " " + belief.predicate + " " + values.inline + "  (" + how + ")" + standing[belief.standing],
    [...values.below, ...(showsHolds ? holds.below.map((value) => "holds " + value) : [])],
  );
}

export function learnsText(learns: readonly string[]): string {
  return learns.length === 0 ? "never learns it" : "learns it at " + learns.join(", ");
}

export function holeLine(hole: Hole): string {
  const slot = hole.subject + " " + hole.predicate;
  if (hole.kind === "unknown" || hole.kind === "otherwise") {
    const where =
      (hole.scene as string) + " (" + hole.at + (hole.order === null ? "" : ", told at " + hole.order) + ")";
    return hole.kind === "unknown"
      ? where + ": " + hole.knower + " acts on " + slot + " without knowing it there; " + learnsText(hole.learns)
      : where +
          ": " +
          hole.knower +
          " acts on " +
          slot +
          " = " +
          hole.acts +
          ", but believes " +
          listed(hole.believes) +
          " there";
  }
  if (hole.kind === "foreknown") {
    return (
      hole.knower +
      " learns " +
      slot +
      " = " +
      clipped(hole.acts ?? "") +
      " at " +
      hole.at +
      " with no one telling them, but the world holds it only from " +
      hole.learns.join(", ")
    );
  }
  if (hole.kind === "unsourced") {
    return (
      hole.knower +
      " learns " +
      slot +
      " from " +
      hole.teller +
      " at " +
      hole.at +
      ", and nothing records how " +
      hole.teller +
      " knows it; " +
      hole.teller +
      " " +
      learnsText(hole.learns)
    );
  }
  if (hole.kind === "teller") {
    return (
      hole.knower +
      " learns " +
      slot +
      " from " +
      hole.teller +
      " at " +
      hole.at +
      ", where " +
      hole.teller +
      " does not know it; " +
      hole.teller +
      " " +
      learnsText(hole.learns)
    );
  }
  return hole.knower + " learns " + slot + " at " + hole.at + " by seeing it, where the world holds nothing for it";
}

/** Where knowledge is asked from: a moment, and which told positions the reader has read. */
interface Vantage {
  readonly at: string;
  readonly told: string | null;
  readonly through: ((position: string) => boolean) | null;
}

export function vantageOf(
  minds: Minds,
  rows: readonly ViewRow[],
  world: string,
  args: { readonly scene?: string; readonly at?: string; readonly told?: string },
): Vantage {
  if (args.scene !== undefined) {
    const scene = landedScene(rows, world, args.scene);
    const told = scene.told;
    knownMoment(minds.timeline, world, scene.at as string);
    return {
      at: scene.at as string,
      told,
      through: told === null ? null : (position) => comparePosition(position, told) < 0,
    };
  }
  if (args.at === undefined) {
    return refusal("name the moment with --at, or a landed scene with --scene", {});
  }
  knownMoment(minds.timeline, world, args.at);
  const told = args.told ?? null;
  return {
    at: args.at,
    told,
    through: told === null ? null : (position) => comparePosition(position, told) <= 0,
  };
}

/** A secret at a moment, as the readers listing who knows what show it. */
export interface Secret {
  readonly secret: string;
  readonly keepers: readonly string[];
  /** Who holds clues of it and is no keeper there: evidence of it, never knowledge. */
  readonly holders: readonly { readonly holder: string; readonly fragments: readonly string[] }[];
  readonly closesAt: number | null;
}

/** A secret's keepers and clue holders, as one line each reader prints. */
export function secretLine(secret: Secret): string {
  const holders = secret.holders.map((each) => each.holder + " (" + each.fragments.join(", ") + ")");
  return (
    "secret " +
    secret.secret +
    ": keepers " +
    (secret.keepers.length === 0 ? "none" : secret.keepers.join(", ")) +
    "; clue holders, holding evidence and not knowledge: " +
    (holders.length === 0 ? "none" : holders.join("; ")) +
    (secret.closesAt === null ? "" : "; " + secret.closesAt + " clue(s) close it")
  );
}

export function knownKnower(minds: Minds, world: string, knower: string): void {
  if (!minds.knowers().includes(knower)) {
    refusal(
      "no character of world " +
        world +
        " has learned anything as " +
        knower +
        ": record what they learn with the learn verb" +
        (knower === READER ? "" : ", or ask for the reader as " + READER),
      { knower, knowers: minds.knowers() },
    );
  }
}
