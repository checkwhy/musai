import type {
  CauseInput,
  DropInput,
  FactInput,
  ForkInput,
  ImportInput,
  LearnInput,
  MergeInput,
  MomentInput,
  PlayInput,
  PredicateInput,
  ReserveInput,
  SameInput,
  SceneInput,
  SetupInput,
  Stated,
  StatedInput,
} from "./inputs.ts";
import {
  ATTESTED,
  byText,
  claimType,
  ids,
  operation,
  ROWS,
  reader,
  rowsStatement,
  STORED_ROW,
  TELL_MODES,
  TERM_NAMES,
  type Term,
  tableOf,
} from "./rows.ts";
import {
  ASK_INPUT,
  AT_INPUT,
  BRANCHES_INPUT,
  BRIEF_INPUT,
  BUILD_INPUT,
  CAUSE_INPUT,
  CHECK_INPUT,
  COMPARE_INPUT,
  CONTRACT_INPUT,
  CONTRADICTIONS_INPUT,
  CUT_INPUT,
  DECLARE_INPUT,
  DROP_INPUT,
  FACT_INPUT,
  FORK_INPUT,
  GAPS_INPUT,
  HOLES_INPUT,
  IMPORT_INPUT,
  KNOWS_INPUT,
  LAW_INPUT,
  LAWS_INPUT,
  LEARN_INPUT,
  LINT_INPUT,
  MERGE_INPUT,
  MIND_INPUT,
  MIND_READ_INPUT,
  MOMENT_INPUT,
  MOVE_INPUT,
  OVERVIEW_INPUT,
  PLAY_INPUT,
  PLOT_INPUT,
  PREDICATE_INPUT,
  PROBES_INPUT,
  READING_INPUT,
  RESERVE_INPUT,
  REVEALS_INPUT,
  REVIEW_INPUT,
  SAID_INPUT,
  SAME_INPUT,
  SCENE_INPUT,
  SCHEDULE_INPUT,
  SETUP_INPUT,
  SOLVE_INPUT,
  SOURCES_INPUT,
  STAGE_INPUT,
  STALE_INPUT,
  sourced,
  TIMELINE_INPUT,
  VIEWPOINT_INPUT,
  VOCABULARY_INPUT,
  WHY_INPUT,
} from "./schemas.ts";

/** A literal, since a pack is handed no kernel constant: it moves when the claim kind moves. */
const CLAIM_SCHEMA_VERSION = 4;

