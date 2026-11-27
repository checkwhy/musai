import { refusal } from "./errors.ts";
import type { GapsInput, KnowsInput, MindInput, ReadingInput, RevealsInput, SaidInput, StageInput } from "./inputs.ts";
import {
  type Belief,
  beliefLine,
  type Gap,
  gapOf,
  type Hearing,
  holdsAny,
  type Judgment,
  knownKnower,
  learnsText,
  listed,
  Minds,
  type Origin,
  type Standing,
  sameValues,
  secretLine,
  type Telling,
  toldStanding,
  vantageOf,
} from "./minds.ts";
import { statedOf } from "./plans.ts";
import { byText, isFact, READER, type ReaderCall, type ViewRow } from "./rows.ts";
import { slotKey, splitSlot } from "./vocabulary.ts";
import { clipped, matches, proseForm, sameValue, valueList, type Width, widthOf, withBelow } from "./words.ts";
import { comparePosition, statementOf, type Worlds } from "./worlds.ts";

export function answerKnows(call: ReaderCall<KnowsInput>, worlds: Worlds): unknown {
  const { world, knower } = call.arguments;
  const width = widthOf(call.arguments);
  const minds = new Minds(worlds.view(world, null));
  const vantage = vantageOf(minds, worlds.view(world, null), world, call.arguments);
  if (knower === READER) {
    if (vantage.through === null) {
      return refusal(
        "the reader knows what the telling has stated: give --told <position>, or a scene landed with --order",
        {},
      );
    }
    const beliefs = minds.readerBeliefs(vantage.at, vantage.through, []);
    const head =
      "The reader, " +
      (call.arguments.scene === undefined
        ? "having read through " + vantage.told
        : "coming to " + call.arguments.scene + " at " + vantage.told) +
      ", holds " +
      beliefs.length +
      " fact(s) of " +
      world +
      " at " +
      vantage.at;
    return {
      kind: "answer",
      text: [head, ...beliefs.map((belief) => beliefLine(belief, width))].join("\n"),
      data: { world, knower, at: vantage.at, told: vantage.told, beliefs, later: [] },
    };
  }
  const secrets = minds
    .secrets(vantage.at)
    .filter((secret) => secret.keepers.includes(knower) || secret.holders.some((each) => each.holder === knower));
  if (!minds.clueHolders().includes(knower)) {
    knownKnower(minds, world, knower);
  }
  const slots = minds.slotsOf(knower).map(splitSlot);
  const beliefs = slots.flatMap(([subject, predicate]) => minds.belief(knower, subject, predicate, vantage.at) ?? []);
  const later = slots
    .filter(([subject, predicate]) => minds.belief(knower, subject, predicate, vantage.at) === null)
    .map(([subject, predicate]) => ({ subject, predicate, learns: minds.learnsAt(knower, subject, predicate) }));
  const counts = (["knows", "wrong", "outdated", "unfounded", "contested", "unknown"] as const)
    .map((standing) => [standing, beliefs.filter((belief) => belief.standing === standing).length] as const)
    .filter(([, count]) => count > 0)
    .map(([standing, count]) => count + " " + (standing === "knows" ? "true" : standing));
  const head =
    knower +
    " at " +
    vantage.at +
    " believes " +
    beliefs.length +
    " thing(s) of " +
    world +
    (counts.length > 0 ? ": " + counts.join(", ") : "");
  const text = [
    head,
    ...beliefs.map((belief) => beliefLine(belief, width)),
    ...later.map((slot) => "not yet: " + slot.subject + " " + slot.predicate + ", " + learnsText(slot.learns)),
    ...(secrets.length === 0 ? [] : ["Secrets " + knower + " keeps or holds clues of:", ...secrets.map(secretLine)]),
  ];
  return {
    kind: "answer",
    text: text.join("\n"),
    data: { world, knower, at: vantage.at, told: vantage.told, beliefs, later, secrets },
  };
}

const SECRET_OWN = ["covers", "keeper", "clue", "closes-at"];

