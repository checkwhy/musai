import { entryString } from "./causes.ts";
import { refusal } from "./errors.ts";
import type { ContractInput, PredicateKind, Stated } from "./inputs.ts";
import { breakLine, breaksOf, type Cited, type Law, Lawbook, type Listed, lawsOf, namesText } from "./laws.ts";
import { beliefText, cueIn, cueWhere, Manuscript, stagedName } from "./lint.ts";
import { holdsAny, Minds } from "./minds.ts";
import {
  byText,
  COLUMNS,
  type Holding,
  isFact,
  latestByName,
  type ReaderCall,
  type Row,
  TERM_NAMES,
  type Term,
  type Verdict,
  type ViewRow,
} from "./rows.ts";
import { holdingsOf } from "./stave.ts";
import { contractTerms, type Entry, entryOf, hasContract, kindsOf, slotKey } from "./vocabulary.ts";
import { canonText, clipped, holdsValue, matches, valuesText } from "./words.ts";
import { comparePosition, knownMoment, landedScene, Timeline, type Worlds } from "./worlds.ts";

/** How an obligation stands before a word is written: canon has it, leaves it open, or bars it. */
type Bound = "met" | "open" | "broken";

interface Obligation {
  readonly term: Term | "relies";
  readonly entry: string;
  readonly bound: Bound;
  readonly reason: string;
  readonly because: readonly Cited[];
}

interface Contract {
  readonly scene: string;
  readonly at: string;
  readonly order: string | null;
  readonly obligations: readonly Obligation[];
  readonly breaks: readonly Listed[];
}

/** A finding about the outline as a whole: what no single scene's contract shows. */
interface Sequenced {
  readonly kind: "unprepared" | "unordered" | "joint";
  readonly scene: string | null;
  readonly reason: string;
  readonly because: readonly Cited[];
}

/** How prose keeps a world term: shows it, leaves it unshown, gainsays it, or spills it. */
type Kept = "shown" | "unshown" | "contradicted" | "spilled" | "kept";

interface KeptTerm {
  readonly term: Term;
  readonly entry: string;
  readonly prose: Kept;
  readonly sentence: string | null;
}

/** A contract's world and reader terms against prose; a mind's terms need its learnings. */
export function keptOf(scene: Row, verdicts: readonly Verdict[]): KeptTerm[] {
  const terms = contractTerms(scene);
  const placed = verdicts.filter((verdict) => verdict.state !== "unplaced");
  return TERM_NAMES.flatMap((term) =>
    terms[term].flatMap((raw): KeptTerm[] => {
      const entry = entryOf(raw) as Entry;
      if (entry.knower !== null) {
        return [];
      }
      const onSlot = placed.filter(
        (verdict) => verdict.subject === entry.subject && verdict.predicate === entry.predicate,
      );
      const agreeing = onSlot.find(
        (verdict) =>
          !verdict.denies && (entry.value === null || (verdict.value !== null && matches(verdict.value, entry.value))),
      );
      const ends = term === "before" ? terms.after.flatMap((other) => entryOf(other) ?? []) : [];
      const ending = (verdict: Verdict): boolean =>
        ends.some(
          (end) =>
            end.knower === null &&
            end.subject === entry.subject &&
            end.predicate === entry.predicate &&
            end.value !== null &&
            verdict.value !== null &&
            matches(verdict.value, end.value),
        );
      const gainsaying = onSlot.find(
        (verdict) => verdict !== agreeing && (verdict.denies || entry.value !== null) && !ending(verdict),
      );
      const found = (prose: Kept, verdict: Verdict | undefined): KeptTerm[] => [
        { term, entry: raw, prose, sentence: verdict?.sentence ?? null },
      ];
      if (term === "keeps") {
        return agreeing === undefined ? found("kept", undefined) : found("spilled", agreeing);
      }
      if (agreeing !== undefined) {
        return found("shown", agreeing);
      }
      if (gainsaying !== undefined) {
        return found("contradicted", gainsaying);
      }
      return term === "before" ? found("kept", undefined) : found("unshown", undefined);
    }),
  );
}

