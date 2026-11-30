const WORLD = { type: "string", description: "which world: one installed module holds any number of them" };

export const MOMENT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "name"],
  properties: {
    world: WORLD,
    name: { type: "string", description: "the moment's name, which facts and scenes place themselves at" },
    after: {
      type: "array",
      items: { type: "string" },
      description: "the moments this one comes after in story time; several where branches merge",
    },
    within: { type: "string", description: "a coarser moment this one is part of, as an hour is of its day" },
    telling: {
      type: "boolean",
      description:
        "the narration is told from this moment, so a narrator citing a fact canon places here is never early",
    },
    on: {
      type: "string",
      description:
        "the calendar date it falls within: 1872-10-02, 1872-10, 1872-10-02T20:45, --07-07 where the text states no year (one unknown year per line of story time), or a range a..b",
    },
    gap: {
      type: "string",
      description: "story time from the end of each moment it comes after to its start: 3d, 2h, 1d..3d, ..12h",
    },
    gaps: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "a gap of its own after some of the moments it comes after, by name, over --gap for those",
    },
    lasts: { type: "string", description: "how long the moment itself lasts: 1d for a day, 0 for an instant" },
    retract: { type: "boolean", description: "unsays the moment, refused while a statement is placed at it" },
  },
};

export const FACT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "subject", "predicate", "at"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "who or what the fact is about" },
    predicate: { type: "string", description: "which property of the subject it states" },
    at: { type: "string", description: "the moment in story time it is true from" },
    value: { type: "string", description: "the value, a number as its exact digits; absent, the fact is a flag" },
    multi: { type: "boolean", description: "the predicate holds several values at once, each its own slot" },
    add: {
      type: "string",
      description: "an exact decimal added to the predicate's running sum, as money is, instead of a value",
    },
    note: { type: "string", description: "what an amount is for, telling two amounts at one moment apart" },
    until: { type: "string", description: "the moment from which the fact no longer holds" },
    correct: {
      type: "boolean",
      description: "replaces whatever the slot held before, rather than standing beside it as a contradiction",
    },
    retract: {
      type: "boolean",
      description:
        "unsays the slot from here on: it holds nothing, in this world and every world forked from it; with --multi, only --value; with --add, the amount of its --note; with --voice, only what that voice said",
    },
    source: {
      type: "string",
      description: "where the telling states it, as a position such as work/chapter/paragraph or scene:<name>",
    },
    voice: { type: "string", description: "who in the world states it: narrator, a character, a document" },
    cites: {
      type: "string",
      description:
        "where the author's material says it, outside the world: the author's word, a picture, a turn of a draft",
    },
  },
};

const STATED = {
  type: "object",
  additionalProperties: false,
  required: ["sentence", "subject", "predicate"],
  properties: {
    sentence: { type: "string", minLength: 1, description: "the sentence of the prose, exactly as written there" },
    subject: { type: "string", minLength: 1, description: "who or what it is about, by the world's own subject name" },
    predicate: { type: "string", minLength: 1, description: "which property it states, by the world's own predicate" },
    value: {
      type: "string",
      description: "the value it states, in the world's own words for it; absent, it states only that the fact holds",
    },
    voice: {
      type: "string",
      description: "who says it, where a character or a document does; absent, the narration states it",
    },
    denies: { type: "boolean", description: "the sentence says the value does not hold" },
    change: {
      type: "boolean",
      description:
        "the value is an amount the sentence adds to a running sum at this moment, as a payment is, not the sum itself",
    },
    actor: {
      type: "string",
      description:
        "a character whose action in the sentence rests on this fact, so landing the scene records that they act on it",
    },
    implied: {
      type: "boolean",
      description:
        "the sentence never states the fact but entails it, as someone present entails that they live; name it by canon's slot and value",
    },
    at: {
      type: "string",
      description: "the moment this sentence happens at, where the scene spans several; absent, the scene's",
    },
  },
};

const STATES = {
  type: "array",
  items: STATED,
  description:
    "each claim a sentence of the prose makes or entails about the world, one JSON object per claim: musai places the sentence and compares the claim with canon, never judging the extraction",
};