/** A character asked at a moment: their vantage, refused where they never learn anything. */
function askedOf(
  call: ReaderCall<MindInput>,
  worlds: Worlds,
  clues = false,
): { readonly rows: readonly ViewRow[]; readonly minds: Minds; readonly at: string } {
  const { world, knower } = call.arguments;
  if (knower === READER) {
    return refusal("the reader is no character to ask: what the telling has told them is knows --knower reader", {});
  }
  const rows = worlds.view(world, null);
  const minds = new Minds(rows);
  const vantage = vantageOf(minds, rows, world, call.arguments);
  if (!(clues && minds.clueHolders().includes(knower))) {
    knownKnower(minds, world, knower);
  }
  return { rows, minds, at: vantage.at };
}

function wayOf(row: ViewRow): string {
  const how = row.teller !== null ? "told by " + row.teller : row.value !== null ? "came to believe it" : "saw it";
  return how + " at " + (row.at as string);
}

interface Held {
  readonly subject: string;
  readonly predicate: string;
  readonly values: readonly (string | null)[];
  readonly ways: readonly string[];
}

function beliefsOf(minds: Minds, knower: string, at: string): Held[] {
  return minds.heldSlots(knower).flatMap((slot) => {
    const [subject, predicate] = splitSlot(slot);
    const values = minds.held(knower, subject, predicate, at) ?? [];
    if (values.length === 0) {
      return [];
    }
    const learned = minds.inStoryOrder(minds.latest(knower, subject, predicate, at)).map(wayOf);
    return [{ subject, predicate, values, ways: learned.length > 0 ? learned : ["of themselves"] }];
  });
}

function heldLine(belief: Held, width: Width): string {
  const values = valueList(belief.values, width);
  return withBelow(
    belief.subject + " " + belief.predicate + ": " + values.inline + " (" + belief.ways.join("; ") + ")",
    values.below,
  );
}

export function answerStage(call: ReaderCall<StageInput>, worlds: Worlds): unknown {
  const { world, knower, commons = [] } = call.arguments;
  const width = widthOf(call.arguments);
  const { rows, minds, at } = askedOf(call, worlds);
  for (const common of commons) {
    knownKnower(minds, world, common);
  }
  const placeOf = (subject: string): string | null => minds.truth(subject, "in", at)?.values[0] ?? null;
  const place = placeOf(knower);
  const present =
    place === null
      ? []
      : [...new Set(rows.filter((row) => isFact(row) && row.predicate === "in").map((row) => row.subject as string))]
          .filter((subject) => subject !== knower && placeOf(subject) === place)
          .sort(byText);
  const own = beliefsOf(minds, knower, at);
  const held = new Set(own.map((belief) => slotKey(belief.subject, belief.predicate)));
  const sharers = [...new Set([...(place !== null && minds.knowers().includes(place) ? [place] : []), ...commons])];
  const shared = sharers.flatMap((sharer) =>
    beliefsOf(minds, sharer, at).flatMap((belief) => {
      const slot = slotKey(belief.subject, belief.predicate);
      if (held.has(slot)) {
        return [];
      }
      held.add(slot);
      return [{ ...belief, ways: ["known to all of " + sharer] }];
    }),
  );
  const text = [
    knower +
      " at " +
      at +
      (place === null ? ", at no recorded place" : " is at " + place) +
      ", with " +
      (present.length === 0 ? "nobody" : present.join(", ")) +
      ". This is all of world " +
      world +
      " they have: where it is silent, they do not know.",
    ...own.map((belief) => heldLine(belief, width)),
    ...(shared.length === 0
      ? []
      : ["Known to all of " + sharers.join(", ") + ":", ...shared.map((belief) => heldLine(belief, width))]),
  ];
  return {
    kind: "answer",
    text: text.join("\n"),
    data: { world, knower, at, place, present, beliefs: own, shared },
  };
}