const KEPT_MARKS: Readonly<Record<Kept, string>> = {
  shown: "shown       ",
  unshown: "UNSHOWN     ",
  contradicted: "CONTRADICTED",
  spilled: "SPILLED     ",
  kept: "kept        ",
};

export function keptLine(kept: KeptTerm): string {
  return (
    "  " +
    KEPT_MARKS[kept.prose] +
    " " +
    kept.term +
    " " +
    kept.entry +
    (kept.sentence === null ? "" : ': "' + clipped(kept.sentence) + '"')
  );
}

function plannedSentence(scene: string, term: Term, entry: string): string {
  return "scene " + scene + " " + term + " " + entry;
}

function citeStated(holding: Holding): Cited[] {
  return holding.stated.map((statement) => ({
    says:
      holding.subject +
      " " +
      holding.predicate +
      " " +
      JSON.stringify(statement.value) +
      " at " +
      statement.at +
      (statement.voice === null ? "" : ", per " + statement.voice),
    at: statement.at,
    source: statement.source,
    sentence: null,
  }));
}

/** A world term against canon: before reads what holds ahead of the scene's own moment. */
function worldBound(
  term: "before" | "after",
  entry: Entry,
  at: string,
  rows: readonly ViewRow[],
  timeline: Timeline,
  kinds: ReadonlyMap<string, PredicateKind>,
): Omit<Obligation, "term" | "entry"> {
  const key = entry.subject + "/" + entry.predicate;
  const holding = holdingsOf(rows, at, [key], timeline)[0] ?? null;
  const slot = entry.subject + " " + entry.predicate;
  const opening =
    term === "before" && holding !== null && holding.from === at
      ? (holdingsOf(
          rows.filter((row) => !(isFact(row) && row.at === at)),
          at,
          [key],
          timeline,
        )[0] ?? null)
      : null;
  if (opening !== null && !opening.contested && holdsValue(opening, entry.value)) {
    return {
      bound: "met",
      reason: "canon holds " + valuesText(opening) + " from " + opening.from + ", changing in the scene",
      because: citeStated(opening),
    };
  }
  if (holding === null) {
    return { bound: "open", reason: "canon states no " + slot + " there: the plan adds it", because: [] };
  }
  const because = citeStated(holding);
  if (holding.contested) {
    return { bound: "broken", reason: "canon contests " + slot + " there: " + canonText(holding.stated), because };
  }
  if (holdsValue(holding, entry.value)) {
    return { bound: "met", reason: "canon holds " + valuesText(holding) + " from " + holding.from, because };
  }
  const kind = kinds.get(entry.predicate) ?? "changes";
  if (holding.from !== at && (kind === "moves" || (term === "after" && kind !== "fixed"))) {
    return {
      bound: "open",
      reason:
        (kind === "moves" ? "canon last has " : "the scene changes ") +
        slot +
        " " +
        valuesText(holding) +
        " (from " +
        holding.from +
        ")" +
        (kind === "moves" ? ": the plan moves it" : ", a change canon does not record"),
      because,
    };
  }
  return {
    bound: "broken",
    reason:
      "canon holds " +
      valuesText(holding) +
      (kinds.get(entry.predicate) === "fixed" ? ", fixed for all time" : "") +
      " there (" +
      canonText(holding.stated) +
      ")",
    because,
  };
}

function learnedText(moments: readonly string[]): string {
  return moments.length === 0 ? "never learns it" : "learns it only at " + moments.join(", ");
}