export const PREDICATE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "name", "kind"],
  properties: {
    world: WORLD,
    name: { type: "string", description: "the predicate as facts spell it" },
    kind: {
      enum: ["changes", "moves", "fixed", "once", "many", "amount"],
      description:
        "changes: may take a new value at any later moment, and plot asks what causes each change; moves: changes as freely, needing no cause, as where someone is or the weather; fixed: one value for all time, as a birthplace; once: no later moment states another value, as death or blindness; many: holds every value stated at once, as friends, habits or the events of a life; amount: a running sum of what each fact adds or takes away, as money or a cost",
    },
    means: { type: "string", description: "what the predicate says, in a sentence" },
    assume: {
      enum: ["open"],
      description:
        "open: the record of it is not whole yet, as a text not every passage of which was read for it, so what no statement says is open rather than false",
    },
    covered: {
      type: "string",
      description:
        "with assume open, the spans of story time the text was read through for it, as s0..s40, s90: there what no statement says is false, not open",
    },
    readings: {
      enum: ["any", "majority", "all"],
      description:
        "how many readings of a passage must write a statement of it for the statement to count: any (one suffices, the default), majority (more readers wrote it than read the passage for it and did not), all (no reader that read for it left it out); a person's acceptance always counts",
    },
    retract: { type: "boolean", description: "unsays the predicate, refused while a statement still uses it" },
  },
};

const HOLDING_TEST = {
  type: "array",
  items: { type: "string" },
};

export const LAW_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "name", "form", "predicate"],
  properties: {
    world: WORLD,
    name: { type: "string", description: "the law's name, which every break of it cites" },
    form: {
      enum: ["travel", "elapsed", "bound", "requires"],
      description:
        "travel: the predicate is a place, and moving between two takes at least a route's time; elapsed: the predicate is a count of time since --since, as an age; bound: the predicate's number stays within --least and --most; requires: holding the predicate (or --value of it) needs every --needs and none of --excludes at that moment",
    },
    predicate: { type: "string", description: "the predicate the law binds, as facts spell it" },
    routes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "takes"],
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          takes: { type: "string", description: "the least time the journey takes, such as 3d or 7h30min" },
          oneway: { type: "boolean", description: "the route runs from --from to --to alone" },
        },
      },
      description: "travel: each route between two places and the least time it takes; routes chain",
    },
    apart: {
      type: "string",
      description: "travel: the least time between two places no route joins; one minute where unsaid",
    },
    since: {
      type: "string",
      description:
        "elapsed: the predicate whose fact starts the count, as born; its value may be a date or a moment's name",
    },
    unit: { type: "string", description: "elapsed: what the count counts, y where unsaid: y, mo, w, d, h" },
    least: { type: "string", description: "bound: the least the number may be, an exact decimal" },
    most: { type: "string", description: "bound: the most the number may be, an exact decimal" },
    value: { type: "string", description: "requires: the value of the predicate that needs the rest" },
    needs: {
      ...HOLDING_TEST,
      description:
        "requires: what must hold for the subject there, each predicate=value or a predicate alone, or a payment made at that very moment, as purse -2",
    },
    excludes: {
      ...HOLDING_TEST,
      description: "requires: what must not hold for the subject there, each predicate=value or a predicate alone",
    },
    where: {
      ...HOLDING_TEST,
      description: "the subjects the law binds: those holding each predicate=value there; every subject where unsaid",
    },
    means: { type: "string", description: "what the law says, in a sentence" },
    retract: { type: "boolean", description: "withdraws the law of this name" },
  },
};

export const LAWS_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    law: { type: "string", description: "one law alone, by name" },
    scene: {
      type: "string",
      description: "a landed scene: its prose's claims join canon, and only the breaks they take part in are listed",
    },
    at: { type: "string", description: "the moment prose not yet landed is told at, with its claims as --states" },
    states: {
      type: "array",
      items: STATED,
      description: "the claims of prose not yet landed, each JSON object as check takes it",
    },
  },
};

export const SAME_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "as"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "a subject's other name, as some facts spell it" },
    predicate: { type: "string", description: "a predicate's other name, as some facts spell it" },
    as: {
      type: "string",
      description: "the name every read files it under; naming the alias itself unsays the identity",
    },
    note: { type: "string", description: "why the two are one, in a sentence" },
  },
};

const TERMS = { type: "array", items: { type: "string", minLength: 1 } };

