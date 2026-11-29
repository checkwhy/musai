import { Causes, entryText } from "./causes.ts";
import { keptLine, keptOf } from "./contract.ts";
import { refusal } from "./errors.ts";
import type {
  AtInput,
  BriefInput,
  CheckInput,
  ContradictionsInput,
  HolesInput,
  OverviewInput,
  StaleInput,
  Stated,
  TimelineInput,
} from "./inputs.ts";
import { begins, breakLine, breaksOf, fallsOn, Lawbook, lawsOf, StoryClock, ZERO } from "./laws.ts";
import { type Belief, holeLine, knownKnower, learnsText, listed, Minds, secretLine } from "./minds.ts";
import { statedEach } from "./plans.ts";
import {
  CONFLICTS,
  changeLine,
  holdingLine,
  isConflict,
  PROSE_STATES,
  SETTLED,
  sceneState,
  unreviewed,
  verdictLine,
  verdictOf,
} from "./prose.ts";
import {
  byText,
  type Holding,
  isFact,
  latestByName,
  type ProseState,
  type ReaderCall,
  type Row,
  type SceneState,
  type Statement,
  type Term,
  type Verdict,
  type ViewRow,
} from "./rows.ts";
import { bounded, holdingsOf, holesOf } from "./stave.ts";
import { contractTerms, type Entry, entryOf, hasContract, kindsOf, slotKey, vocabularyOf } from "./vocabulary.ts";
import {
  clipped,
  isNarration,
  matches,
  proseForm,
  sentencesOf,
  valueList,
  type Width,
  widthOf,
  withBelow,
} from "./words.ts";
import {
  comparePosition,
  factGroups,
  holdingKey,
  keyMatches,
  knownMoment,
  landedScene,
  SlotReading,
  statementOf,
  statesOf,
  stillSaid,
  Timeline,
  type Worlds,
} from "./worlds.ts";

function unreviewedNote(holdings: readonly Holding[]): string {
  const count = holdings.filter(unreviewed).length;
  return count === 0 ? "" : ", " + count + " rest only on unreviewed machine readings";
}

export function answerAt(call: ReaderCall<AtInput>, worlds: Worlds): unknown {
  const { world, at, subject } = call.arguments;
  const width = widthOf(call.arguments);
  const now = worlds.view(world, null);
  knownMoment(new Timeline(now), world, at);
  const timeline = new Timeline(now);
  const holdings = bounded(
    holdingsOf(now, at, subject === undefined ? [] : [subject], timeline),
    now,
    worlds.unsettled(world, null),
    at,
    subject === undefined ? [] : [subject],
    timeline,
  );
  const contested = holdings.filter((holding) => holding.contested).length;
  const clock = new StoryClock(new Lawbook(now, [], null, worlds.next()));
  const dated = clock.network.most(ZERO, begins(at)) < Number.POSITIVE_INFINITY;
  const falls = dated || clock.network.most(begins(at), ZERO) < Number.POSITIVE_INFINITY ? fallsOn(clock, at) : null;
  const head =
    holdings.length +
    " fact(s) hold in " +
    world +
    " at " +
    at +
    (falls === null ? "" : ", which starts " + falls) +
    (contested > 0 ? ", " + contested + " contested" : "") +
    unreviewedNote(holdings);
  const lines = holdings.map((holding) => holdingLine(holding, world, width));
  return { kind: "answer", text: [head, ...lines].join("\n"), data: { world, at, falls, holdings } };
}