/** A character's term against what they believe: before reads their mind ahead of the scene. */
function mindBound(
  term: Term | "relies",
  entry: Entry & { readonly knower: string },
  at: string,
  minds: Minds,
  opening: () => Minds,
): Omit<Obligation, "term" | "entry"> {
  const { knower, subject, predicate, value } = entry;
  const held = (term === "before" ? opening() : minds).acting(knower, subject, predicate, at);
  const belief = held !== null && held.values.length > 0 ? held : null;
  const learns = minds.learnsAt(knower, subject, predicate);
  const slot = subject + " " + predicate;
  const later = learns.filter((moment) => moment === at || minds.timeline.standsAfter(moment, at));
  if (term === "keeps") {
    if (belief === null || (value !== null && !holdsAny(belief.values, value))) {
      return { bound: "met", reason: knower + " holds no such belief there", because: [] };
    }
    const reason = learns.includes(at)
      ? "canon has " + knower + " learn " + slot + " at " + at + ", in this scene"
      : learns.length === 0
        ? knower + " knows " + slot + " of themselves"
        : knower + " already believes " + slot + " " + beliefText(belief) + ", learned at " + belief.learned;
    return { bound: "broken", reason, because: [] };
  }
  if (belief === null) {
    if (held !== null) {
      return {
        bound: "broken",
        reason: knower + " learns " + slot + " from " + held.from + ", who holds nothing of it there",
        because: [],
      };
    }
    if (later.length > 0) {
      return {
        bound: "broken",
        reason:
          knower +
          " cannot know " +
          slot +
          " " +
          (term === "before" ? "as the scene opens" : "here") +
          ": " +
          learnedText(later),
        because: [],
      };
    }
    return term === "relies"
      ? { bound: "broken", reason: knower + " acts on " + slot + ", which nothing gives them there", because: [] }
      : {
          bound: "open",
          reason: "no learning gives " + knower + " " + slot + " by then: the plan must show how they come by it",
          because: [],
        };
  }
  if (value !== null && !holdsAny(belief.values, value)) {
    return {
      bound: "broken",
      reason: knower + " believes " + slot + " " + beliefText(belief) + " there, learned at " + belief.learned,
      because: [],
    };
  }
  return {
    bound: "met",
    reason:
      knower + " believes it from " + belief.learned + (belief.standing === "knows" ? "" : ", " + belief.standing),
    because: [],
  };
}

function readerBound(
  entry: Entry,
  scene: ViewRow,
  at: string,
  minds: Minds,
  book: Manuscript,
): Omit<Obligation, "term" | "entry"> {
  const order = scene.told;
  if (order === null) {
    return {
      bound: "open",
      reason: "the scene has no --order, so what the reader holds by then cannot be read",
      because: [],
    };
  }
  const through = (position: string): boolean => comparePosition(position, order) <= 0;
  const holds = (value: string | null): boolean =>
    value !== null && (entry.value === null || matches(value, entry.value));
  const held = minds.readerHolds(entry.subject, entry.predicate, at, through);
  const told = [
    ...(held !== null && holds(held.value)
      ? [
          (held.scene === scene.name ? "this scene" : (held.scene ?? "the telling") + " (" + held.position + ")") +
            ", " +
            entry.subject +
            " " +
            entry.predicate +
            " " +
            clipped(held.value as string),
        ]
      : []),
    ...book.promised
      .filter((cue) => through(cue.position as string) && cue.keys.includes(slotKey(entry.subject, entry.predicate)))
      .filter((cue) => entry.value === null || holds(cue.value))
      .map((cue) => (cue.scene === scene.name ? "this scene" : cueWhere(cue)) + "'s contract, " + cue.text),
  ];
  if (told.length === 0) {
    return { bound: "met", reason: "nothing tells the reader by " + order, because: [] };
  }
  return { bound: "broken", reason: "the reader is told it by " + order + ": " + told.join("; "), because: [] };
}

/** What every contract of one world reads, built once, since an outline asks it of every scene. */
class Planning {
  readonly timeline: Timeline;
  readonly kinds: ReadonlyMap<string, PredicateKind>;
  readonly book: Manuscript;
  readonly laws: readonly Law[];
  private readonly openings = new Map<string, Minds>();

  constructor(readonly rows: readonly ViewRow[]) {
    this.timeline = new Timeline(rows);
    this.kinds = kindsOf(rows);
    this.book = new Manuscript(rows);
    this.laws = lawsOf(rows);
  }

  get minds(): Minds {
    return this.book.minds;
  }

  /** The minds as a scene at `at` opens: every learning but those of its own moment. */
  opening(at: string): Minds {
    const held = this.openings.get(at);
    if (held !== undefined) {
      return held;
    }
    const minds = new Minds(this.rows.filter((row) => !(row.kind === "learn" && row.at === at)));
    this.openings.set(at, minds);
    return minds;
  }
}