export function contributions(name: string): readonly unknown[] {
  const id = ids(name);
  const table = tableOf(id.fold);
  return [
    {
      kind: "point",
      id: id.vocabulary,
      version: "1",
      input: { input: VOCABULARY_INPUT, output: true, role: "data" },
      output: true,
      documentation:
        "a Stave vocabulary another module brings: build reads the world's files against it beside the world pack, listing each finding under its group and each view it names under its title",
    },
    claimType(id.moment, ["world", "name"], "a moment of a world's story time, after the moments it names"),
    claimType(
      id.single,
      ["world", "subject", "predicate", "at"],
      "a subject's one value of a predicate from a moment on, until a later moment states another",
    ),
    claimType(
      id.multi,
      ["world", "subject", "predicate", "at", "value"],
      "one of several values a subject holds for a predicate from a moment on",
    ),
    claimType(
      id.amount,
      ["world", "subject", "predicate", "at", "note"],
      "an exact amount added to a subject's running sum of a predicate at a moment",
    ),
    claimType(id.scene, ["world", "name"], "a scene told at a moment, and what it was written from"),
    claimType(id.predicate, ["world", "name"], "how a predicate of a world may move through story time"),
    claimType(
      id.law,
      ["world", "name"],
      "a law of a world that every subject's facts must keep, checked by computation",
    ),
    claimType(id.same, ["world", "name"], "two names for one subject or one predicate of a world"),
    claimType(id.reserve, ["world", "name"], "a slot of canon its keeper reserves: no proposal speaks there unallowed"),
    claimType(id.fork, ["world"], "a world that is a what-if of its bases, reading as they do until it says otherwise"),
    claimType(id.merge, ["world", "branch"], "a world adopting a what-if's own records as its own"),
    claimType(id.drop, ["world"], "a what-if abandoned, readable still"),
    claimType(
      id.learn,
      ["world", "knower", "subject", "predicate", "at", "value"],
      "a character coming to know or believe a subject's value of a predicate at a moment",
    ),
    claimType(
      id.cause,
      ["world", "subject", "predicate", "at"],
      "why a subject's value of a predicate comes to hold at a moment: what brings it about",
    ),
    claimType(
      id.setup,
      ["world", "subject", "predicate", "at"],
      "a fact the telling plants at a moment, owed a later cause or action that uses it",
    ),
    {
      kind: "fold",
      id: id.fold,
      version: "1",
      input: true,
      output: {
        type: "object",
        properties: { rows: { type: "array", items: STORED_ROW } },
        indexes: [["world", "kind"]],
      },
      documentation: "one row per world record, by the world a read finds it through",
    },
    {
      kind: "query",
      id: id.query,
      version: "1",
      input: {
        type: "object",
        additionalProperties: false,
        required: ["world"],
        properties: { world: { type: "string" } },
        statement: rowsStatement(table, "t.world = :world"),
        tables: [table, "records", "commits", "succession", "attestations"],
        attested: ATTESTED,
      },
      output: ROWS,
      documentation: "every record of one world, with where it stands in the store and when it was retired",
    },
    {
      kind: "query",
      id: id.forks,
      version: "1",
      input: {
        type: "object",
        additionalProperties: false,
        properties: {},
        statement: rowsStatement(table, "t.kind IN ('fork', 'merge', 'drop')"),
        tables: [table, "records", "commits", "succession", "attestations"],
        attested: ATTESTED,
      },
      output: ROWS,
      documentation: "every fork, merge and drop of every world, for the listing of what-ifs",
    },
    operation(id.momentVerb, MOMENT_INPUT, "places a moment in a world's story time, after the moments it names"),
    operation(
      id.factVerb,
      FACT_INPUT,
      "states a fact about a subject of a world from a moment on, refused where it contradicts what the world holds",
    ),
    operation(
      id.predicateVerb,
      PREDICATE_INPUT,
      "declares how a predicate may move: changes, moves, fixed for all time, once stated never reverting, many values at once, or an amount",
    ),
    operation(
      id.lawVerb,
      LAW_INPUT,
      "declares a law of the world, as travel times, an age kept by the calendar, a bound or a requirement",
    ),
    operation(
      id.sameVerb,
      SAME_INPUT,
      "files a subject or predicate under another name in every read, as a narrator is the character they name",
    ),
    operation(
      id.importVerb,
      IMPORT_INPUT,
      "lands a book's moments, facts, scenes and learnings in one world at once, each backed by the words it was read from",
    ),
    operation(
      id.declareVerb,
      DECLARE_INPUT,
      "lands what canon files declare, each record citing its line: a changed line replaces, a deleted line unsays",
    ),
    reader(
      id.build,
      BUILD_INPUT,
      "compiles canon files against the world without landing them: every unread line and every break, at its file:line. Run it after every edit to a canon file and fix each finding at its line before going on",
      "public",
    ),
    reader(
      id.ask,
      ASK_INPUT,
      "answers a question about a world exactly, written as a Stave expression you translate from the user's words: " +
        "`s.p = v` holds or fails; `s.p = ?x` lists every x; `at story-time: <moment>` (or `?m`) places it; `k believes s.p = v`, " +
        '`k knows s.p`, `a with b`; join with and, or, not, `some x: ...`; quote a name with spaces, `"the box".seal`. ' +
        "Each row comes with the canon lines it rests on, and holes and contested slots it read come back as unsettled. " +
        "The answer proves the question as written, not as meant: show the user the question with it",
      "public",
    ),
    reader(
      id.solve,
      SOLVE_INPUT,
      "asks the solver what reading the world alone cannot: whether some way to fill its holes leaves no error " +
        "(consistent), the value each hole the solver may fill must take, as the fill line to write (forced), which lines together make a finding hold (conflict), what each candidate of a hole would " +
        "add or clear (menu), when an expression could hold (when), and whether a character can come to know a " +
        "fact along the channels the world declares (can-learn); bounded by a budget of steps, open when it runs out",
      "public",
    ),
    reader(
      id.schedule,
      SCHEDULE_INPUT,
      "checks the calendar of canon files alone, no world needed, as `musai timeline` runs it: dated moments, gaps and travel times, each break of story time as a proof, every step at its file:line, or when each moment falls",
    ),
    operation(
      id.playVerb,
      PLAY_INPUT,
      "lands one move of play at a moment, all of it or none: refused where it would break a law of the world",
    ),
    operation(
      id.sceneVerb,
      SCENE_INPUT,
      "lands a scene at a moment, naming what it was written from, so a later change to those facts marks it stale",
    ),
    operation(
      id.learnVerb,
      LEARN_INPUT,
      "records a character learning a fact at a moment: by seeing what holds, from another character, or wrongly",
    ),
    operation(
      id.causeVerb,
      CAUSE_INPUT,
      "records why a fact comes to hold at a moment: the facts and the beliefs acted on that bring it about",
    ),
    operation(
      id.setupVerb,
      SETUP_INPUT,
      "records a fact the telling plants for later, so plot lists it until some cause or action uses it",
    ),
    operation(
      id.forkVerb,
      FORK_INPUT,
      "forks a what-if world from a base: change facts there, then compare, merge or drop it, the base untouched",
    ),
    operation(
      id.mergeVerb,
      MERGE_INPUT,
      "adopts a proposal into canon once review finds it clean, or with a side named per conflict; a keeper's act",
      "set-aside",
    ),
    operation(
      id.reserveVerb,
      RESERVE_INPUT,
      "reserves a slot of canon: a review names every proposal speaking there, and only the keeper allows one",
      "set-aside",
    ),
    operation(id.dropVerb, DROP_INPUT, "abandons a what-if world; it stays readable, and forking it again revives it"),
    reader(
      id.compare,
      COMPARE_INPUT,
      "a what-if against its base: its own changes, every scene that reads differently, and the facts that differ",
    ),
    reader(
      id.review,
      REVIEW_INPUT,
      "a proposal against the canon it would merge into: who wrote it, each change, conflicts, prose it would break",
    ),
    reader(
      id.branches,
      BRANCHES_INPUT,
      "every what-if world: its bases, its question, and whether it is open, merged or dropped",
    ),
    reader(
      id.at,
      sourced(AT_INPUT),
      "what holds in a world at a moment: each subject's value of each predicate there, and every contradiction",
    ),
    reader(
      id.brief,
      sourced(BRIEF_INPUT),
      "the facts a scene is written from: for a landed scene, what it read when it landed beside what holds now; " +
        "with --at, a scene not yet written. Write from this alone, with full so no value is cut",
      "public",
    ),
    reader(
      id.stale,
      STALE_INPUT,
      "every landed scene whose facts moved since it landed, with each fact as it was and as it is now",
    ),
    reader(
      id.check,
      CHECK_INPUT,
      "a lint over prose, to run beside a reread and not instead of one: each claim a scene's prose makes set " +
        "against canon at its moment, holds, contradicts or new, both sides quoted",
    ),
    reader(
      id.overview,
      sourced(OVERVIEW_INPUT),
      "a world at a glance: its moments in story order, its scenes in telling order, and what needs a look; the first call in a world folder",
      "public",
    ),
    reader(
      id.contradictions,
      sourced(CONTRADICTIONS_INPUT),
      "a lint: every slot the world states two ways at once, across all its stories, each statement with its " +
        "voice and source",
    ),
    reader(
      id.knows,
      sourced(KNOWS_INPUT),
      "what a character believes at a moment, each belief marked true, wrong or outdated; or what the reader was told",
    ),
    reader(
      id.gaps,
      sourced(GAPS_INPUT),
      "where the reader and the characters know differently at a scene: dramatic irony, mystery, shared misbelief",
    ),
    reader(
      id.reveals,
      sourced(REVEALS_INPUT),
      "for each piece of tracked knowledge, when each character learns it in story time and the reader in the telling",
    ),
    reader(
      id.reading,
      sourced(READING_INPUT),
      "the story as the reader reads it: what each scene tells, asks and hints, where the reader is ahead of or " +
        "behind the characters, and each reveal spoiled, unforeshadowed or never made, each question never answered",
    ),
    reader(
      id.timeline,
      sourced(TIMELINE_INPUT),
      "the world moment by moment in story order: each fact stated, each thing learned and from whom, each cause",
    ),
    reader(
      id.laws,
      sourced(LAWS_INPUT),
      "every break of the world's laws, found by arithmetic over story time and facts, each step of it quoted",
    ),
    reader(
      id.holes,
      sourced(HOLES_INPUT),
      "every character acting on what they cannot know yet, and every telling by someone who does not know it",
      "public",
    ),
    reader(
      id.why,
      sourced(WHY_INPUT),
      "why a fact holds: its recorded causes, theirs in turn back to what nothing explains, and what it leads to",
      "public",
    ),
    reader(
      id.plot,
      sourced(PLOT_INPUT),
      "plot holes through causes: changes nothing causes, causes that do not hold yet, acts on what the actor " +
        "cannot know, setups never paid off, coincidences, each with what it breaks",
    ),
    reader(
      id.probes,
      PROBES_INPUT,
      "a lint for imported text: one narrow question to the telling for each flag that may only mean nothing " +
        "was recorded, with the operation a verbatim quote answers it through; land none where the text is silent",
    ),
    reader(
      id.mind,
      sourced(MIND_READ_INPUT),
      "a character's mind at a moment, sealed: only what they believe there, as they believe it, to hand a model playing them",
    ),
    reader(
      id.stage,
      sourced(STAGE_INPUT),
      "everything a model playing a character needs at a moment: their own mind, what their place and the named " +
        "commons know, and who is there with them; nothing else of the world",
      "public",
    ),
    reader(
      id.wall,
      sourced(MIND_INPUT),
      "what is sealed from a character at a moment: what the world and other minds hold that they do not, to probe them with",
    ),
    reader(
      id.said,
      sourced(SAID_INPUT),
      "each claim a character's words make, against their own mind: believed, a lie, invented, or a leak of what they cannot know",
    ),
    reader(
      id.contract,
      CONTRACT_INPUT,
      "a planned scene's contract against canon before a word is written: each term met, open or broken, and " +
        "for the whole outline what only the sequence shows",
    ),
    reader(
      id.viewpoint,
      VIEWPOINT_INPUT,
      "the story as one character lives it: what they see and are told at each moment, what they get wrong, what they never learn",
    ),
    reader(
      id.cut,
      CUT_INPUT,
      "a lint run before an edit: what cutting a scene costs, what only it tells the reader, every later scene " +
        "leaning on that, and the holes left if its events go too",
    ),
    reader(
      id.move,
      MOVE_INPUT,
      "a lint run before an edit: what moving a scene in the telling does, each scene that comes to lean on what " +
        "the reader is not yet told, and each one it clears",
    ),
    reader(
      id.lint,
      LINT_INPUT,
      "a lint of countable faults in the telling, free and the same on every run, not a verdict on the book: " +
        "scenes leaning on what is not yet told, plants never fired or long idle, characters and threads gone " +
        "quiet or dropped, one point of view taking over, scenes telling nothing new",
    ),
  ];
}