export const SCENE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "name", "at"],
  properties: {
    world: WORLD,
    name: { type: "string", description: "the scene's name; restating it relands the scene" },
    at: { type: "string", description: "the moment in story time the scene happens at" },
    order: { type: "string", description: "where the telling puts it, as a position such as 2/14" },
    reads: {
      type: "array",
      items: { type: "string" },
      description: "what the scene was written from: a subject, or subject/predicate; none, everything at its moment",
    },
    states: {
      ...STATES,
      description:
        "the claims its prose makes, as check placed them, so a later change to canon names each sentence it contradicts",
    },
    source: { type: "string", description: "where the scene's text lives, such as a manuscript path" },
    asOf: {
      type: "integer",
      minimum: 0,
      description: "the as-of of the brief the scene was written from; absent, the scene's own landing",
    },
    relies: {
      type: "array",
      items: { type: "string" },
      description:
        "what a character acts on in the scene, as knower:subject/predicate, or knower:subject/predicate=value " +
        "for the value they act on; holes lists each one they cannot know there",
    },
    asks: {
      type: "array",
      items: { type: "string" },
      description:
        "a question the scene opens for the reader, as subject/predicate: what they now want to know and are not told",
    },
    hints: {
      type: "array",
      items: { type: "string" },
      description:
        "what the scene points the reader at without telling it, as subject/predicate or subject/predicate=value",
    },
    reveals: {
      type: "array",
      items: { type: "string" },
      description:
        "what the scene means to surprise the reader with, as subject/predicate=value, which it tells; " +
        "subject/predicate alone reveals what holds there",
    },
    before: {
      ...TERMS,
      description:
        "the contract: what must hold as the scene opens, as subject/predicate[=value], or knower:subject/" +
        "predicate[=value] for what a character must believe then",
    },
    after: {
      ...TERMS,
      description:
        "the contract: what must hold when the scene ends, as subject/predicate[=value], or knower:subject/" +
        "predicate[=value] for what a character must believe by then",
    },
    keeps: {
      ...TERMS,
      description:
        "the contract: what the scene must not reveal, as subject/predicate[=value] kept from the reader, or " +
        "knower:subject/predicate[=value] kept from that character",
    },
    pov: { type: "string", description: "the character the scene is told through, for lint to count" },
    retract: { type: "boolean", description: "unsays the scene of this name" },
  },
};

const BECAUSE = {
  type: "array",
  items: { type: "string", minLength: 1 },
  description:
    "what brings it about, each as subject/predicate or subject/predicate=value for a fact that holds by then, " +
    "or knower:subject/predicate=value for a character acting on what they believe there",
};

export const CAUSE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "subject", "predicate", "at"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "the subject of the fact it explains" },
    predicate: { type: "string", description: "the predicate of the fact it explains" },
    at: { type: "string", description: "the moment the fact comes to hold, which is when its causes must stand" },
    value: { type: "string", description: "the value the fact takes there, where the slot holds several" },
    because: BECAUSE,
    chance: {
      type: "boolean",
      description: "nothing in the world brings it about: a coincidence, which plot lists with all it leads to",
    },
    note: { type: "string", description: "the cause in a sentence, as the telling gives it" },
    source: { type: "string", description: "where the telling gives the cause, as a position such as 2/14" },
    retract: { type: "boolean", description: "unsays the cause of this fact at this moment" },
  },
};

export const SETUP_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "subject", "predicate", "at"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "who or what the planted fact is about" },
    predicate: { type: "string", description: "which property of it the telling plants" },
    at: { type: "string", description: "the moment it is planted at; a payoff comes at or after it" },
    value: { type: "string", description: "the value planted, where only that value pays it off" },
    note: { type: "string", description: "what the telling promises with it, such as: the gun on the wall" },
    source: { type: "string", description: "where the telling plants it, as a position such as 1/3" },
    retract: { type: "boolean", description: "unsays what is planted for this fact at this moment" },
  },
};

/** An item of a batch: the single verb's input, its world named once by the batch. */
function itemOf(input: { readonly required: readonly string[]; readonly properties: object }, extra: object): object {
  const { world: _world, ...properties } = input.properties as Record<string, unknown>;
  return {
    type: "object",
    additionalProperties: false,
    required: input.required.filter((field) => field !== "world"),
    properties: { ...properties, ...extra },
  };
}

const READ_FROM = {
  type: "array",
  items: { type: "string", minLength: 1 },
  description:
    'what this item was read from, as a text fragment such as "book.txt#:~:text=Briony%20Lodge", kept as its evidence; a misquote refuses the batch',
};