/** One scene's terms set against canon and its minds; `rows` may hold other plans' facts too. */
function obligationsOf(scene: ViewRow, planning: Planning, rows: readonly ViewRow[]): Obligation[] {
  const at = scene.at as string;
  if (!planning.timeline.has(at)) {
    return [];
  }
  const terms = contractTerms(scene);
  const judged = (term: Term | "relies", raw: string): Obligation => {
    const entry = entryOf(raw) as Entry;
    const found =
      entry.knower !== null
        ? mindBound(term, entry as Entry & { readonly knower: string }, at, planning.minds, () => planning.opening(at))
        : term === "keeps"
          ? readerBound(entry, scene, at, planning.minds, planning.book)
          : worldBound(term as "before" | "after", entry, at, rows, planning.timeline, planning.kinds);
    return { term, entry: entryString(entry), ...found };
  };
  return [
    ...TERM_NAMES.flatMap((term) => terms[term].map((raw) => judged(term, raw))),
    ...(JSON.parse(scene.relies ?? "[]") as string[]).map((raw) => judged("relies", raw)),
  ];
}

/** The laws' breaks once the plans' open terms join canon, each with the scenes it cites. */
function plannedBreaks(planning: Planning, claims: readonly PlannedClaim[], place: number): [Listed, string[]][] {
  if (planning.laws.length === 0 || claims.length === 0) {
    return [];
  }
  const scenes = new Map(claims.map((claim) => [claim.stated.sentence, claim.scene]));
  const book = new Lawbook(
    planning.rows,
    claims.map((claim) => claim.stated),
    null,
    place,
  );
  return breaksOf(book, planning.laws).flatMap((found): [Listed, string[]][] => {
    const cited = [...new Set(found.because.flatMap((each) => scenes.get(each.sentence ?? "") ?? []))].sort();
    return cited.length === 0 ? [] : [[found, cited]];
  });
}

/** A contract from its obligations, each open term a break cites turned broken. */
function contractFrom(scene: ViewRow, obligations: readonly Obligation[], breaks: readonly Listed[]): Contract {
  const name = scene.name as string;
  const broken = new Set(breaks.flatMap((each) => each.because.flatMap((cited) => cited.sentence ?? [])));
  return {
    scene: name,
    at: scene.at as string,
    order: scene.told,
    obligations: obligations.map((obligation) =>
      obligation.bound === "open" && broken.has(plannedSentence(name, obligation.term as Term, obligation.entry))
        ? { ...obligation, bound: "broken", reason: obligation.reason + "; adding it breaks the world's laws" }
        : obligation,
    ),
    breaks,
  };
}

/** One scene's contract alone against canon, its laws and its minds, before any prose exists. */
function contractOf(scene: ViewRow, planning: Planning, place: number): Contract {
  const obligations = obligationsOf(scene, planning, planning.rows);
  const claims = plannedClaims(scene, obligations);
  return contractFrom(
    scene,
    obligations,
    plannedBreaks(planning, claims, place).map(([found]) => found),
  );
}

/** An open world term with a value, as a claim the laws can read beside canon. */
interface PlannedClaim {
  readonly scene: string;
  readonly stated: Stated;
}

function plannedClaims(scene: ViewRow, obligations: readonly Obligation[]): PlannedClaim[] {
  const name = scene.name as string;
  return obligations.flatMap((obligation): PlannedClaim[] => {
    const entry = entryOf(obligation.entry) as Entry;
    if (obligation.bound !== "open" || obligation.term === "keeps" || obligation.term === "relies") {
      return [];
    }
    if (entry.knower !== null || entry.value === null) {
      return [];
    }
    const stated: Stated = {
      sentence: plannedSentence(name, obligation.term, obligation.entry),
      subject: entry.subject,
      predicate: entry.predicate,
      value: entry.value,
      voice: null,
      denies: false,
      change: false,
      actor: null,
      implied: false,
      at: scene.at as string,
    };
    return [{ scene: name, stated }];
  });
}