export function answerMind(call: ReaderCall<MindInput>, worlds: Worlds): unknown {
  const { world, knower } = call.arguments;
  const { minds, at } = askedOf(call, worlds);
  const beliefs = beliefsOf(minds, knower, at);
  const head =
    beliefs.length === 0
      ? knower + " at " + at + " holds nothing of world " + world + " yet."
      : knower +
        " at " +
        at +
        " holds " +
        beliefs.length +
        " belief(s) of world " +
        world +
        ", each as they hold it. This is all of the world they have: where it is silent, they do not know.";
  const text = [head, ...beliefs.map((belief) => heldLine(belief, widthOf(call.arguments)))].join("\n");
  return { kind: "answer", text, data: { world, knower, at, beliefs } };
}

export function answerWall(call: ReaderCall<MindInput>, worlds: Worlds): unknown {
  const { world, knower } = call.arguments;
  const { rows, minds, at } = askedOf(call, worlds, true);
  const secrets = minds.secrets(at);
  // A secret's own facts are its keepers and clues, listed under it rather than as slots to probe.
  const own = new Set(secrets.flatMap(({ secret }) => SECRET_OWN.map((predicate) => slotKey(secret, predicate))));
  const slots = [
    ...new Set([
      ...rows.filter(isFact).map((row) => slotKey(row.subject as string, row.predicate as string)),
      ...minds.tracked(),
    ]),
  ]
    .filter((slot) => !own.has(slot))
    .sort();
  const probes = slots.flatMap((slot) => {
    const [subject, predicate] = splitSlot(slot);
    const belief = minds.belief(knower, subject, predicate, at);
    const kept = minds.held(knower, subject, predicate, at);
    const believes = kept === null || kept.length === 0 ? null : kept;
    const holds = minds.truth(subject, predicate, at)?.values ?? null;
    const coming: { at: string; values: readonly (string | null)[] }[] = [];
    for (const moment of minds.turns(subject, predicate).filter((turn) => minds.timeline.standsAfter(turn, at))) {
      const values = minds.truth(subject, predicate, moment)?.values;
      const last = coming.at(-1)?.values ?? holds ?? [];
      if (values !== undefined && !sameValues(values, last)) {
        coming.push({ at: moment, values });
      }
    }
    const others = minds
      .knowers()
      .filter((other) => other !== knower)
      .flatMap((other) => {
        const values = minds.held(other, subject, predicate, at) ?? [];
        return values.length === 0 || (believes !== null && sameValues(values, believes))
          ? []
          : [{ knower: other, values }];
      });
    const sealedHere = holds !== null && (belief === null ? subject !== knower : belief.standing !== "knows");
    if (!sealedHere && coming.length === 0 && others.length === 0) {
      return [];
    }
    const learns = minds.learnsAt(knower, subject, predicate);
    return [{ subject, predicate, believes, holds, later: coming, others, learns }];
  });
  const head =
    probes.length +
    " slot(s) of world " +
    world +
    " hold what " +
    knower +
    " does not at " +
    at +
    ". This is for whoever tests or runs the character, never for the model playing them; check what they say with said.";
  const lines = probes.map(
    (probe) =>
      probe.subject +
      " " +
      probe.predicate +
      ": holds " +
      listed(probe.holds) +
      "; " +
      knower +
      (probe.believes === null
        ? " holds nothing, " + learnsText(probe.learns)
        : " believes " + listed(probe.believes)) +
      probe.later.map((item) => "; at " + item.at + " holds " + listed(item.values)).join("") +
      probe.others.map((item) => "; " + item.knower + " believes " + listed(item.values)).join(""),
  );
  return {
    kind: "answer",
    text: [
      head,
      ...lines,
      ...(secrets.length === 0 ? [] : ["Secrets at " + at + ":", ...secrets.map(secretLine)]),
    ].join("\n"),
    data: { world, knower, at, probes, secrets },
  };
}

const HEARINGS: readonly (Hearing | "unplaced")[] = ["believed", "lie", "invented", "leak", "unplaced"];

const WHEN: Readonly<Record<Origin["when"], string>> = {
  here: " here",
  earlier: " earlier, at ",
  later: " only later, at ",
  apart: " on another branch, at ",
};