export const LEARN_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "knower", "subject", "predicate", "at"],
  properties: {
    world: WORLD,
    knower: { type: "string", description: "the character who comes to know or believe it" },
    subject: { type: "string", description: "who or what the knowledge is about" },
    predicate: { type: "string", description: "which property of the subject they learn" },
    at: { type: "string", description: "the moment in story time they learn it, and hold it from" },
    value: {
      type: "string",
      description: "what they come to believe, true or not; absent, what holds there, or what --from believes",
    },
    from: { type: "string", description: "the character who tells them, whose belief they take on" },
    source: { type: "string", description: "where the telling shows them learning it, as a position such as 2/14" },
    retract: { type: "boolean", description: "unsays this learning, as if it was never stated" },
  },
};

export const IMPORT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    moments: {
      type: "array",
      items: itemOf(MOMENT_INPUT, {}),
      description: "moments to place, in order: a later one may come after an earlier one of the same batch",
    },
    facts: {
      type: "array",
      items: itemOf(FACT_INPUT, { readFrom: READ_FROM }),
      description: "facts to state, each as the fact verb takes it, with the words it was read from",
    },
    scenes: {
      type: "array",
      items: itemOf(SCENE_INPUT, {}),
      description: "scenes to land, such as a chapter each, naming what they were written from",
    },
    causes: {
      type: "array",
      items: itemOf(CAUSE_INPUT, { readFrom: READ_FROM }),
      description: "why facts come to hold, each as the cause verb takes it, with the words it was read from",
    },
    setups: {
      type: "array",
      items: itemOf(SETUP_INPUT, { readFrom: READ_FROM }),
      description: "facts the telling plants for later, each as the setup verb takes it",
    },
    learns: {
      type: "array",
      items: itemOf(LEARN_INPUT, {
        readFrom: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "the words showing the character learn it, as a text fragment kept as its evidence",
        },
      }),
      description: "what characters learn, each as the learn verb takes it, with the words that show it",
    },
    same: {
      type: "array",
      items: itemOf(SAME_INPUT, { readFrom: READ_FROM }),
      description: "identities to state, each as the same verb takes it, such as a narrator the text names elsewhere",
    },
  },
};

/** An item of a move of play: the single verb's input, its world and moment named by the move. */
function playedOf(input: { readonly required: readonly string[]; readonly properties: object }): object {
  const item = itemOf(input, {}) as { required: string[]; properties: Record<string, unknown> };
  const { at: _at, ...properties } = item.properties;
  return { ...item, required: item.required.filter((field) => field !== "at"), properties };
}

export const PLAY_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "at", "facts"],
  properties: {
    world: WORLD,
    at: {
      type: "string",
      description: "the moment the move takes, placed first with the moment verb; its --gap is the time the move takes",
    },
    facts: {
      type: "array",
      items: playedOf(FACT_INPUT),
      description:
        "everything the move makes hold, each as the fact verb takes it: a place reached, an amount spent, a thing carried",
    },
    learns: {
      type: "array",
      items: playedOf(LEARN_INPUT),
      description: "what characters learn in the move, each as the learn verb takes it",
    },
  },
};

const FULL = {
  type: "boolean",
  description:
    "print every value whole, one per line where a slot holds several, for a writer to read; " +
    "by default a value is cut to keep each fact on one line",
};

const KNOWER = {
  type: "string",
  description: "a character, or reader for what the telling has stated by --told",
};

const TOLD = {
  type: "string",
  description: "for the reader, the book position read through, such as 2/14",
};

export const KNOWS_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "knower"],
  properties: {
    world: WORLD,
    knower: KNOWER,
    at: { type: "string", description: "the moment in story time asked about" },
    told: TOLD,
    scene: {
      type: "string",
      description: "a landed scene: its moment, and for the reader everything told before it",
    },
    full: FULL,
  },
};

const CHARACTER = { type: "string", description: "the character asked: one who learns something in the world" };

export const MIND_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "knower"],
  properties: {
    world: WORLD,
    knower: CHARACTER,
    at: { type: "string", description: "the moment in story time the character is asked at" },
    scene: { type: "string", description: "a landed scene, to ask the character at its moment" },
  },
};

/** A mind read for a model to play the character from, which may print its values whole. */
export const MIND_READ_INPUT = {
  ...MIND_INPUT,
  properties: { ...MIND_INPUT.properties, full: FULL },
};