/** A planned fact as a row of the world, so the other scenes' contracts read it as canon. */
function plannedRow(claim: PlannedClaim, written: number): ViewRow {
  const blank = Object.fromEntries(COLUMNS.map((column) => [column, null])) as Record<string, null>;
  return {
    ...blank,
    kind: "fact",
    world: "",
    subject: claim.stated.subject,
    predicate: claim.stated.predicate,
    at: claim.stated.at,
    value: claim.stated.value,
    source: "plan of " + claim.scene,
    correct: 0,
    retract: 0,
    written,
    retired: null,
    landed: null,
    adopted: null,
  } as ViewRow;
}

/** What only the whole outline shows: plans that clash, payoffs before setups, events untold. */
function sequenceOf(
  scenes: readonly ViewRow[],
  planning: Planning,
  place: number,
): { contracts: Contract[]; findings: Sequenced[] } {
  const rows = planning.rows;
  const alone = new Map(scenes.map((scene) => [scene.name as string, obligationsOf(scene, planning, rows)]));
  const claims = scenes.flatMap((scene) => plannedClaims(scene, alone.get(scene.name as string) ?? []));
  const planned = claims.map((claim, index) => plannedRow(claim, place + index));
  const findings: Sequenced[] = [];
  const read = scenes.map((scene) => {
    const name = scene.name as string;
    const solo = alone.get(name) ?? [];
    const others = [...rows, ...planned.filter((row) => row.source !== "plan of " + name)];
    const joint = solo.map((obligation) => {
      const entry = entryOf(obligation.entry) as Entry;
      if (entry.knower !== null || obligation.term === "keeps" || obligation.term === "relies") {
        return obligation;
      }
      const found = worldBound(obligation.term, entry, scene.at as string, others, planning.timeline, planning.kinds);
      return { ...obligation, ...found };
    });
    joint.forEach((obligation, index) => {
      if (obligation.bound === "broken" && solo[index]?.bound !== "broken") {
        findings.push({
          kind: "joint",
          scene: name,
          reason: "only beside the other plans, " + obligation.term + " " + obligation.entry + ": " + obligation.reason,
          because: obligation.because,
        });
      }
    });
    return [scene, joint] as const;
  });
  const joined = read.flatMap(([scene, joint]) => plannedClaims(scene, joint));
  const breaks = plannedBreaks(planning, joined, place + planned.length);
  const contracts = read.map(([scene, joint]) =>
    contractFrom(
      scene,
      joint,
      breaks.filter(([, cited]) => cited.includes(scene.name as string)).map(([found]) => found),
    ),
  );
  for (const [found, cited] of breaks.filter(([, cited]) => cited.length > 1)) {
    findings.push({
      kind: "joint",
      scene: null,
      reason: "the plans of " + namesText(cited) + " together break law " + found.law + ": " + found.reason,
      because: found.because,
    });
  }
  for (const scene of scenes.filter((each) => each.told === null)) {
    findings.push({
      kind: "unordered",
      scene: scene.name as string,
      reason: "no --order: where the telling puts it, and so what the reader holds there, cannot be read",
      because: [],
    });
  }
  const byName = new Map(scenes.map((scene) => [scene.name as string, scene]));
  const withheld = (key: string, name: string): boolean =>
    contractTerms(byName.get(name) as ViewRow).keeps.some((raw) => {
      const kept = entryOf(raw);
      return kept !== null && kept.knower === null && slotKey(kept.subject, kept.predicate) === key;
    });
  for (const staged of planning.book.placed.filter((each) => byName.has(each.name))) {
    const leans = staged.leans.filter(
      (each) => each.via === "because" && !each.key.includes(":") && !withheld(each.key, staged.name),
    );
    for (const lean of leans) {
      const first = planning.book.firstTold(lean.key);
      if (first === null || comparePosition(first.position, staged.order) > 0) {
        findings.push({
          kind: "unprepared",
          scene: staged.name,
          reason:
            stagedName(staged) +
            " tells what " +
            lean.text +
            " brings about, which the reader is " +
            (first === null ? "never told" : "first told " + cueIn(first)),
          because: [],
        });
      }
    }
  }
  return { contracts, findings };
}