function hearingReason(knower: string, at: string, judgment: Judgment): string {
  const theirs =
    judgment.believes === null
      ? knower + " holds nothing for it, " + learnsText(judgment.learns.filter((moment) => moment !== at))
      : knower + " believes " + listed(judgment.believes);
  const origin = judgment.origin;
  if (judgment.hearing === "leak" && origin !== null) {
    const where =
      origin.knower === null
        ? "the world holds " + listed(origin.values) + WHEN[origin.when] + (origin.at === at ? "" : origin.at)
        : origin.knower + " believes " + listed(origin.values) + " here";
    return where + "; " + theirs;
  }
  if (judgment.hearing === "invented") {
    return "nothing in the world or another mind holds it; " + theirs;
  }
  return judgment.hearing === "lie" ? theirs + ", and says otherwise" : theirs;
}

export function answerSaid(call: ReaderCall<SaidInput>, worlds: Worlds): unknown {
  const { world, knower, text, states: given } = call.arguments;
  const { minds, at } = askedOf(call, worlds);
  const states = (given ?? []).map(statedOf);
  if (states.length === 0) {
    return refusal(
      "nothing to judge: hand each claim the character's words make as --states, one JSON object each, such as " +
        JSON.stringify({
          sentence: "The ferry lay at the north berth.",
          subject: "ferry",
          predicate: "berth",
          value: "north",
        }),
      { knower },
    );
  }
  const words = text === undefined ? null : proseForm(text);
  const verdicts = states.map((stated) => {
    if (words !== null && !words.includes(proseForm(stated.sentence))) {
      return {
        ...stated,
        hearing: "unplaced" as const,
        believes: null,
        origin: null,
        learns: [],
        reason: "the words do not read this sentence; quote it exactly as said",
      };
    }
    const judgment = minds.judge(knower, at, stated);
    return { ...stated, ...judgment, reason: hearingReason(knower, at, judgment) };
  });
  const counts = Object.fromEntries(
    HEARINGS.map((hearing) => [hearing, verdicts.filter((verdict) => verdict.hearing === hearing).length]),
  ) as Record<Hearing | "unplaced", number>;
  const tally = HEARINGS.filter((hearing) => counts[hearing] > 0)
    .map((hearing) => counts[hearing] + " " + (hearing === "leak" ? "LEAK" : hearing))
    .join(", ");
  const head =
    "What " +
    knower +
    " said at " +
    at +
    ", against their own mind in " +
    world +
    ": " +
    tally +
    (counts.leak > 0 ? "; the wall leaked " + counts.leak + " time(s)" : "; nothing they cannot know");
  const lines = verdicts.map(
    (verdict) =>
      (verdict.hearing === "leak" || verdict.hearing === "lie" ? verdict.hearing.toUpperCase() : verdict.hearing) +
      "  " +
      JSON.stringify(clipped(verdict.sentence)) +
      "  " +
      verdict.subject +
      " " +
      verdict.predicate +
      (verdict.value === null ? "" : (verdict.denies ? " is not " : " = ") + clipped(verdict.value)) +
      ": " +
      verdict.reason,
  );
  return {
    kind: "answer",
    text: [head, ...lines].join("\n"),
    data: { world, knower, at, sealed: counts.leak === 0, verdicts, counts },
  };
}

function gapLine(gap: Gap, reader: Belief | null, belief: Belief | null, knower: string, learns: string[]): string {
  const slot = (belief ?? reader) as Belief;
  const theirs =
    belief === null
      ? knower + " does not know it yet, " + learnsText(learns)
      : knower +
        " believes " +
        listed(belief.values) +
        (belief.standing === "knows" ? "" : " (" + belief.standing + ")");
  const readers =
    reader === null
      ? "the reader has not been told"
      : "the reader holds " + listed(reader.values) + (reader.standing === "knows" ? "" : " (" + reader.standing + ")");
  return (
    gap.toUpperCase() +
    "  " +
    slot.subject +
    " " +
    slot.predicate +
    ": " +
    readers +
    "; " +
    theirs +
    (gap === "shared misbelief" ? "; it holds " + listed(belief?.holds ?? null) : "")
  );
}