export function answerBrief(call: ReaderCall<BriefInput>, worlds: Worlds): unknown {
  const { world, scene: named, at, reads } = call.arguments;
  const width = widthOf(call.arguments);
  const now = worlds.view(world, null);
  const asOf = worlds.next();
  if (named === undefined) {
    if (at === undefined) {
      return refusal("a brief needs --scene, for a landed scene, or --at, for one not yet written", {});
    }
    knownMoment(new Timeline(now), world, at);
    const timeline = new Timeline(now);
    const holdings = bounded(
      holdingsOf(now, at, reads ?? [], timeline),
      now,
      worlds.unsettled(world, null),
      at,
      reads ?? [],
      timeline,
    );
    const held = new Set(holdings.map((holding) => holding.subject + "/" + holding.predicate));
    const elsewhere = [
      ...new Set(
        now
          .filter(isFact)
          .filter(
            (row) =>
              (reads ?? []).length === 0 ||
              (reads ?? []).some((key) => keyMatches(key, row.subject as string, row.predicate as string)),
          )
          .map((row) => row.subject + "/" + row.predicate),
      ),
    ]
      .filter((key) => !held.has(key))
      .sort();
    const text = [
      "Brief for a scene in " + world + " at " + at + ": " + holdings.length + " fact(s)" + unreviewedNote(holdings),
      ...holdings.map((holding) => holdingLine(holding, world, width)),
      ...(elsewhere.length > 0 ? ["Stated at other moments, holding nothing here: " + elsewhere.join(", ")] : []),
      "Check the draft with check --at " +
        at +
        " --text <prose> and a --states object per claim its sentences make, then land it with the scene verb,",
      "--as-of " + asOf + ", these reads and those claims, so a later change names each sentence it breaks.",
      "Claim what a sentence entails as well as what it says, marked implied: someone present or acting is alive",
      "and there, a search that finds nothing denies what canon puts there, a character using a fact knows it.",
      "Name such a fact by canon's own subject and predicate and copy canon's value, with denies where the",
      "sentence rules it out, so the lookup can quote both sides.",
    ];
    const data = { world, at, reads: reads ?? [], asOf: asOf, holdings, elsewhere };
    return { kind: "answer", text: text.join("\n"), data };
  }
  const state = sceneState(worlds, world, landedScene(now, world, named));
  const holdings = state.placed ? holdingsOf(now, state.at, state.reads) : [];
  const head =
    "Brief for scene " +
    named +
    " at " +
    state.at +
    (state.placed
      ? state.changes.length + state.conflicts.length === 0
        ? ": current, nothing it read has moved"
        : ": STALE, " + state.changes.length + " fact(s) moved since it landed" + proseNote(state)
      : ": its moment is no longer in the timeline");
  const text = [
    head,
    ...state.changes.map((change) => changeLine(change, width)),
    ...state.conflicts.map((verdict) => "  " + verdictLine(verdict)),
    ...termLines(landedScene(now, world, named), width),
    "Holds now:",
    ...holdings.map((holding) => holdingLine(holding, world, width)),
    ...(state.changes.length + state.conflicts.length > 0
      ? ["Reland the revised scene in " + world + " with --as-of " + asOf + "."]
      : []),
  ];
  return { kind: "answer", text: text.join("\n"), data: { world, scene: state, asOf, holdings } };
}

const TERM_LEADS: Readonly<Record<Term | "relies", string>> = {
  before: "Opens with",
  after: "Ends with",
  keeps: "Keeps",
  relies: "Acts on",
};

/** A planned scene's contract as a writer reads it; contract sets each term against canon. */
function termLines(scene: Row, width: Width): string[] {
  if (!hasContract(scene)) {
    return [];
  }
  const terms = { ...contractTerms(scene), relies: JSON.parse(scene.relies ?? "[]") as string[] };
  return [
    "The scene's contract (check it against canon with contract --scene " + scene.name + "):",
    ...(["before", "after", "keeps", "relies"] as const).flatMap((term) =>
      terms[term].map((raw) => {
        const entry = entryOf(raw) as Entry;
        const whose =
          term === "keeps"
            ? entry.knower === null
              ? " from the reader"
              : " from " + entry.knower
            : entry.knower === null || term === "relies"
              ? ""
              : ", believed by " + entry.knower;
        return (
          "  " +
          TERM_LEADS[term] +
          whose +
          ": " +
          (term === "relies" && entry.knower !== null ? entry.knower + " acting on " : "") +
          entry.subject +
          " " +
          entry.predicate +
          (entry.value === null ? "" : " = " + clipped(entry.value, width))
        );
      }),
    ),
  ];
}

/** Whose eyes prose is told through, and the moment they tell it from. */
interface Teller {
  readonly minds: Minds;
  readonly knower: string;
  readonly learned: ReadonlySet<string>;
  readonly hindsight: string | null;
  readonly strict: boolean;
}

/** A narration claim on what someone learns, judged by what the teller believes, not by canon;
 * of themselves a teller knows what holds unless a learning says otherwise. */