const BOUND_MARKS: Readonly<Record<Bound, string>> = { met: "met   ", open: "OPEN  ", broken: "BROKEN" };

function obligationLine(obligation: Obligation): string {
  return (
    "  " + BOUND_MARKS[obligation.bound] + " " + obligation.term + " " + obligation.entry + ": " + obligation.reason
  );
}

function contractHead(contract: Contract): string {
  const count = (bound: Bound): number => contract.obligations.filter((each) => each.bound === bound).length;
  return (
    "Scene " +
    contract.scene +
    " at " +
    contract.at +
    (contract.order === null ? "" : " (" + contract.order + ")") +
    ": " +
    contract.obligations.length +
    " obligation(s), " +
    count("met") +
    " met, " +
    count("open") +
    " open, " +
    count("broken") +
    " broken"
  );
}

/** The canon each open term of a contract asks for, as the calls that would land it. */
function openCalls(world: string, contract: Contract): unknown[] {
  return contract.obligations
    .filter((obligation) => obligation.bound === "open" && obligation.term !== "keeps")
    .flatMap((obligation): unknown[] => {
      const entry = entryOf(obligation.entry) as Entry;
      if (entry.knower !== null) {
        return [
          {
            operation: "musai.world/learn",
            input: { world, knower: entry.knower, subject: entry.subject, predicate: entry.predicate, at: contract.at },
          },
        ];
      }
      return entry.value === null
        ? []
        : [
            {
              operation: "musai.world/fact",
              input: {
                world,
                subject: entry.subject,
                predicate: entry.predicate,
                value: entry.value,
                at: contract.at,
                source: "scene:" + contract.scene,
              },
            },
          ];
    });
}

export function answerContract(call: ReaderCall<ContractInput>, worlds: Worlds): unknown {
  const { world, scene: named } = call.arguments;
  const now = worlds.view(world, null);
  const place = worlds.next();
  const timeline = new Timeline(now);
  if (named !== undefined) {
    const scene = landedScene(now, world, named);
    if (!hasContract(scene) && scene.relies === "[]") {
      return refusal(
        "scene " + named + " carries no contract: land it with --before, --after or --keeps, with no prose yet",
        { scene: named },
      );
    }
    knownMoment(timeline, world, scene.at as string);
    const contract = contractOf(scene, new Planning(now), place);
    const text = [
      contractHead(contract),
      ...contract.obligations.map(obligationLine),
      ...contract.breaks.map(breakLine),
    ];
    const next = openCalls(world, contract);
    return {
      kind: "answer",
      text: [
        ...text,
        ...(next.length > 0 ? [next.length + " open term(s) the plan adds to canon once the scene is written"] : []),
      ].join("\n"),
      data: { world, contract, next },
    };
  }
  const scenes = [...latestByName(now, "scene").values()]
    .filter((scene) => hasContract(scene) && timeline.has(scene.at as string))
    .sort((a, b) => comparePosition(a.told, b.told) || byText(a.name, b.name));
  if (scenes.length === 0) {
    return refusal(
      "world " + world + " has no planned scene: land each with the scene verb and --before, --after or --keeps",
      {},
    );
  }
  const { contracts, findings } = sequenceOf(scenes, new Planning(now), place);
  const broken = contracts.filter((contract) => contract.obligations.some((each) => each.bound === "broken")).length;
  const text = [
    "Outline of " +
      world +
      ": " +
      contracts.length +
      " planned scene(s), " +
      broken +
      " with a broken term; " +
      findings.length +
      " finding(s) across the outline",
    ...contracts.flatMap((contract) => [
      contractHead(contract),
      ...contract.obligations.filter((each) => each.bound !== "met").map(obligationLine),
      ...contract.breaks.map(breakLine),
    ]),
    ...findings.map(
      (finding) =>
        "- " + finding.kind + (finding.scene === null ? "" : " (" + finding.scene + ")") + ": " + finding.reason,
    ),
  ];
  return { kind: "answer", text: text.join("\n"), data: { world, contracts, findings } };
}
