import { VerbRefusal } from "./errors.ts";
import type {
  CauseInput,
  FactInput,
  ForkInput,
  ImportInput,
  LawInput,
  LearnInput,
  MomentInput,
  PlayInput,
  PredicateInput,
  SameInput,
  SceneInput,
  SetupInput,
} from "./inputs.ts";
import { breakLine, breaksOf, Lawbook, lawsOf } from "./laws.ts";
import { playedBatch, statedOf } from "./plans.ts";
import { appendTo, DECIMAL, READER, type Row, TELL_MODES, TERM_NAMES, type ViewRow } from "./rows.ts";
import { type Entry, entryOf, heldSpelling, kindsOf, relianceOf, vocabularyOf } from "./vocabulary.ts";
import { refinements, speaking, Timeline, type Worlds } from "./worlds.ts";

/** A fact's input as one of three kinds: a value, one of many values, or an amount. */
export function factRefusal(input: FactInput): string | null {
  if (input.add !== undefined && (input.value !== undefined || input.multi === true || input.until !== undefined)) {
    return "an amount adds to a running sum: --add stands without --value, --multi or --until";
  }
  if (input.add !== undefined && !DECIMAL.test(input.add)) {
    return "--add takes an exact decimal such as 12 or -3.50, not " + JSON.stringify(input.add);
  }
  if (input.add === undefined && input.note !== undefined) {
    return "--note tells two amounts apart and stands only with --add";
  }
  if (input.retract === true && (input.until !== undefined || input.correct === true)) {
    return "--retract unsays a slot, and --until or --correct say a value";
  }
  if (input.retract === true && input.multi === true && input.value === undefined) {
    return "--retract with --multi unsays one value, named with --value";
  }
  return null;
}

export function learnRefusal(input: LearnInput): string | null {
  if (input.knower === READER || input.from === READER) {
    return "the reader learns from the telling, not as a character: give the fact a --source position instead";
  }
  if (input.from === input.knower) {
    return input.knower + " cannot learn from themselves: name who tells them, or leave --from out";
  }
  return null;
}

export function sceneRefusal(input: SceneInput): string | null {
  for (const term of TERM_NAMES) {
    for (const entry of input[term] ?? []) {
      const parsed = entryOf(entry);
      if (parsed === null) {
        return (
          "--" +
          term +
          " reads subject/predicate[=value], or knower:subject/predicate[=value], not " +
          JSON.stringify(entry)
        );
      }
      if (parsed.knower === READER) {
        return (
          "--" + term + " keeps the reader by naming no knower: write subject/predicate, not reader:" + entry.slice(7)
        );
      }
    }
  }
  for (const entry of input.relies ?? []) {
    const reliance = relianceOf(entry);
    if (reliance === null) {
      return "--relies reads knower:subject/predicate, or knower:subject/predicate=value, not " + JSON.stringify(entry);
    }
    if (reliance.knower === READER) {
      return "the reader acts on nothing in a scene: --relies names a character";
    }
  }
  for (const mode of TELL_MODES) {
    for (const entry of input[mode] ?? []) {
      const parsed = entryOf(entry);
      if (parsed === null || parsed.knower !== null) {
        return (
          "--" +
          mode +
          " reads subject/predicate or subject/predicate=value, for the reader, not " +
          JSON.stringify(entry)
        );
      }
    }
  }
  return null;
}

export function causeRefusal(input: CauseInput): string | null {
  if (input.retract === true) {
    return null;
  }
  const because = input.because ?? [];
  if (because.length === 0 && input.chance !== true) {
    return "a cause names what brings the fact about with --because, or marks it --chance";
  }
  for (const entry of because) {
    const parsed = entryOf(entry);
    if (parsed === null) {
      return (
        "--because reads subject/predicate, subject/predicate=value or knower:subject/predicate=value, not " +
        JSON.stringify(entry)
      );
    }
    if (parsed.knower === READER) {
      return "the reader acts on nothing in the world: --because names a fact, or a character acting on one";
    }
  }
  return null;
}