function tellerVerdict(teller: Teller, asked: string, stated: Stated, canon: Verdict): Verdict {
  const { minds, knower } = teller;
  const slot = slotKey(stated.subject, stated.predicate);
  const tracked = teller.learned.has(slot) || (teller.strict && canon.canon.length > 0);
  if (!isNarration(stated.voice) || stated.change || !tracked) {
    return canon;
  }
  const then = minds.belief(knower, stated.subject, stated.predicate, asked);
  if (then === null && stated.subject === knower) {
    return canon;
  }
  const later =
    teller.hindsight === null ? null : minds.belief(knower, stated.subject, stated.predicate, teller.hindsight);
  const agrees = (belief: Belief | null): boolean => {
    if (belief === null || belief.values.length === 0) {
      return false;
    }
    const held =
      stated.value === null || belief.values.some((value) => value !== null && matches(value, stated.value as string));
    return held !== stated.denies;
  };
  const theirs = (belief: Belief, when: string) => knower + " believes " + listed(belief.values) + " " + when;
  if (then !== null && agrees(then)) {
    const state: ProseState = then.standing === "knows" ? "holds" : "believed";
    return {
      ...stated,
      state,
      canon: canon.canon,
      reason:
        theirs(then, "at " + asked) +
        (state === "believed" ? ", as the telling has it; canon holds " + listed(then.holds) : ""),
    };
  }
  if (later !== null && agrees(later)) {
    return {
      ...stated,
      state: "hindsight",
      canon: canon.canon,
      reason: theirs(later, "by " + teller.hindsight) + ", the moment the telling looks back from",
    };
  }
  const known = [then, later].find((belief) => (belief?.values.length ?? 0) > 0) ?? null;
  if (known === null) {
    return {
      ...stated,
      state: "leak",
      canon: canon.canon,
      reason:
        knower +
        " does not know " +
        stated.subject +
        " " +
        stated.predicate +
        " at " +
        asked +
        (teller.hindsight === null ? "" : " nor by " + teller.hindsight) +
        "; " +
        learnsText(minds.learnsAt(knower, stated.subject, stated.predicate)),
    };
  }
  const when = known === then ? "at " + asked : "by " + teller.hindsight;
  if (!stated.denies && canon.state === "holds") {
    return { ...stated, state: "leak", canon: canon.canon, reason: "canon holds it, but " + theirs(known, when) };
  }
  return {
    ...stated,
    state: "contradicts",
    canon: canon.canon,
    reason: "the prose says otherwise than " + theirs(known, when),
  };
}