export function answerGaps(call: ReaderCall<GapsInput>, worlds: Worlds): unknown {
  const { world, scene } = call.arguments;
  const minds = new Minds(worlds.view(world, null));
  const vantage = vantageOf(minds, worlds.view(world, null), world, call.arguments);
  if (vantage.through === null) {
    return refusal(
      "gaps sets the reader beside the characters: give --told <position>, or a scene landed with --order",
      {},
    );
  }
  const through = vantage.through;
  const named = call.arguments.knower ?? [];
  const knowers = named.length > 0 ? named : minds.knowers();
  for (const knower of knowers) {
    knownKnower(minds, world, knower);
  }
  const gaps = minds.tracked().flatMap((slot) => {
    const [subject, predicate] = splitSlot(slot);
    const reader = minds.readerBeliefs(vantage.at, through, [slot])[0] ?? null;
    return knowers
      .filter((knower) => minds.slotsOf(knower).includes(slot))
      .flatMap((knower) => {
        const belief = minds.belief(knower, subject, predicate, vantage.at);
        const gap = gapOf(reader, belief);
        if (gap === null) {
          return [];
        }
        const learns = belief === null ? minds.learnsAt(knower, subject, predicate) : [];
        return [{ gap, knower, subject, predicate, reader, belief, learns }];
      });
  });
  const head =
    gaps.length +
    " gap(s) between the reader and the characters of " +
    world +
    " at " +
    (scene === undefined ? vantage.at + ", read through " + vantage.told : scene + " (" + vantage.at + ")");
  return {
    kind: "answer",
    text: [head, ...gaps.map((item) => gapLine(item.gap, item.reader, item.belief, item.knower, item.learns))].join(
      "\n",
    ),
    data: { world, at: vantage.at, told: vantage.told, gaps },
  };
}

export function answerReveals(call: ReaderCall<RevealsInput>, worlds: Worlds): unknown {
  const { world, subject: only, predicate: onlyPredicate } = call.arguments;
  const minds = new Minds(worlds.view(world, null));
  const reveals = minds
    .tracked()
    .map(splitSlot)
    .filter(([subject, predicate]) => (only ?? subject) === subject && (onlyPredicate ?? predicate) === predicate)
    .map(([subject, predicate]) => {
      const told = minds.tellings(subject, predicate).map(({ position, row }) => ({
        position,
        ...statementOf(row),
      }));
      const learned = minds
        .inStoryOrder(minds.learnings.filter((row) => row.subject === subject && row.predicate === predicate))
        .filter((row) => minds.timeline.has(row.at as string))
        .map((row) => ({
          knower: row.knower as string,
          at: row.at as string,
          from: row.teller,
          source: row.source,
          values: minds.belief(row.knower as string, subject, predicate, row.at as string)?.values ?? [],
        }));
      return { subject, predicate, told, learned };
    });
  const lines = reveals.flatMap((reveal) => [
    reveal.subject + " " + reveal.predicate,
    "  the reader is " +
      (reveal.told.length === 0
        ? "never told"
        : "told: " +
          reveal.told.map((item) => item.position + " " + listed([item.value]) + " (of " + item.at + ")").join("; ")),
    ...reveal.learned.map(
      (item) =>
        "  " +
        item.knower +
        " learns at " +
        item.at +
        (item.from === null ? "" : " from " + item.from) +
        (item.source === null ? "" : ", shown at " + item.source) +
        ": " +
        listed(item.values),
    ),
  ]);
  const head = reveals.length + " piece(s) of tracked knowledge in " + world;
  return { kind: "answer", text: [head, ...lines].join("\n"), data: { world, reveals } };
}

/** What a telling gives the reader: a new slot, a later turn of it, or a reversal. */
interface Learned {
  readonly telling: Telling;
  readonly turn: "learns" | "moves" | "reverses";
  readonly was: Telling | null;
  readonly standing: Standing;
  readonly holds: readonly (string | null)[] | null;
}