export function claimPlan(
  type: string,
  conditions: Record<string, string>,
  canonical: unknown,
  rendering: string,
): unknown {
  return {
    put: [
      {
        kind: "claim",
        value: {
          kind: "claim",
          schemaVersion: CLAIM_SCHEMA_VERSION,
          type,
          about: [],
          conditions,
          canonical,
          rendering,
          evidence: [],
          exclusiveGroup: null,
          supersedes: [],
        },
      },
    ],
    attest: [{ subject: { put: 0 }, purpose: "asserted" }],
    needs: [],
  };
}

export function momentPlan(name: string, input: MomentInput): unknown {
  const after = [...new Set(input.after ?? [])].sort();
  const within = input.within ?? null;
  const telling = input.telling === true;
  const rendering =
    input.name +
    (after.length > 0 ? ", after " + after.join(", ") : "") +
    (within === null ? "" : ", within " + within) +
    (telling ? ", the narration told from it" : "") +
    (input.on === undefined ? "" : ", on " + input.on) +
    (input.gap === undefined ? "" : ", " + input.gap + " later") +
    Object.entries(input.gaps ?? {})
      .sort(([a], [b]) => byText(a, b))
      .map(([before, gap]) => ", " + gap + " after " + before)
      .join("") +
    (input.lasts === undefined ? "" : ", lasting " + input.lasts);
  const clock = Object.fromEntries(
    (["on", "gap", "gaps", "lasts"] as const).flatMap((key) => (input[key] === undefined ? [] : [[key, input[key]]])),
  );
  return claimPlan(
    ids(name).moment,
    { world: input.world, name: input.name },
    {
      world: input.world,
      name: input.name,
      after,
      within,
      ...(telling ? { telling } : {}),
      ...clock,
      ...(input.retract === true ? { retract: true } : {}),
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    input.retract === true ? "moment " + input.name + " unsaid" : rendering,
  );
}

export function factPlan(name: string, input: FactInput): unknown {
  const id = ids(name);
  const shared = {
    world: input.world,
    subject: input.subject,
    predicate: input.predicate,
    at: input.at,
    source: input.source ?? null,
    voice: input.voice ?? null,
    ...(input.cites === undefined ? {} : { cites: input.cites }),
    ...(input.declared === undefined ? {} : { declared: input.declared }),
  };
  const said = input.voice === undefined ? "" : " (" + input.voice + ")";
  if (input.add !== undefined) {
    const note = input.note ?? "";
    return claimPlan(
      id.amount,
      { world: input.world, subject: input.subject, predicate: input.predicate, at: input.at, note },
      {
        ...shared,
        add: input.add,
        note,
        ...(input.retract === true ? { retract: true } : {}),
      },
      input.subject +
        " " +
        input.predicate +
        " " +
        (input.retract === true ? "amount unsaid" : input.add) +
        (note === "" ? "" : " for " + note) +
        ", at " +
        input.at,
    );
  }
  const conditions: Record<string, string> = {
    world: input.world,
    subject: input.subject,
    predicate: input.predicate,
    at: input.at,
  };
  if (input.multi === true) {
    conditions["value"] = input.value ?? "";
  }
  const retract = input.retract === true;
  return claimPlan(
    input.multi === true ? id.multi : id.single,
    conditions,
    {
      ...shared,
      value: input.value ?? null,
      until: input.until ?? null,
      correct: input.correct === true,
      retract,
    },
    [input.subject, input.predicate, input.value].filter(Boolean).join(" ") +
      said +
      (retract ? ", unsaid from " : ", from ") +
      input.at +
      (input.until === undefined ? "" : " until " + input.until),
  );
}

/** One claim per value: brief and check join values with " | ", and a claim may copy them. */
export function statedEach(input: StatedInput): Stated[] {
  const stated = statedOf(input);
  const values = stated.value === null ? [] : stated.value.split(" | ").filter((value) => value.trim() !== "");
  return values.length > 1 ? values.map((value) => ({ ...stated, value: value.trim() })) : [stated];
}

export function statedOf(input: StatedInput): Stated {
  return {
    sentence: input.sentence,
    subject: input.subject,
    predicate: input.predicate,
    value: input.value ?? null,
    voice: input.voice ?? null,
    denies: input.denies === true,
    change: input.change === true,
    actor: input.actor ?? null,
    implied: input.implied === true,
    at: input.at ?? null,
  };
}

export function forkPlan(name: string, input: ForkInput): unknown {
  const bases = [...new Set(input.base)].sort();
  return claimPlan(
    ids(name).fork,
    { world: input.world },
    { world: input.world, bases, question: input.question ?? null },
    input.world + ", a what-if of " + bases.join(" and ") + (input.question === undefined ? "" : ": " + input.question),
  );
}

export function mergePlan(name: string, input: MergeInput): unknown {
  const only = [...new Set(input.only ?? [])].sort();
  const keep = [...new Set(input.keep ?? [])].sort();
  const yielded = [...new Set(input.yield ?? [])].sort();
  const allow = [...new Set(input.allow ?? [])].sort();
  const over = input.over ?? null;
  return claimPlan(
    ids(name).merge,
    { world: input.world, branch: input.branch },
    { world: input.world, branch: input.branch, only, keep, yield: yielded, allow, over },
    input.world +
      " adopts " +
      input.branch +
      (only.length > 0 ? ", only " + only.join(", ") : "") +
      (keep.length > 0 ? ", keeping its word on " + keep.join(", ") : "") +
      (yielded.length > 0 ? ", yielding " + yielded.join(", ") : "") +
      (allow.length > 0 ? ", allowing reserved " + allow.join(", ") : "") +
      (over === null ? "" : ", over: " + over),
  );
}

export function reservePlan(name: string, input: ReserveInput): unknown {
  const from = input.from ?? null;
  const note = input.note ?? null;
  const lift = input.lift === true;
  return claimPlan(
    ids(name).reserve,
    { world: input.world, name: input.slot },
    { world: input.world, name: input.slot, from, note, ...(lift ? { retract: true } : {}) },
    lift
      ? input.slot + " no longer reserved"
      : input.slot + " reserved" + (from === null ? "" : " from " + from) + (note === null ? "" : ": " + note),
  );
}

export function reserveRefusal(input: ReserveInput): string | null {
  const [subject, predicate, ...rest] = input.slot.split("/");
  return subject === "" || predicate === "" || rest.length > 0
    ? "--slot names a subject or subject/predicate, such as mara or mara/fate"
    : null;
}

export function dropPlan(name: string, input: DropInput): unknown {
  return claimPlan(ids(name).drop, { world: input.world }, { world: input.world }, input.world + " dropped");
}

export function predicatePlan(name: string, input: PredicateInput): unknown {
  const means = input.means ?? null;
  const retract = input.retract === true;
  return claimPlan(
    ids(name).predicate,
    { world: input.world, name: input.name },
    {
      world: input.world,
      name: input.name,
      kind: input.kind,
      means,
      ...(input.assume === undefined ? {} : { assume: input.assume }),
      ...(input.covered === undefined ? {} : { covered: input.covered }),
      ...(input.readings === undefined ? {} : { readings: input.readings }),
      ...(retract ? { retract } : {}),
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    retract
      ? "predicate " + input.name + " unsaid"
      : input.name + " " + input.kind + (means === null ? "" : ": " + means),
  );
}

/** The identity's own name: one per alias, so restating it rebinds the alias. */
function sameName(input: SameInput): string {
  return input.subject !== undefined ? "subject:" + input.subject : "predicate:" + input.predicate;
}

export function samePlan(name: string, input: SameInput): unknown {
  const note = input.note ?? null;
  const alias = input.subject ?? input.predicate;
  return claimPlan(
    ids(name).same,
    { world: input.world, name: sameName(input) },
    {
      world: input.world,
      name: sameName(input),
      ...(input.subject === undefined ? { predicate: input.predicate } : { subject: input.subject }),
      value: input.as,
      note,
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    (input.subject === undefined ? "predicate " : "") + alias + " is " + input.as + (note === null ? "" : ": " + note),
  );
}

export function scenePlan(name: string, input: SceneInput): unknown {
  const reads = [...new Set(input.reads ?? [])].sort();
  const states = (input.states ?? []).flatMap(statedEach);
  return claimPlan(
    ids(name).scene,
    { world: input.world, name: input.name },
    {
      world: input.world,
      name: input.name,
      at: input.at,
      order: input.order ?? null,
      reads,
      states,
      source: input.source ?? null,
      ...(input.declared === undefined ? {} : { declared: input.declared }),
      asOf: input.asOf ?? null,
      relies: [...new Set(input.relies ?? [])].sort(),
      ...tellsOf(input),
      ...termsOf(input),
      ...(input.pov === undefined ? {} : { pov: input.pov }),
      ...(input.retract === true ? { retract: true } : {}),
    },
    (input.retract === true ? "no scene " : "scene ") +
      input.name +
      " at " +
      input.at +
      (reads.length > 0 ? ", written from " + reads.join(", ") : "") +
      (states.length > 0 ? ", stating " + states.length + " claim(s)" : ""),
  );
}

/** The scene's asks, hints and reveals, each kept only where the scene names one. */
function tellsOf(input: SceneInput): Record<string, readonly string[]> {
  return Object.fromEntries(
    TELL_MODES.flatMap((mode) => {
      const entries = [...new Set(input[mode] ?? [])].sort();
      return entries.length > 0 ? [[mode, entries]] : [];
    }),
  );
}

/** A contract's terms as a scene's canonical form holds them: only those stated, deduplicated. */
function termsOf(input: SceneInput): Partial<Record<Term, string[]>> {
  return Object.fromEntries(
    TERM_NAMES.flatMap((term) => {
      const entries = [...new Set(input[term] ?? [])].sort();
      return entries.length > 0 ? [[term, entries]] : [];
    }),
  );
}

export function causePlan(name: string, input: CauseInput): unknown {
  const because = [...new Set(input.because ?? [])].sort();
  const chance = input.chance === true;
  const effect = [input.subject, input.predicate, input.value].filter(Boolean).join(" ");
  return claimPlan(
    ids(name).cause,
    { world: input.world, subject: input.subject, predicate: input.predicate, at: input.at },
    {
      world: input.world,
      subject: input.subject,
      predicate: input.predicate,
      at: input.at,
      value: input.value ?? null,
      because,
      chance,
      note: input.note ?? null,
      source: input.source ?? null,
      ...(input.retract === true ? { retract: true } : {}),
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    (input.retract === true ? "no cause of " : "") +
      effect +
      ", at " +
      input.at +
      (because.length > 0 ? ", because " + because.join(", ") : "") +
      (chance ? ", by chance" : ""),
  );
}

export function setupPlan(name: string, input: SetupInput): unknown {
  return claimPlan(
    ids(name).setup,
    { world: input.world, subject: input.subject, predicate: input.predicate, at: input.at },
    {
      world: input.world,
      subject: input.subject,
      predicate: input.predicate,
      at: input.at,
      value: input.value ?? null,
      note: input.note ?? null,
      source: input.source ?? null,
      ...(input.retract === true ? { retract: true } : {}),
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    [input.subject, input.predicate, input.value].filter(Boolean).join(" ") +
      (input.retract === true ? " no longer planted at " : " planted at ") +
      input.at +
      (input.note === undefined ? "" : ": " + input.note),
  );
}

export interface Planned {
  readonly put: readonly Record<string, unknown>[];
  readonly attest: readonly { readonly subject: { readonly put: number }; readonly purpose: string }[];
}

/** One plan of every item's own, each attestation pointing at its item's put. */
export function importPlan(name: string, input: ImportInput): unknown {
  const world = input.world;
  const planned: { readonly plan: Planned; readonly readFrom?: readonly string[] }[] = [
    ...(input.moments ?? []).map((moment) => ({ plan: momentPlan(name, { ...moment, world }) as Planned })),
    ...(input.facts ?? []).map(({ readFrom, ...fact }) => ({
      plan: factPlan(name, { ...fact, world }) as Planned,
      ...(readFrom === undefined ? {} : { readFrom }),
    })),
    ...(input.scenes ?? []).map((scene) => ({ plan: scenePlan(name, { ...scene, world }) as Planned })),
    ...(input.causes ?? []).map(({ readFrom, ...cause }) => ({
      plan: causePlan(name, { ...cause, world }) as Planned,
      ...(readFrom === undefined ? {} : { readFrom }),
    })),
    ...(input.setups ?? []).map(({ readFrom, ...setup }) => ({
      plan: setupPlan(name, { ...setup, world }) as Planned,
      ...(readFrom === undefined ? {} : { readFrom }),
    })),
    ...(input.learns ?? []).map(({ readFrom, ...learn }) => ({
      plan: learnPlan(name, { ...learn, world }) as Planned,
      ...(readFrom === undefined ? {} : { readFrom }),
    })),
    ...(input.same ?? []).map(({ readFrom, ...same }) => ({
      plan: samePlan(name, { ...same, world }) as Planned,
      ...(readFrom === undefined ? {} : { readFrom }),
    })),
  ];
  const put: Record<string, unknown>[] = [];
  const attest: Planned["attest"][number][] = [];
  for (const { plan, readFrom } of planned) {
    const offset = put.length;
    put.push(...plan.put.map((entry) => (readFrom === undefined ? entry : { ...entry, readFrom })));
    attest.push(...plan.attest.map((intent) => ({ ...intent, subject: { put: intent.subject.put + offset } })));
  }
  return { put, attest, needs: [] };
}

export function learnPlan(name: string, input: LearnInput): unknown {
  const retract = input.retract === true;
  return claimPlan(
    ids(name).learn,
    {
      world: input.world,
      knower: input.knower,
      subject: input.subject,
      predicate: input.predicate,
      at: input.at,
      value: input.value ?? "",
    },
    {
      world: input.world,
      knower: input.knower,
      subject: input.subject,
      predicate: input.predicate,
      at: input.at,
      value: input.value ?? null,
      from: input.from ?? null,
      source: input.source ?? null,
      ...(retract ? { retract } : {}),
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    input.knower +
      (retract ? " no longer learns " : " learns ") +
      input.subject +
      " " +
      input.predicate +
      (input.value === undefined ? "" : " is " + input.value) +
      (input.from === undefined ? "" : " from " + input.from) +
      ", at " +
      input.at,
  );
}

export function playedBatch(input: PlayInput): ImportInput {
  const { world, at } = input;
  return {
    world,
    facts: input.facts.map((fact) => ({ ...fact, at })),
    learns: (input.learns ?? []).map((learn) => ({ ...learn, at })),
  };
}

export function playPlan(name: string, input: PlayInput): unknown {
  return importPlan(name, playedBatch(input));
}