export function answerCheck(call: ReaderCall<CheckInput>, worlds: Worlds): unknown {
  const { world, scene: named, from, at: asked, text, states: given, knower, hindsight } = call.arguments;
  const now = worlds.view(world, null);
  const asOf = worlds.next();
  const timeline = new Timeline(now);
  const minds = knower === undefined ? null : new Minds(now);
  if (minds !== null) {
    knownKnower(minds, world, knower as string);
  }
  if ((hindsight !== undefined || call.arguments.strict === true) && minds === null) {
    return refusal("--hindsight and --strict read through a teller: name them with --knower", {});
  }
  if (hindsight !== undefined) {
    knownMoment(timeline, world, hindsight);
  }
  const teller: Teller | null =
    minds === null
      ? null
      : {
          minds,
          knower: knower as string,
          learned: new Set(minds.learnings.map((row) => slotKey(row.subject as string, row.predicate as string))),
          hindsight: hindsight ?? null,
          strict: call.arguments.strict === true,
        };
  const judged = (moment: string, stated: Stated): Verdict => {
    const canon = verdictOf(timeline, now, moment, stated);
    return teller === null ? canon : tellerVerdict(teller, moment, stated, canon);
  };
  if (named === undefined && asked === undefined) {
    return refusal("a check needs --scene, for a landed scene, or --at, for prose not yet landed", {});
  }
  const landed =
    asked === undefined
      ? landedScene(now, world, named as string)
      : named === undefined
        ? undefined
        : latestByName(now, "scene").get(named);
  const at = asked ?? (landed?.at as string);
  knownMoment(timeline, world, at);
  if (from !== undefined) {
    knownMoment(timeline, world, from);
  }
  const span = from === undefined ? [at] : timeline.span(from, at);
  const states =
    given === undefined || given.length === 0
      ? landed === undefined
        ? []
        : statesOf(landed)
      : given.flatMap(statedEach);
  if (states.length === 0) {
    return refusal(
      "nothing to check: hand each claim a sentence of the prose makes as --states, one JSON object each, such as " +
        JSON.stringify({
          sentence: "The ferry lay at the north berth.",
          subject: "ferry",
          predicate: "berth",
          value: "north",
        }),
      { scene: named ?? null },
    );
  }
  const prose = text === undefined ? null : proseForm(text);
  const verdicts = states.map((stated): Verdict => {
    if (prose !== null && !prose.includes(proseForm(stated.sentence))) {
      return {
        ...stated,
        state: "unplaced",
        canon: [],
        reason: "the prose does not read this sentence; quote it exactly as written",
      };
    }
    if (stated.at !== null) {
      knownMoment(timeline, world, stated.at);
      return judged(stated.at, stated);
    }
    const read = span.map((moment) => judged(moment, stated));
    const settled = read.filter((verdict) => SETTLED.includes(verdict.state));
    const best = settled.sort((a, b) => SETTLED.indexOf(a.state) - SETTLED.indexOf(b.state))[0];
    return best ?? read.filter(isConflict).at(-1) ?? judged(at, stated);
  });
  const claimed = states.map((stated) => proseForm(stated.sentence));
  const unexamined =
    text === undefined
      ? []
      : sentencesOf(text).filter((sentence) => {
          const form = proseForm(sentence);
          return !claimed.some((claim) => claim.includes(form) || form.includes(claim));
        });
  const counts = Object.fromEntries(
    PROSE_STATES.map((state) => [state, verdicts.filter((verdict) => verdict.state === state).length]),
  ) as Record<ProseState, number>;
  const source = named === undefined ? null : "scene:" + named;
  const admit = verdicts
    .filter(
      (verdict) => (verdict.state === "new" || verdict.state === "voiced") && verdict.value !== null && !verdict.denies,
    )
    .map((verdict) => ({
      operation: "musai.world/fact",
      input: {
        world,
        subject: verdict.subject,
        predicate: verdict.predicate,
        ...(verdict.change ? { add: verdict.value } : { value: verdict.value }),
        at,
        ...(source === null ? {} : { source }),
        ...(verdict.voice === null ? {} : { voice: verdict.voice }),
      },
    }));
  const reads = [...new Set(verdicts.map((verdict) => verdict.subject + "/" + verdict.predicate))].sort();
  const relies = [
    ...new Set(
      verdicts
        .filter((verdict) => verdict.actor !== null && verdict.state !== "unplaced")
        .map(
          (verdict) =>
            verdict.actor +
            ":" +
            verdict.subject +
            "/" +
            verdict.predicate +
            (verdict.value === null || verdict.change ? "" : "=" + verdict.value),
        ),
    ),
  ].sort();
  const land =
    named === undefined
      ? []
      : [
          {
            operation: "musai.world/scene",
            input: {
              world,
              name: named,
              at,
              reads,
              ...(relies.length > 0 ? { relies } : {}),
              states: states.filter((_, index) => verdicts[index]?.state !== "unplaced"),
              asOf,
              ...(landed === undefined ? {} : contractTerms(landed, true)),
            },
          },
        ];
  const conflicts = PROSE_STATES.filter((state) => CONFLICTS.has(state)).reduce(
    (total, state) => total + counts[state],
    0,
  );
  const laws = lawsOf(now);
  const placed = states.filter((_, index) => verdicts[index]?.state !== "unplaced");
  const breaks =
    laws.length === 0
      ? []
      : breaksOf(new Lawbook(now, placed, at, asOf), laws).filter((found) =>
          found.because.some((cited) => cited.sentence !== null),
        );
  const kept = landed === undefined ? [] : keptOf(landed, verdicts);
  const tally = PROSE_STATES.filter((state) => counts[state] > 0)
    .map((state) => counts[state] + " " + state)
    .join(", ");
  const head =
    "Prose " +
    (named === undefined ? "" : "of " + named + " ") +
    "checked against " +
    world +
    " at " +
    at +
    ": " +
    tally +
    (conflicts > 0
      ? "; " +
        conflicts +
        " to fix in the prose or rule in canon" +
        (counts.voiced > 0 ? ", " + counts.voiced + " of them a character's word" : "")
      : "") +
    (breaks.length > 0 ? "; " + breaks.length + " break(s) of the world's laws" : "") +
    (kept.some((each) => each.prose !== "shown" && each.prose !== "kept")
      ? "; " +
        kept.filter((each) => each.prose !== "shown" && each.prose !== "kept").length +
        " term(s) of its contract unkept"
      : "");
  const textLines = [
    head,
    ...verdicts.map(verdictLine),
    ...breaks.map(breakLine),
    ...(kept.length > 0 ? ["Its contract, against the prose's claims:", ...kept.map(keptLine)] : []),
    ...(unexamined.length > 0
      ? [
          unexamined.length + " sentence(s) no claim covers:",
          ...unexamined.map((sentence) => "  \u00b7 " + JSON.stringify(clipped(sentence))),
        ]
      : []),
    ...(admit.length > 0
      ? [admit.length + " fact(s) to admit with the fact verb, a new one or a character's word, at " + at]
      : []),
    ...(land.length > 0
      ? ["Land the scene with its claims and --as-of " + asOf + ", so a later change names each sentence it breaks."]
      : []),
    ...(text === undefined ? ["No --text was handed: each sentence is taken as quoted, unplaced in the prose."] : []),
  ];
  return {
    kind: "answer",
    text: textLines.join("\n"),
    data: {
      world,
      scene: named ?? null,
      at,
      asOf,
      placed: text !== undefined,
      verdicts,
      counts,
      ...(laws.length > 0 ? { breaks } : {}),
      ...(kept.length > 0 ? { contract: kept } : {}),
      unexamined,
      next: [...admit, ...land],
    },
  };
}