export const STAGE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "knower"],
  properties: {
    ...MIND_INPUT.properties,
    commons: {
      type: "array",
      items: { type: "string" },
      description:
        "knowers whose learnings everyone in the scene shares, such as a town: what all of them know, the character knows",
    },
    full: FULL,
  },
};

export const SAID_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "knower"],
  properties: {
    ...MIND_INPUT.properties,
    text: {
      type: "string",
      description: "what the character said, so each claim's sentence is placed in it",
    },
    states: {
      ...STATES,
      description:
        "each claim the character's words make about the world, one JSON object per claim, by the world's own subject and predicate names",
    },
  },
};

export const GAPS_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    scene: {
      type: "string",
      description: "a landed scene: its moment, and what the reader was told before it",
    },
    at: { type: "string", description: "without --scene, the moment in story time" },
    told: { type: "string", description: "without --scene, the book position the reader has read through" },
    knower: { type: "array", items: { type: "string" }, description: "only these characters; none, every one" },
  },
};

export const REVEALS_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "only knowledge about this subject" },
    predicate: { type: "string", description: "only knowledge of this predicate" },
  },
};

export const READING_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    knower: {
      type: "array",
      items: { type: "string" },
      description: "only irony with these characters; none, every one",
    },
  },
};

export const TIMELINE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "only what is stated, learned or caused about this subject" },
    knower: { type: "string", description: "only what this character learns, and the facts about them" },
    at: { type: "string", description: "only this moment: what happens there" },
    full: FULL,
  },
};

export const HOLES_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    knower: { type: "string", description: "only holes in this character's knowledge" },
  },
};

export const WHY_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "subject", "predicate"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "the subject of the fact to explain" },
    predicate: { type: "string", description: "the predicate of the fact to explain" },
    at: { type: "string", description: "the moment asked about; absent, the latest moment a cause explains it" },
  },
};

export const PLOT_KINDS = [
  "uncaused",
  "unstated",
  "unfounded",
  "backwards",
  "unknown",
  "otherwise",
  "unpaid",
  "chance",
];

export const PLOT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    kind: {
      type: "array",
      items: { enum: PLOT_KINDS },
      description: "only plot holes of these kinds; none, every kind",
    },
  },
};

const PROBE_SOURCES = ["plot", "holes"];

export const PROBES_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    from: {
      type: "array",
      items: { enum: PROBE_SOURCES },
      description: "only probes for the flags of these readers; none, every one",
    },
  },
};

export const VIEWPOINT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "knower"],
  properties: {
    world: WORLD,
    knower: { type: "string", description: "the character whose eyes the story is retold through" },
  },
};

export const LINT_KINDS = ["unprepared", "unfired", "idle", "quiet", "dropped", "pov", "empty"];

const GAP = {
  type: "integer",
  minimum: 1,
  description: "how many scenes count as long: absent, a fifth of the placed scenes, at least 3",
};

export const CUT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "scene"],
  properties: {
    world: WORLD,
    scene: {
      type: "array",
      items: { type: "string" },
      description: "the scene to cut, by name; several, to cut them together",
    },
    gap: GAP,
  },
};

export const MOVE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "scene", "to"],
  properties: {
    world: WORLD,
    scene: { type: "string", description: "the scene to move, by name" },
    to: { type: "string", description: "the position in the telling it moves to, such as 2/14 or 2/3.5" },
    gap: GAP,
  },
};

export const LINT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    kind: { type: "array", items: { enum: LINT_KINDS }, description: "only findings of these kinds; none, every kind" },
    gap: GAP,
  },
};

export const FORK_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "base"],
  properties: {
    world: {
      type: "string",
      description: "the new world, a what-if: it reads as its bases do until it says otherwise",
    },
    base: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      description:
        "the world it forks from; several combine their what-ifs, and a slot they disagree on reads CONTESTED",
    },
    question: { type: "string", description: "the what-if in words, such as: what if the storm came a day early" },
  },
};