interface AnsweredAsk {
  readonly ask: Telling;
  readonly by: Telling;
  readonly scenes: number;
}

interface Ironic {
  readonly gap: Gap;
  readonly knower: string;
  readonly subject: string;
  readonly predicate: string;
  readonly reader: Belief | null;
  readonly belief: Belief | null;
}

interface ReadStep {
  readonly position: string;
  readonly scene: string | null;
  readonly at: string | null;
  readonly learns: readonly Learned[];
  readonly asks: readonly Telling[];
  readonly hints: readonly Telling[];
  readonly answers: readonly AnsweredAsk[];
  readonly open: readonly Telling[];
  readonly opens: readonly Ironic[];
  readonly closes: readonly Ironic[];
}

/** Where the telling fails the reader: a reveal spoiled or unset, a question or hint hanging. */
interface ReadFinding {
  readonly kind: "spoiled" | "unforeshadowed" | "empty" | "unanswered" | "unpaid" | "misled";
  readonly telling: Telling;
  readonly earlier: Telling | null;
  readonly holds: readonly (string | null)[] | null;
}

function ironicKey(item: Ironic): string {
  return item.gap + "\u0000" + item.knower + "\u0000" + slotKey(item.subject, item.predicate);
}

function tellingText(telling: Telling): string {
  return (
    telling.subject +
    " " +
    telling.predicate +
    (telling.value === null ? "" : " " + listed([telling.value])) +
    (telling.voice === null ? "" : " (said by " + telling.voice + ")")
  );
}

function whereText(telling: Telling): string {
  return telling.position + (telling.scene === null ? "" : " " + telling.scene);
}