export function sameRefusal(input: SameInput): string | null {
  if ((input.subject === undefined) === (input.predicate === undefined)) {
    return "an identity names one alias: --subject or --predicate, not both and not neither";
  }
  return null;
}

export function playRefusal(input: PlayInput): string | null {
  return input.facts.length === 0
    ? "a move of play lands at least one fact: name what it makes hold with --facts"
    : importRefusal(playedBatch(input));
}

/** The first item the single verb would refuse, by its place in the batch, so none of it lands. */
export function importRefusal(input: ImportInput): string | null {
  const world = input.world;
  const items = [
    ...(input.facts ?? []).map((fact, index) => ["facts", index, factRefusal({ ...fact, world })] as const),
    ...(input.scenes ?? []).map((scene, index) => ["scenes", index, sceneRefusal({ ...scene, world })] as const),
    ...(input.causes ?? []).map((cause, index) => ["causes", index, causeRefusal({ ...cause, world })] as const),
    ...(input.learns ?? []).map((learn, index) => ["learns", index, learnRefusal({ ...learn, world })] as const),
    ...(input.same ?? []).map((same, index) => ["same", index, sameRefusal({ ...same, world })] as const),
  ];
  const first = items.find(([, , refused]) => refused !== null);
  if (first !== undefined) {
    return first[0] + "[" + first[1] + "] is refused, so nothing of the batch lands: " + first[2];
  }
  const count = [input.moments, input.facts, input.scenes, input.learns, input.same, input.causes, input.setups].reduce(
    (total, items) => total + (items ?? []).length,
    0,
  );
  return count === 0
    ? "an import lands moments, facts, scenes, learnings, identities, causes or setups: name at least one"
    : null;
}

/** A fact's input as one of three kinds: a value, one of many values, or an amount. */
export function forkRefusal(input: ForkInput): string | null {
  return input.base.includes(input.world) ? "a world cannot be a what-if of itself: name another --base" : null;
}

function respelt(role: string, name: string, held: string): string {
  return (
    role + " " + JSON.stringify(name) + " is spelled " + JSON.stringify(held) + " in this world: use that spelling"
  );
}

function stating(row: Row): string {
  return (
    JSON.stringify(row.value ?? "(set)") +
    " from " +
    row.at +
    (row.voice === null ? "" : ", per " + row.voice) +
    (row.source === null ? "" : ", stated at " + row.source)
  );
}