function staleScenes(worlds: Worlds, world: string): SceneState[] {
  return [...latestByName(worlds.view(world, null), "scene").values()]
    .map((scene) => sceneState(worlds, world, scene))
    .filter((state) => !state.placed || state.changes.length + state.conflicts.length > 0);
}

export function answerStale(call: ReaderCall<StaleInput>, worlds: Worlds): unknown {
  const { world, subject, predicate, contradicted } = call.arguments;
  const narrowed = (item: { readonly subject: string; readonly predicate: string }) =>
    (subject === undefined || item.subject === subject) && (predicate === undefined || item.predicate === predicate);
  const scenes = [...latestByName(worlds.view(world, null), "scene").values()]
    .map((scene) => sceneState(worlds, world, scene))
    .map((state) => ({
      ...state,
      changes: state.changes.filter(narrowed),
      conflicts: state.conflicts.filter(narrowed),
    }))
    .filter((state) =>
      contradicted === true
        ? state.conflicts.length > 0
        : !state.placed || state.changes.length + state.conflicts.length > 0,
    )
    .sort((a, b) => comparePosition(a.order, b.order) || byText(a.name, b.name));
  const lines = scenes.flatMap((state) => [
    state.name +
      " at " +
      state.at +
      (state.order === null ? "" : ", told at " + state.order) +
      (state.placed ? proseNote(state) : ": its moment is no longer in the timeline"),
    ...state.changes.map((change) => changeLine(change)),
    ...state.conflicts.map((verdict) => "  " + verdictLine(verdict)),
  ]);
  const broken = scenes.filter((state) => state.conflicts.length > 0).length;
  const head =
    scenes.length === 0
      ? contradicted === true
        ? "No landed scene of " + world + " states a sentence canon has since come to contradict."
        : "No landed scene of " + world + " read a fact that has moved since."
      : scenes.length +
        " scene(s) of " +
        world +
        " read facts that moved" +
        (broken > 0 ? ", " + broken + " with prose canon now contradicts" : "") +
        "; brief each with brief --scene <name>";
  return { kind: "answer", text: [head, ...lines].join("\n"), data: { world, scenes } };
}

/** What a stale scene's recorded prose says of the change, where it recorded any. */
function proseNote(state: SceneState): string {
  if (state.conflicts.length > 0) {
    return ": " + state.conflicts.length + " sentence(s) canon now contradicts";
  }
  return state.states > 0
    ? ": none of its " + state.states + " recorded claim(s) contradicts canon"
    : ": no prose claims recorded";
}