export const MERGE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "branch"],
  properties: {
    world: { type: "string", description: "the world taking the branch in, usually the one it forked from" },
    branch: { type: "string", description: "the what-if world whose own records this world adopts" },
    only: {
      type: "array",
      items: { type: "string" },
      description: "adopt only these facts, as subject or subject/predicate, and no moment or scene; none, everything",
    },
    keep: {
      type: "array",
      items: { type: "string" },
      description: "conflicting slots where the branch's word wins over what canon said since, as review names them",
    },
    yield: {
      type: "array",
      items: { type: "string" },
      description: "conflicting slots where canon's later word stands and the branch's is not adopted",
    },
    allow: {
      type: "array",
      items: { type: "string" },
      description: "reserved slots, as review names them, the canon's keeper lets this proposal speak in",
    },
    over: {
      type: "string",
      description: "why the merge goes ahead over prose canon would contradict, contested slots or knowledge holes",
    },
  },
};

export const REVIEW_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: { type: "string", description: "the proposal: a what-if world proposed for merging into canon" },
    into: { type: "string", description: "the world it would merge into; absent, the one base it forks from" },
    only: MERGE_INPUT.properties.only,
    keep: MERGE_INPUT.properties.keep,
    yield: MERGE_INPUT.properties.yield,
    allow: MERGE_INPUT.properties.allow,
    plans: {
      type: "string",
      description:
        "a world of the keeper's unpublished plans, kept where it is never pushed: the review adds what the " +
        "proposal would break there, for the keeper alone",
    },
    report: {
      type: "boolean",
      description: "answer as a plain-language approval report, one both the writer and the keeper can read",
    },
  },
};

export const RESERVE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "slot"],
  properties: {
    world: { type: "string", description: "the canon world whose keeper reserves the slot" },
    slot: {
      type: "string",
      description: "what no proposal may speak about unless the keeper allows it: a subject, or subject/predicate",
    },
    from: { type: "string", description: "reserved only from this moment on; absent, at every moment" },
    note: {
      type: "string",
      description: "what a writer is told about the reservation; the reason itself can stay in the plans",
    },
    lift: { type: "boolean", description: "lift a reservation the slot holds" },
  },
};

export const DROP_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: {
      type: "string",
      description: "the what-if to abandon; it stays readable, and forking it again revives it",
    },
  },
};

export const COMPARE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: { type: "string", description: "the what-if world" },
    against: { type: "string", description: "the world to compare with; absent, the one base it forks from" },
    at: { type: "string", description: "compare the facts at this moment, rather than at each end of the story" },
  },
};

export const BRANCHES_INPUT = { type: "object", additionalProperties: false, properties: {} };

export const AT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "at"],
  properties: {
    world: WORLD,
    at: { type: "string", description: "the moment, or a coarse moment, read as at its end" },
    subject: { type: "string", description: "only this subject's facts" },
    full: FULL,
  },
};

export const BRIEF_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    scene: {
      type: "string",
      description: "a landed scene: its reads as they stood when it landed, beside what holds now",
    },
    at: { type: "string", description: "the moment a scene not yet written happens at" },
    reads: {
      type: "array",
      items: { type: "string" },
      description: "with --at, what to brief: a subject, or subject/predicate; none, everything",
    },
    full: FULL,
  },
};

export const CONTRACT_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    scene: {
      type: "string",
      description: "one planned scene, its terms set against canon; none, the whole outline in telling order",
    },
  },
};

export const STALE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    subject: { type: "string", description: "only scenes whose reads of this subject moved" },
    predicate: { type: "string", description: "only scenes whose reads of this predicate moved" },
    contradicted: {
      type: "boolean",
      description: "only scenes with a recorded sentence that canon contradicts now and did not when it landed",
    },
  },
};

export const CHECK_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: {
    world: WORLD,
    scene: {
      type: "string",
      description:
        "the scene the prose is: a landed one is checked at its moment, against its recorded claims by default",
    },
    at: { type: "string", description: "the moment the prose happens at, for a scene not yet landed" },
    from: {
      type: "string",
      description:
        "where the prose spans story time, the moment it starts at: a claim conflicts only if it does all through the span",
    },
    text: {
      type: "string",
      description:
        "the prose itself, so each claim's sentence is placed in it and every sentence no claim covers is listed",
    },
    states: STATES,
    knower: {
      type: "string",
      description:
        "the character the prose is told through: its narration may state only what they believe, of what anyone learns",
    },
    hindsight: {
      type: "string",
      description:
        "with --knower, the moment they tell it from, so what they know by then reads as hindsight, not a leak",
    },
    strict: {
      type: "boolean",
      description:
        "with --knower, every fact canon states is theirs only if they learn it, not just what anyone learns",
    },
  },
};