/** The telling read in order, step by step, and what it leaves the reader with at the end. */
function readingOf(minds: Minds, knowers: readonly string[]): { steps: ReadStep[]; findings: ReadFinding[] } {
  const tellings = minds.tellingsAll();
  const scenes = [...minds.scenes.values()].filter(
    (scene) => scene.told !== null && minds.timeline.has(scene.at as string),
  );
  const positions = [
    ...new Set([...tellings.map((t) => t.position), ...scenes.map((scene) => scene.told as string)]),
  ].sort(comparePosition);
  const findings: ReadFinding[] = [];
  const steps: ReadStep[] = [];
  let open: { ask: Telling; index: number }[] = [];
  let irony = new Map<string, Ironic>();
  const earlierMark = (telling: Telling, position: string) =>
    minds
      .slotTellings(telling.subject, telling.predicate)
      .some(
        (other) =>
          comparePosition(other.position, position) < 0 &&
          (other.mode === "asks" ||
            (other.mode === "hints" && (other.value === null || matches(other.value, telling.value as string)))),
      );
  positions.forEach((position, index) => {
    const before = (other: string) => comparePosition(other, position) < 0;
    const upto = (other: string) => comparePosition(other, position) <= 0;
    const here = tellings.filter((telling) => comparePosition(telling.position, position) === 0);
    const scene = scenes.find((row) => comparePosition(row.told, position) === 0) ?? null;
    const at = scene === null ? null : (scene.at as string);
    const learns: Learned[] = [];
    const seen = new Set<string>();
    for (const telling of here.filter((t) => t.value !== null && (t.mode === "states" || t.mode === "reveals"))) {
      const was = minds.readerHolds(telling.subject, telling.predicate, telling.at, before);
      const holds = minds.truth(telling.subject, telling.predicate, telling.at);
      const repeated = was !== null && was.value !== null && sameValue(was.value, telling.value as string);
      if (
        telling.mode === "reveals" &&
        repeated &&
        (was.voice === null || toldStanding(was.value, holds) === "knows") &&
        !minds.learnings.some(
          (row) => row.subject === telling.subject && row.predicate === telling.predicate && row.at === telling.at,
        )
      ) {
        findings.push({ kind: "spoiled", telling, earlier: was, holds: holds?.values ?? null });
      }
      const key = slotKey(telling.subject, telling.predicate) + "\u0000" + telling.at + "\u0000" + telling.value;
      if (repeated || seen.has(key)) {
        continue;
      }
      seen.add(key);
      const turn =
        was === null
          ? "learns"
          : !minds.fixed(telling.predicate) && minds.timeline.standsAfter(telling.at, was.at)
            ? "moves"
            : "reverses";
      learns.push({ telling, turn, was, standing: toldStanding(telling.value, holds), holds: holds?.values ?? null });
      const twist = turn === "reverses" || (telling.mode === "reveals" && minds.fixed(telling.predicate));
      if (twist && !earlierMark(telling, position)) {
        findings.push({ kind: "unforeshadowed", telling, earlier: was, holds: holds?.values ?? null });
      }
    }
    for (const telling of here.filter((t) => t.mode === "reveals" && t.value === null)) {
      findings.push({ kind: "empty", telling, earlier: null, holds: null });
    }
    const asks = here.filter((t) => t.mode === "asks");
    const hints = here.filter((t) => t.mode === "hints");
    open = [...open, ...asks.map((ask) => ({ ask, index }))];
    const answers: AnsweredAsk[] = [];
    open = open.filter(({ ask, index: asked }) => {
      const held = minds.readerHolds(ask.subject, ask.predicate, ask.at, upto);
      const truth = minds.truth(ask.subject, ask.predicate, ask.at);
      const by =
        held !== null && toldStanding(held.value, truth) === "knows"
          ? held
          : minds.readerHolds(ask.subject, ask.predicate, ask.at, upto, true);
      if (by === null) {
        return true;
      }
      answers.push({ ask, by, scenes: index - asked });
      return false;
    });
    const now = new Map<string, Ironic>();
    if (at !== null) {
      for (const knower of knowers) {
        for (const slot of minds.slotsOf(knower)) {
          const [subject, predicate] = splitSlot(slot);
          const reader = minds.readerBeliefs(at, upto, [slot])[0] ?? null;
          const belief = minds.belief(knower, subject, predicate, at);
          const gap = gapOf(reader, belief);
          if (gap !== null) {
            const item = { gap, knower, subject, predicate, reader, belief };
            now.set(ironicKey(item), item);
          }
        }
      }
    }
    const opens = at === null ? [] : [...now].filter(([key]) => !irony.has(key)).map(([, item]) => item);
    const closes = at === null ? [] : [...irony].filter(([key]) => !now.has(key)).map(([, item]) => item);
    if (at !== null) {
      irony = now;
    }
    steps.push({
      position,
      scene: scene === null ? null : (scene.name as string),
      at,
      learns,
      asks,
      hints,
      answers,
      open: open.map(({ ask }) => ask),
      opens,
      closes,
    });
  });
  const once = (telling: Telling, kind: ReadFinding["kind"], seen: Set<string>) => {
    const key = slotKey(telling.subject, telling.predicate);
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({ kind, telling, earlier: null, holds: null });
    }
  };
  const asked = new Set<string>();
  for (const { ask } of open) {
    once(ask, "unanswered", asked);
  }
  const hinted = new Set<string>();
  for (const hint of tellings.filter((t) => t.mode === "hints")) {
    const told = minds
      .slotTellings(hint.subject, hint.predicate)
      .some((other) => other.value !== null && (other.mode === "states" || other.mode === "reveals"));
    if (!told) {
      once(hint, "unpaid", hinted);
    }
  }
  const all = () => true;
  const misled = new Set<string>();
  for (const telling of [...tellings].reverse()) {
    const slot = slotKey(telling.subject, telling.predicate);
    if (telling.value === null || (telling.mode !== "states" && telling.mode !== "reveals") || misled.has(slot)) {
      continue;
    }
    const last = minds.readerHolds(telling.subject, telling.predicate, telling.at, all);
    const holds = minds.truth(telling.subject, telling.predicate, telling.at);
    const ever = minds
      .turns(telling.subject, telling.predicate)
      .some((moment) =>
        holdsAny(minds.truth(telling.subject, telling.predicate, moment)?.values ?? [], last?.value ?? null),
      );
    if (last !== null && holds !== null && !ever && toldStanding(last.value, holds) === "wrong") {
      misled.add(slot);
      findings.push({ kind: "misled", telling: last, earlier: null, holds: holds.values });
    }
  }
  const rank: readonly ReadFinding["kind"][] = ["spoiled", "unforeshadowed", "empty", "unanswered", "unpaid", "misled"];
  findings.sort(
    (a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind) || comparePosition(a.telling.position, b.telling.position),
  );
  return { steps, findings };
}