/** Each slot read two ways at once at some end of the story, once however many ends read it. */
function contradictionsOf(rows: readonly ViewRow[], timeline: Timeline, reads: readonly string[]): Holding[] {
  const found = new Map<string, Holding>();
  const kinds = kindsOf(rows);
  const ends = timeline.ends();
  for (const group of factGroups(rows, reads)) {
    const kind = kinds.get(group[0]?.predicate as string) ?? "changes";
    // A sum or a many-valued slot holds all it is told at once, so it is never contested.
    if (group[0]?.kind === "amount" || group[0]?.kind === "facts" || kind === "many") {
      continue;
    }
    // A changing slot is read where stated too: two voices may dispute what a later one settles.
    const reached = ends.filter((end) =>
      group.some((row) => timeline.has(row.at as string) && timeline.applies(row.at as string, end)),
    );
    const stated = [...new Set(group.map((row) => row.at as string))].filter((at) => timeline.has(at));
    const reading = new SlotReading(timeline, group, kind);
    for (const end of kind === "fixed" ? reached.slice(0, 1) : [...stated, ...reached]) {
      const holding = reading.at(end);
      const key = holding === null ? "" : JSON.stringify(holding.stated);
      if (holding?.contested === true && !found.has(holdingKey(holding) + "\u0000" + key)) {
        found.set(holdingKey(holding) + "\u0000" + key, holding);
      }
    }
  }
  return [...found.values()].sort((a, b) =>
    byText(a.subject + "\u0000" + a.predicate, b.subject + "\u0000" + b.predicate),
  );
}

/** Voices disagree where none of them, the narration included, states two of the values itself. */
function disputed(holding: Holding): boolean {
  const told = new Map<string | null, Set<string | null>>();
  for (const statement of holding.stated) {
    told.set(statement.voice, (told.get(statement.voice) ?? new Set()).add(statement.value));
  }
  return told.size > 1 && [...told.values()].every((values) => values.size === 1);
}

export function statementLine(statement: Statement): string {
  return (
    "    " +
    (statement.value === null ? "(set)" : clipped(statement.value)) +
    "  (" +
    [
      statement.voice === null ? "narration" : "per " + statement.voice,
      "at " + statement.at,
      statement.source,
      statement.cites === null ? null : "from " + statement.cites,
    ]
      .filter((part) => part !== null)
      .join(", ") +
    ")"
  );
}

export function answerContradictions(call: ReaderCall<ContradictionsInput>, worlds: Worlds): unknown {
  const { world, subject } = call.arguments;
  const now = worlds.view(world, null);
  const timeline = new Timeline(now);
  const kinds = kindsOf(now);
  const contested = contradictionsOf(now, timeline, subject === undefined ? [] : [subject]).map((holding) => ({
    ...holding,
    declared: kinds.get(holding.predicate) ?? "changes",
  }));
  const contradictions = contested.filter((holding) => !disputed(holding));
  const disputes = contested.filter(disputed);
  const head =
    contradictions.length +
    " slot(s) of " +
    world +
    " stated two ways at once by one voice, and " +
    disputes.length +
    " disputed between voices" +
    (contested.length > 0 ? "; why on a statement's fact shows the words it was read from" : "");
  const block = (holding: (typeof contested)[number]): string[] => [
    holding.subject + " " + holding.predicate + (holding.declared === "fixed" ? " (fixed for all time)" : "") + ":",
    ...holding.stated.map(statementLine),
  ];
  const lines = [
    ...contradictions.flatMap(block),
    ...(disputes.length > 0 ? ["disputed between voices:", ...disputes.flatMap(block)] : []),
  ];
  return { kind: "answer", text: [head, ...lines].join("\n"), data: { world, contradictions, disputes } };
}