export const SOURCES_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "sources"],
  properties: {
    world: WORLD,
    sources: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "canon files or folders, from where the call stands: a folder gives every .canon file under it and the canon-fenced blocks of every .md note",
    },
  },
};

export const DECLARE_INPUT = {
  ...SOURCES_INPUT,
  properties: {
    ...SOURCES_INPUT.properties,
    restate: {
      type: "boolean",
      description:
        "a further reader's partial reading, its testimony: a line it leaves out is not unsaid, a statement it alone writes lands as its own, each line held alike it asserts and each held fact it states otherwise or leaves out it disputes, correcting nothing; the predicate's ; readings decides which statements count",
    },
    over: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "with restate, the predicates the reading covers, so a held fact on one it leaves out is disputed too; absent, the predicates it states",
    },
    of: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "with restate, the files of the other readings of the same passage: a line written alike there is asserted, a fact there the reading leaves out or states otherwise is disputed, and the reading's own lines land in its own file",
    },
    at: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "with restate, the moments the reading read, where it read only some of the passage: it disputes only what the other readings state at them",
    },
    testifies: {
      enum: ["both", "disputes"],
      description:
        "with restate, what the reading testifies: both (the default) what it holds alike and what it reads otherwise; disputes, for a reader answering a later reading of its passage, its own lines asserted when they landed",
    },
  },
};

/** The build's input: the files, and the finding groups it checks, all where none is named. */
export const BUILD_INPUT = {
  ...DECLARE_INPUT,
  properties: {
    ...DECLARE_INPUT.properties,
    checks: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "only the finding groups named, as story-order, so a long world's build skips the checks a caller reads later; unread alone only reads the lines; absent or empty, every check",
    },
  },
};

/** A reader's input that may also name canon files, so it answers over the world as they would
 * land it, without landing them. */
export function sourced(input: { readonly properties: Readonly<Record<string, unknown>> }): unknown {
  return {
    ...input,
    properties: {
      ...input.properties,
      sources: {
        ...SOURCES_INPUT.properties.sources,
        description:
          "canon files or folders to read as if declared, so the answer covers canon and a proposal before either lands",
      },
    },
  };
}

export const SCHEDULE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["sources"],
  properties: {
    sources: SOURCES_INPUT.properties.sources,
  },
};

export const OVERVIEW_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: { world: WORLD },
};

export const CONTRADICTIONS_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world"],
  properties: { world: WORLD, subject: { type: "string", description: "only this subject's contradictions" } },
};

/** A Stave vocabulary a module brings to a world's build, and the views build lists from it. */
export const VOCABULARY_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["file", "text", "views"],
  properties: {
    file: { type: "string", minLength: 1 },
    text: { type: "string", minLength: 1 },
    views: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["view", "title"],
        properties: { view: { type: "string", minLength: 1 }, title: { type: "string", minLength: 1 } },
      },
    },
  },
};

export const ASK_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "question"],
  properties: {
    world: WORLD,
    question: {
      type: "string",
      minLength: 1,
      description:
        'a Stave expression, as `"the box".seal = ?v at story-time: night` or `felix believes mara.in = Docks at story-time: storm`; each ?x is a column of the answer',
    },
    sources: {
      ...SOURCES_INPUT.properties.sources,
      description:
        "canon files or folders to ask instead of the declared world: a proposal before it lands, or the holes only files declare",
    },
    limit: { type: "integer", minimum: 1, description: "the most rows to list, 20 if absent; the rest are counted" },
    reads: {
      type: "boolean",
      description:
        "true answers only which stated predicates the question reads, which are not yet whole and which it asks who knows, evaluating nothing",
    },
  },
};

export const SOLVE_INPUT = {
  type: "object",
  additionalProperties: false,
  required: ["world", "question"],
  properties: {
    world: WORLD,
    question: {
      type: "string",
      minLength: 1,
      description:
        "a solver question: `consistent`, `forced` (the fill each hole the solver may fill must take), `conflict for <finding>`, `menu <hole>`, `when <expr> in story-time` or `can-learn <knower> ref(<subject>, <predicate>)`, with `budget <steps>` to bound it (1000 if absent)",
    },
    sources: {
      ...SOURCES_INPUT.properties.sources,
      description: "canon files or folders to ask instead of the declared world; holes are declared only in files",
    },
  },
};