/** Refuses a fact that contradicts what its world says itself; a what-if overrides its bases. */
export function refuseContradiction(
  rows: readonly ViewRow[],
  said: readonly ViewRow[],
  input: FactInput,
  verb: string,
): void {
  const timeline = new Timeline(rows);
  for (const moment of [input.at, input.until]) {
    if (moment !== undefined && !timeline.has(moment)) {
      throw new VerbRefusal(moment + " is no moment of world " + input.world + ": place it first with the moment verb");
    }
  }
  const vocabulary = vocabularyOf(rows);
  const subject = heldSpelling(input.subject, vocabulary.subjects);
  const predicate = heldSpelling(
    input.predicate,
    vocabulary.predicates.map((held) => held.name),
  );
  if (subject !== undefined || predicate !== undefined) {
    throw new VerbRefusal(
      subject !== undefined
        ? respelt("subject", input.subject, subject)
        : respelt("predicate", input.predicate, predicate as string),
      [
        {
          operation: verb,
          input: { ...input, subject: subject ?? input.subject, predicate: predicate ?? input.predicate },
        },
      ],
    );
  }
  if (input.add !== undefined || input.retract === true) {
    return;
  }
  const kind = kindsOf(rows).get(input.predicate) ?? "changes";
  if (kind === "once" && input.until !== undefined) {
    throw new VerbRefusal(
      input.predicate + " is declared once: once stated it never stops holding, so it takes no --until",
    );
  }
  if (input.multi === true || kind === "many") {
    return;
  }
  const voice = input.voice ?? null;
  const value = input.value ?? null;
  const slots = new Map<string, Row[]>();
  for (const row of said) {
    if (row.kind === "fact" && row.subject === input.subject && row.predicate === input.predicate) {
      appendTo(slots, row.at as string, row);
    }
  }
  const differing = [...slots.values()]
    .flatMap(speaking)
    .filter((row) => row.retract === 0 && row.voice === voice && !refinements([row.value, value]));
  const sameSlot = differing.find((row) => row.at === input.at);
  if (input.correct !== true && sameSlot !== undefined) {
    throw new VerbRefusal(
      input.subject +
        " " +
        input.predicate +
        " already holds " +
        stating(sameSlot) +
        ": restate with --correct to replace it, or give the fact its own --voice where someone in the world says otherwise",
    );
  }
  const elsewhere = differing.filter((row) => row.at !== input.at && timeline.has(row.at as string));
  const clash =
    kind === "fixed"
      ? elsewhere[0]
      : kind === "once"
        ? elsewhere.find(
            (row) => timeline.applies(row.at as string, input.at) || timeline.applies(input.at, row.at as string),
          )
        : undefined;
  if (clash !== undefined) {
    throw new VerbRefusal(
      input.predicate +
        " is declared " +
        kind +
        (kind === "fixed" ? ", one value for all time" : ", never reverting once stated") +
        ", and " +
        input.subject +
        " holds " +
        stating(clash) +
        ": restate that fact with --correct at " +
        clash.at +
        " if the world has changed its mind",
    );
  }
}

/** A move whose facts the fact verb would refuse, or that would break a law at its moment. */
export function refuseBrokenPlay(worlds: Worlds, input: PlayInput, verb: string): void {
  const { world, at } = input;
  const rows = worlds.view(world, null);
  const said = worlds.mine(world, null);
  input.facts.forEach((fact, index) => {
    try {
      refuseContradiction(rows, said, { ...fact, world, at }, verb);
    } catch (error) {
      if (error instanceof VerbRefusal) {
        throw new VerbRefusal("facts[" + index + "] is refused, so none of the move lands: " + error.message);
      }
      throw error;
    }
  });
  const laws = lawsOf(rows);
  if (laws.length === 0) {
    return;
  }
  const claims = input.facts.map((fact) =>
    statedOf({
      sentence: [fact.subject, fact.predicate, fact.add ?? fact.value].filter(Boolean).join(" "),
      subject: fact.subject,
      predicate: fact.predicate,
      ...(fact.add === undefined ? (fact.value === undefined ? {} : { value: fact.value }) : { value: fact.add }),
      change: fact.add !== undefined,
    }),
  );
  const many = new Set(
    input.facts.filter((fact) => fact.multi === true).map((fact) => fact.subject + "\u0000" + fact.predicate),
  );
  const broken = breaksOf(new Lawbook(rows, claims, at, worlds.next(), many), laws).filter((found) =>
    found.because.some((cited) => cited.sentence !== null),
  );
  if (broken.length > 0) {
    throw new VerbRefusal(
      "the move breaks " +
        broken.length +
        " law(s) of " +
        world +
        " at " +
        at +
        ", so none of it lands:\n" +
        broken.map(breakLine).join("\n"),
    );
  }
}

/** A moment after one the world lacks, or after one it precedes, would apply nowhere or loop. */
export function refuseMomentLoop(rows: readonly ViewRow[], input: MomentInput): void {
  const timeline = new Timeline(rows);
  for (const before of [...(input.after ?? []), ...(input.within === undefined ? [] : [input.within])]) {
    if (!timeline.has(before)) {
      throw new VerbRefusal(before + " is no moment of world " + input.world + ": place it before naming it");
    }
    if (
      before === input.name ||
      (timeline.has(input.name) && timeline.atOrBefore(timeline.start(input.name), timeline.start(before)))
    ) {
      throw new VerbRefusal(input.name + " cannot come after " + before + ", which comes after it");
    }
  }
}