export function answerOverview(call: ReaderCall<OverviewInput>, worlds: Worlds): unknown {
  const { world } = call.arguments;
  const now = worlds.view(world, null);
  const timeline = new Timeline(now);
  const moments = timeline.storyOrder();
  const scenes = [...latestByName(now, "scene").values()].sort(
    (a, b) => comparePosition(a.told, b.told) || byText(a.name, b.name),
  );
  const facts = now.filter(isFact);
  const unplaced = facts.filter(
    (row) => !timeline.has(row.at as string) || (row.until !== null && !timeline.has(row.until)),
  );
  const contested = contradictionsOf(now, timeline, []);
  const stale = staleScenes(worlds, world);
  const contradicted = stale.filter((state) => state.conflicts.length > 0).length;
  const causes = new Causes(now);
  const minds = causes.minds;
  const vocabulary = vocabularyOf([...now.filter((row) => !isFact(row)), ...stillSaid(now.filter(isFact))]);
  const knowers = minds.knowers();
  const end = moments.at(-1);
  const secrets = end === undefined ? [] : minds.secrets(end);
  const holes = holesOf(now, world);
  const plot = causes.recorded() ? causes.holes().length : null;
  const laws = lawsOf(now);
  const broken = laws.length === 0 ? [] : breaksOf(new Lawbook(now, [], null, worlds.next()), laws);
  const fork = worlds.fork(world, null);
  const bases = worlds.bases(world, null);
  const dropped = worlds.dropped(world);
  const text = [
    world + ": " + moments.length + " moment(s), " + facts.length + " fact record(s), " + scenes.length + " scene(s)",
    ...(fork === null
      ? []
      : [
          "A what-if of " +
            bases.join(" and ") +
            (fork.question === null ? "" : ": " + fork.question) +
            (dropped ? " (dropped)" : "; set it beside its base with compare"),
        ]),
    "Story order: " + (moments.length === 0 ? "(no moments yet: place one with the moment verb)" : moments.join(", ")),
    "Telling order: " +
      (scenes.length === 0
        ? "(no scenes landed)"
        : scenes
            .map((scene) => scene.name + " (" + scene.at + (scene.told === null ? "" : ", " + scene.told) + ")")
            .join(", ")),
    ...(unplaced.length > 0
      ? [unplaced.length + " fact(s) placed at a moment the timeline lacks; they apply nowhere"]
      : []),
    ...(contested.length > 0
      ? [contested.length + " contested slot(s) at the story's end: list them with contradictions"]
      : []),
    ...(stale.length > 0
      ? [
          stale.length +
            " stale scene(s)" +
            (contradicted > 0 ? ", " + contradicted + " with prose canon now contradicts" : "") +
            ": list them with stale",
        ]
      : []),
    ...(knowers.length > 0
      ? [knowers.length + " character(s) learn things: " + knowers.join(", ") + "; read one with knows --knower"]
      : []),
    ...(secrets.length > 0 ? ["Secrets at the story's end, " + end + ":", ...secrets.map(secretLine)] : []),
    ...(holes.length > 0 ? [holes.length + " knowledge hole(s): list them with holes"] : []),
    ...(plot === null
      ? []
      : [
          causes.links.length +
            " cause(s), " +
            causes.setups.length +
            " setup(s), " +
            plot +
            " plot hole(s) through causes: list them with plot, explain a fact with why",
        ]),
    ...(laws.length === 0
      ? []
      : [laws.length + " law(s), " + broken.length + " break(s) of them or of story time: list them with laws"]),
    "Subjects: " + (vocabulary.subjects.length === 0 ? "(none yet)" : vocabulary.subjects.join(", ")),
    "Predicates: " +
      (vocabulary.predicates.length === 0
        ? "(none yet)"
        : vocabulary.predicates
            .map(
              (predicate) =>
                predicate.name +
                " (" +
                predicate.kind +
                (predicate.means === undefined ? "" : ": " + predicate.means) +
                ")",
            )
            .join(", ")),
  ];
  return {
    kind: "answer",
    text: text.join("\n"),
    data: {
      world,
      fork: fork === null ? null : { bases, question: fork.question, dropped },
      moments,
      scenes: scenes.map((scene) => ({ name: scene.name, at: scene.at, order: scene.told })),
      facts: facts.length,
      unplaced: unplaced.map((row) => ({
        subject: row.subject,
        predicate: row.predicate,
        at: row.at,
        until: row.until,
      })),
      contested,
      stale: stale.map((state) => state.name),
      knowers,
      secrets,
      holes: holes.length,
      ...(plot === null ? {} : { plot }),
      ...(laws.length === 0 ? {} : { laws: laws.length, breaks: broken.length }),
      ...vocabulary,
    },
  };
}