function ironicText(item: Ironic): string {
  return item.gap + " with " + item.knower + " on " + item.subject + " " + item.predicate;
}

function stepLines(step: ReadStep): string[] {
  const head =
    step.position +
    (step.scene === null ? "" : " " + step.scene) +
    (step.at === null ? "" : " (" + step.at + ")") +
    ", " +
    step.open.length +
    " question(s) open";
  const learned = step.learns.map((item) => {
    const told = tellingText(item.telling);
    const marks = item.telling.mode === "reveals" ? "reveals " : "";
    const standing = item.standing === "knows" ? "" : " [" + item.standing + ", it holds " + listed(item.holds) + "]";
    if (item.turn === "reverses") {
      const was = item.was as Telling;
      return "  " + marks + "REVERSES " + told + standing + "; told " + listed([was.value]) + " at " + whereText(was);
    }
    return "  " + (marks === "" ? (item.turn === "moves" ? "then " : "told ") : marks) + told + standing;
  });
  return [
    head,
    ...learned,
    ...step.asks.map((ask) => "  asks " + ask.subject + " " + ask.predicate),
    ...step.hints.map((hint) => "  hints " + tellingText(hint)),
    ...step.answers.map(
      (item) =>
        "  answers " +
        item.ask.subject +
        " " +
        item.ask.predicate +
        ", asked at " +
        whereText(item.ask) +
        " (" +
        item.scenes +
        " step(s) open)",
    ),
    ...step.opens.map((item) => "  opens " + ironicText(item)),
    ...step.closes.map((item) => "  closes " + ironicText(item)),
  ];
}

function readFindingLine(finding: ReadFinding): string {
  const told = tellingText(finding.telling) + " at " + whereText(finding.telling);
  switch (finding.kind) {
    case "spoiled":
      return "SPOILED  reveals " + told + ", already told at " + whereText(finding.earlier as Telling);
    case "unforeshadowed":
      return (
        "UNFORESHADOWED  " +
        (finding.telling.mode === "reveals" ? "reveals " : "reverses to ") +
        told +
        ", with no hint or question of it before" +
        (finding.earlier === null ? "" : "; the reader held " + listed([finding.earlier.value]))
      );
    case "empty":
      return "EMPTY  reveals " + told + ", which the scene does not tell and nothing holds there";
    case "unanswered":
      return (
        "UNANSWERED  asks " +
        finding.telling.subject +
        " " +
        finding.telling.predicate +
        " at " +
        whereText(finding.telling) +
        ", never told"
      );
    case "unpaid":
      return "UNPAID  hints " + told + ", never told after";
    case "misled":
      return "MISLED  the reader ends holding " + told + "; it holds " + listed(finding.holds);
  }
}

export function answerReading(call: ReaderCall<ReadingInput>, worlds: Worlds): unknown {
  const { world } = call.arguments;
  const minds = new Minds(worlds.view(world, null));
  const named = call.arguments.knower ?? [];
  for (const knower of named) {
    knownKnower(minds, world, knower);
  }
  const { steps, findings } = readingOf(minds, named.length > 0 ? named : minds.knowers());
  const head =
    "The telling of " +
    world +
    " in " +
    steps.length +
    " step(s): " +
    findings.length +
    " finding(s)" +
    (steps.length === 0 ? "; no scene or fact has a book position: land scenes with --order" : "");
  return {
    kind: "answer",
    text: [head, ...findings.map(readFindingLine), ...steps.flatMap(stepLines)].join("\n"),
    data: { world, findings, steps },
  };
}