export function refuseRespelledPredicate(rows: readonly ViewRow[], input: PredicateInput, verb: string): void {
  const held = heldSpelling(
    input.name,
    vocabularyOf(rows).predicates.map((predicate) => predicate.name),
  );
  if (held !== undefined) {
    throw new VerbRefusal(respelt("predicate", input.name, held), [
      { operation: verb, input: { ...input, name: held } },
    ]);
  }
}

/** A cause or setup at a moment the world lacks applies nowhere; a respelled name is a second. */
export function refuseStrayCause(rows: readonly ViewRow[], input: CauseInput | SetupInput, verb: string): void {
  if (!new Timeline(rows).has(input.at)) {
    throw new VerbRefusal(input.at + " is no moment of world " + input.world + ": place it first with the moment verb");
  }
  const vocabulary = vocabularyOf(rows);
  const predicates = vocabulary.predicates.map((held) => held.name);
  const respelled: string[] = [];
  const subjectOf = (subject: string): string => {
    const held = heldSpelling(subject, vocabulary.subjects);
    respelled.push(...(held === undefined ? [] : [respelt("subject", subject, held)]));
    return held ?? subject;
  };
  const predicateOf = (predicate: string): string => {
    const held = heldSpelling(predicate, predicates);
    respelled.push(...(held === undefined ? [] : [respelt("predicate", predicate, held)]));
    return held ?? predicate;
  };
  const subject = subjectOf(input.subject);
  const predicate = predicateOf(input.predicate);
  const because =
    "because" in input && input.because !== undefined
      ? input.because.map((written) => {
          const entry = entryOf(written) as Entry;
          return (
            (entry.knower === null ? "" : entry.knower + ":") +
            subjectOf(entry.subject) +
            "/" +
            predicateOf(entry.predicate) +
            (entry.value === null ? "" : "=" + entry.value)
          );
        })
      : undefined;
  if (respelled.length > 0) {
    throw new VerbRefusal(respelled[0] as string, [
      { operation: verb, input: { ...input, subject, predicate, ...(because === undefined ? {} : { because }) } },
    ]);
  }
  const many = vocabulary.predicates.find((held) => held.name === predicate)?.kind === "many";
  if (input.retract === true && input.value === undefined && many) {
    // Declare reads a many-valued slot per value, so a whole-slot retraction would hide its lines.
    const kind = verb.endsWith("/cause") ? "cause" : "setup";
    const values = [
      ...new Set(
        rows
          .filter((r) => r.kind === kind && r.subject === subject && r.predicate === predicate && r.at === input.at)
          .flatMap((r) => (r.value === null ? [] : [r.value])),
      ),
    ].sort();
    throw new VerbRefusal(
      predicate +
        " holds many values: name the one to retract with --value" +
        (values.length === 0 ? "" : " (" + values.join(", ") + ")"),
      values.map((value) => ({ operation: verb, input: { ...input, value } })),
    );
  }
}

/** A law over a predicate spelled unlike the world's own would bind nothing. */
export function refuseRespelledLaw(rows: readonly ViewRow[], input: LawInput, verb: string): void {
  const used = vocabularyOf(rows).predicates.map((predicate) => predicate.name);
  const named: [keyof LawInput, string][] = [
    ["predicate", input.predicate],
    ...(input.since === undefined ? [] : [["since", input.since] as [keyof LawInput, string]]),
  ];
  for (const [field, predicate] of named) {
    const held = heldSpelling(predicate, used);
    if (held !== undefined) {
      throw new VerbRefusal(respelt("predicate", predicate, held), [
        { operation: verb, input: { ...input, [field]: held } },
      ]);
    }
  }
}