export function answerTimeline(call: ReaderCall<TimelineInput>, worlds: Worlds): unknown {
  const { world, subject: only, knower: whose, at: when } = call.arguments;
  const width = widthOf(call.arguments);
  const now = worlds.view(world, null);
  const causes = new Causes(now);
  const minds = causes.minds;
  if (when !== undefined) {
    knownMoment(minds.timeline, world, when);
  }
  const about = (subject: string | null) => (only ?? subject) === subject && (whose === undefined || whose === subject);
  const order = minds.timeline.storyOrder();
  // Amounts one note joins at one moment are one event, so a subject's line names the others.
  const sharing = (row: ViewRow): string[] =>
    row.note === null || row.note === ""
      ? []
      : now
          .filter(
            (other) =>
              other.kind === "amount" &&
              other.retract !== 1 &&
              other.at === row.at &&
              other.note === row.note &&
              other.subject !== row.subject,
          )
          .map((other) => other.subject + " " + other.predicate + " adds " + statementOf(other).value)
          .filter((line, index, lines) => lines.indexOf(line) === index)
          .sort(byText);
  const moments = (when === undefined ? order : order.filter((at) => at === when)).map((at) => {
    const stated = now
      .filter((row) => isFact(row) && row.at === at && about(row.subject))
      .map((row) => ({
        subject: row.subject as string,
        predicate: row.predicate as string,
        ...statementOf(row),
        retract: row.retract === 1,
        ...(row.kind === "amount" ? { adds: true, note: row.note, with: sharing(row) } : {}),
      }))
      .sort((a, b) => byText(a.subject, b.subject) || byText(a.predicate, b.predicate) || byText(a.value, b.value));
    const learned = minds.learnings
      .filter((row) => row.at === at && (only ?? row.subject) === row.subject && (whose ?? row.knower) === row.knower)
      .map((row) => ({
        knower: row.knower as string,
        subject: row.subject as string,
        predicate: row.predicate as string,
        values: minds.belief(row.knower as string, row.subject as string, row.predicate as string, at)?.values ?? [],
        from: row.teller,
        source: row.source,
      }))
      .sort((a, b) => byText(a.knower, b.knower) || byText(a.subject, b.subject) || byText(a.predicate, b.predicate));
    const caused = causes.links
      .filter((link) => link.at === at && about(link.subject))
      .map((link) => ({
        subject: link.subject,
        predicate: link.predicate,
        value: causes.effectValue(link),
        because: link.because.map(entryText),
        chance: link.chance,
        note: link.note,
      }));
    return { at, stated, learned, caused };
  });
  const shown = moments.filter((moment) => moment.stated.length + moment.learned.length + moment.caused.length > 0);
  const lines = shown.flatMap((moment) => [
    moment.at,
    ...moment.stated.map(
      (item) =>
        "  " +
        item.subject +
        " " +
        item.predicate +
        (item.retract
          ? " unsaid"
          : item.adds === true
            ? " adds " +
              item.value +
              (item.note === null || item.note === "" ? "" : " for " + item.note) +
              (item.with === undefined || item.with.length === 0 ? "" : ", with " + item.with.join(", "))
            : " = " + listed([item.value], width)) +
        (item.voice === null ? "" : ", said by " + item.voice) +
        (item.cites === null ? "" : ", from " + item.cites) +
        (item.source === null ? "" : " (" + item.source + ")"),
    ),
    ...moment.learned.map((item) => {
      const values = valueList(item.values, width);
      return withBelow(
        "  " +
          item.knower +
          (item.from === null ? " learns " : " learns from " + item.from + " ") +
          item.subject +
          " " +
          item.predicate +
          ": " +
          values.inline,
        values.below,
      );
    }),
    ...moment.caused.map(
      (item) =>
        "  why " +
        item.subject +
        " " +
        item.predicate +
        (item.value === null ? "" : " = " + clipped(item.value, width)) +
        ": " +
        (item.chance ? "chance" : item.because.join(", ")) +
        (item.note === null ? "" : " (" + item.note + ")"),
    ),
  ]);
  const head =
    shown.length === 0
      ? "Nothing is stated, learned or caused in " +
        world +
        (only === undefined && whose === undefined && when === undefined ? "" : " for that")
      : world + " moment by moment: " + shown.length + " of " + moments.length + " moment(s)";
  return { kind: "answer", text: [head, ...lines].join("\n"), data: { world, moments: shown } };
}

export function answerHoles(call: ReaderCall<HolesInput>, worlds: Worlds): unknown {
  const { world, knower } = call.arguments;
  const holes = holesOf(worlds.view(world, null), world).filter(
    (hole) => knower === undefined || hole.knower === knower || hole.teller === knower,
  );
  const head =
    holes.length === 0
      ? "No character of " + world + " acts on or tells what they cannot know."
      : holes.length + " knowledge hole(s) in " + world;
  return { kind: "answer", text: [head, ...holes.map(holeLine)].join("\n"), data: { world, holes } };
}
