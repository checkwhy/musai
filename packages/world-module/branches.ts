import { ReaderRefusal, refusal, VerbRefusal } from "./errors.ts";
import type { CompareInput, MergeInput, ReserveInput, ReviewInput } from "./inputs.ts";
import { holeLine } from "./minds.ts";
import { betweenLine, holdingLine, isConflict, newConflicts, recordLine, verdictLine, verdictOf } from "./prose.ts";
import {
  byText,
  type Change,
  effective,
  type Holding,
  isFact,
  latestByName,
  type ReaderCall,
  type Row,
  type Verdict,
  type ViewRow,
} from "./rows.ts";
import type { Hole } from "./stave.ts";
import { holdingsOf, holesOf } from "./stave.ts";
import { clipped, holdsValue, valuesText } from "./words.ts";
import {
  CONTENT,
  changesOf,
  comparePosition,
  keeps,
  keyMatches,
  knownMoment,
  names,
  overrideKey,
  readsOf,
  slotName,
  statesOf,
  Timeline,
  type Worlds,
} from "./worlds.ts";

interface SceneBetween {
  readonly name: string;
  readonly at: string;
  readonly order: string | null;
  readonly only: string | null;
  readonly changes: readonly Change[];
}

/** How each scene reads in two worlds: the same reads at its moment in each, set side by side. */
function scenesBetween(
  theirs: readonly ViewRow[],
  mine: readonly ViewRow[],
  against: string,
  world: string,
): SceneBetween[] {
  const before = latestByName(theirs, "scene");
  const after = latestByName(mine, "scene");
  const theirTime = new Timeline(theirs);
  const myTime = new Timeline(mine);
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((name) => {
      const was = before.get(name);
      const now = after.get(name);
      const either = (now ?? was) as ViewRow;
      const only = was === undefined ? world : now === undefined ? against : null;
      const read = (rows: readonly ViewRow[], time: Timeline, scene: ViewRow | undefined): Holding[] =>
        scene !== undefined && time.has(scene.at as string) ? holdingsOf(rows, scene.at as string, readsOf(scene)) : [];
      return {
        name,
        at: either.at as string,
        order: either.told,
        only,
        changes: only === null ? changesOf(read(theirs, theirTime, was), read(mine, myTime, now)) : [],
      };
    })
    .filter((scene) => scene.only !== null || scene.changes.length > 0)
    .sort((a, b) => comparePosition(a.order, b.order) || byText(a.name, b.name));
}

export function answerCompare(call: ReaderCall<CompareInput>, worlds: Worlds): unknown {
  const { world, at } = call.arguments;
  const bases = worlds.bases(world, null);
  const against =
    call.arguments.against ??
    (bases.length === 1
      ? (bases[0] as string)
      : refusal(
          bases.length === 0
            ? world + " forks from no world: name one with --against"
            : world + " forks from " + bases.join(" and ") + ": name one with --against",
          { world, bases },
        ));
  const mine = worlds.view(world, null);
  const theirs = worlds.view(against, null);
  const own = worlds.mine(world, null);
  const moved = bases.includes(against) ? unseen(worlds, against, world, own).map((conflict) => conflict.canon) : [];
  const scenes = scenesBetween(theirs, mine, against, world);
  const myTime = new Timeline(mine);
  const theirTime = new Timeline(theirs);
  if (at !== undefined) {
    knownMoment(myTime, world, at);
    knownMoment(theirTime, against, at);
  }
  const moments = at !== undefined ? [at] : myTime.ends().filter((end) => theirTime.has(end));
  const facts = moments
    .map((moment) => ({ at: moment, changes: changesOf(holdingsOf(theirs, moment, []), holdingsOf(mine, moment, [])) }))
    .filter((point) => point.changes.length > 0);
  const differ = facts.reduce((count, point) => count + point.changes.length, 0);
  const text = [
    world +
      " against " +
      against +
      ": " +
      own.length +
      " change(s) of its own, " +
      scenes.length +
      " scene(s) read differently, " +
      differ +
      " fact(s) differ " +
      (at === undefined ? "at the story's end" : "at " + at),
    ...(own.length > 0 ? ["Its own changes:", ...own.map(recordLine)] : []),
    ...(moved.length > 0
      ? [
          "Said in " + against + " since " + world + " last spoke in a slot it changes; review names each:",
          ...moved.map(recordLine),
        ]
      : []),
    ...(scenes.length > 0 ? ["Scenes that read differently:"] : []),
    ...scenes.flatMap((scene) => [
      "  " +
        scene.name +
        " at " +
        scene.at +
        (scene.order === null ? "" : ", told at " + scene.order) +
        (scene.only === null ? "" : ": only in " + scene.only),
      ...scene.changes.map((change) => "  " + betweenLine(change, against, world)),
    ]),
    ...facts.flatMap((point) => [
      "Facts at " + point.at + ":",
      ...point.changes.map((change) => betweenLine(change, against, world)),
    ]),
    ...(own.length > 0
      ? ["Adopt it with merge --world " + against + " --branch " + world + ", or abandon it with drop."]
      : []),
  ];
  return {
    kind: "answer",
    text: text.join("\n"),
    data: {
      world,
      against,
      own: own.map((row) => ({
        kind: row.kind,
        name: row.name,
        subject: row.subject,
        predicate: row.predicate,
        at: row.at,
        value: row.kind === "amount" ? row.amount : row.value,
        retract: row.retract === 1,
        adopted: row.adopted === null ? null : row.world,
      })),
      moved: moved.map((row) => ({
        kind: row.kind,
        name: row.name,
        subject: row.subject,
        predicate: row.predicate,
        at: row.at,
        value: row.value,
      })),
      scenes,
      facts,
    },
  };
}

export function answerBranches(_call: ReaderCall<Record<string, never>>, worlds: Worlds): unknown {
  const forks = worlds.lifecycle();
  const lines = forks.map(
    (fork) =>
      fork.world +
      ", from " +
      fork.bases.join(" and ") +
      (fork.by === null ? "" : ", by " + fork.by) +
      (fork.question === null ? "" : ": " + fork.question) +
      " (" +
      (fork.dropped ? "dropped" : fork.mergedInto.length > 0 ? "merged into " + fork.mergedInto.join(", ") : "open") +
      ")",
  );
  const head =
    forks.length === 0
      ? "No what-if worlds: fork one with fork --world <new> --base <world>"
      : forks.length + " what-if world(s)";
  return { kind: "answer", text: [head, ...lines].join("\n"), data: { forks } };
}

/** What a row says in its slot, so two rows saying the same thing are told apart from a change. */
function saying(row: Row): string {
  return JSON.stringify([
    row.kind,
    row.at,
    row.value,
    row.amount,
    row.until,
    row.retract,
    row.voice,
    row.after,
    row.within,
    row.telling,
    row.told,
    row.reads,
    row.states,
    row.relies,
    row.teller,
  ]);
}

/** The latest row in each slot, by where it stands in its view. */
function latestBySlot(rows: readonly ViewRow[]): Map<string, ViewRow> {
  const slots = new Map<string, ViewRow>();
  for (const row of rows) {
    const held = slots.get(overrideKey(row));
    if (held === undefined || effective(row) >= effective(held)) {
      slots.set(overrideKey(row), row);
    }
  }
  return slots;
}

/** A slot both a proposal and canon spoke in, canon after the proposal last did. */
interface Conflict {
  readonly slot: string;
  readonly branch: ViewRow;
  readonly canon: ViewRow;
}

/** The branch's own rows a merge would take in: `only` narrows them to facts, `yielded` leaves
 * those slots to canon. */
function proposed(worlds: Worlds, branch: string, only: readonly string[], yielded: readonly string[]): ViewRow[] {
  return worlds
    .mine(branch, null)
    .filter(
      (row) =>
        !yielded.some((key) => names(key, row)) &&
        (only.length === 0 ||
          (isFact(row) && only.some((key) => keyMatches(key, row.subject as string, row.predicate as string)))),
    );
}

/** Each slot the branch changes where canon said something else since the fork and since the
 * branch last spoke there, which a merge would set aside unseen. */
function unseen(worlds: Worlds, world: string, branch: string, taken: readonly ViewRow[]): Conflict[] {
  const fork = worlds.fork(branch, null);
  const since = fork === null ? 0 : fork.written;
  const mine = latestBySlot(taken);
  const later = latestBySlot(
    worlds.view(world, null).filter((row) => {
      const own = mine.get(overrideKey(row));
      return (
        own !== undefined &&
        !(row.world === branch && row.adopted !== null) &&
        effective(row) > Math.max(since, effective(own))
      );
    }),
  );
  return [...later]
    .flatMap(([key, canon]) => {
      const own = mine.get(key) as ViewRow;
      return saying(own) === saying(canon) ? [] : [{ slot: slotName(own), branch: own, canon }];
    })
    .sort((a, b) => byText(a.slot, b.slot));
}

interface ProposedChange {
  readonly slot: string;
  readonly row: ViewRow;
  readonly canon: ViewRow | null;
  readonly held: Holding | null;
}

interface ContradictedScene {
  readonly name: string;
  readonly world: string;
  readonly at: string;
  readonly order: string | null;
  readonly verdicts: readonly Verdict[];
}

/** Another open proposal on the same canon that says something else in a slot this one changes. */
interface Overlap {
  readonly proposal: string;
  readonly slot: string;
  readonly mine: ViewRow;
  readonly theirs: ViewRow;
}

/** What merging a proposal into canon now would do, and what stands in its way. */
interface Review {
  readonly world: string;
  readonly into: string;
  readonly question: string | null;
  readonly authors: readonly string[];
  readonly merged: boolean;
  readonly changes: readonly ProposedChange[];
  readonly conflicts: readonly Conflict[];
  readonly open: readonly Conflict[];
  readonly kept: readonly string[];
  readonly prose: readonly ContradictedScene[];
  readonly unplaced: readonly string[];
  readonly contested: readonly Holding[];
  readonly holes: readonly Hole[];
  readonly passed: readonly Row[];
  readonly reserved: readonly Touch[];
}

/** A reservation of canon a proposal speaks in, with each of its rows and scenes that do. */
interface Touch {
  readonly slot: string;
  readonly from: string | null;
  readonly note: string | null;
  readonly allowed: boolean;
  readonly rows: readonly ViewRow[];
  readonly scenes: readonly ViewRow[];
}

/** What a proposal would break in the keeper's unpublished plans, beyond what canon shows. */
interface Against {
  readonly world: string;
  readonly said: readonly { readonly slot: string; readonly proposal: ViewRow; readonly plan: ViewRow }[];
  readonly prose: readonly ContradictedScene[];
  readonly contested: readonly Holding[];
  readonly holes: readonly Hole[];
}

/** Whether a reservation covers a subject and predicate at a moment: from its moment on, and
 * at a moment the timeline cannot place before it. */
function covers(reserve: Row, timeline: Timeline, subject: string, predicate: string, at: string | null): boolean {
  const from = reserve.at;
  return (
    keyMatches(reserve.name as string, subject, predicate) &&
    (from === null ||
      at === null ||
      !timeline.has(from) ||
      !timeline.has(at) ||
      !timeline.atOrBefore(at, from) ||
      timeline.atOrBefore(from, at))
  );
}

/** The key a merge yields to leave a touching row or scene out. */
function leaveOut(touch: Touch): string[] {
  return [touch.slot, ...touch.scenes.map(slotName)];
}

function touchesOf(
  reserved: readonly Row[],
  taken: readonly ViewRow[],
  timeline: Timeline,
  allow: readonly string[],
): Touch[] {
  return reserved.flatMap((reserve) => {
    const rows = [...latestBySlot(taken).values()].filter(
      (row) =>
        row.kind !== "scene" &&
        row.subject !== null &&
        covers(reserve, timeline, row.subject, row.predicate ?? "", row.at),
    );
    const scenes = [...latestByName(taken, "scene").values()].filter((scene) =>
      statesOf(scene).some((stated) =>
        covers(reserve, timeline, stated.subject, stated.predicate, stated.at ?? scene.at),
      ),
    );
    return rows.length + scenes.length === 0
      ? []
      : [
          {
            slot: reserve.name as string,
            from: reserve.at,
            note: reserve.note,
            allowed: allow.includes(reserve.name as string),
            rows,
            scenes,
          },
        ];
  });
}

function holdingSlot(holding: Holding): string {
  return holding.from + "\u0000" + holding.subject + "\u0000" + holding.predicate;
}

/** The proposal merged into the plans instead: where the plans say otherwise in a slot it
 * changes, and what it would break there that the review against canon does not already name. */
function againstPlans(worlds: Worlds, plans: string, branch: string, review: Review, input: ReviewInput): Against {
  const mine = worlds.mine(plans, null).filter(isFact);
  const said = review.changes.flatMap((change) =>
    isFact(change.row)
      ? [...latestBySlot(mine).values()]
          .filter(
            (plan) =>
              plan.subject === change.row.subject &&
              plan.predicate === change.row.predicate &&
              saying({ ...plan, at: null }) !== saying({ ...change.row, at: null }),
          )
          .map((plan) => ({ slot: change.slot, proposal: change.row, plan }))
      : [],
  );
  const there = reviewOf(worlds, plans, branch, { only: input.only, yield: input.yield, allow: [] });
  const contested = new Set(review.contested.map(holdingSlot));
  const holes = new Set(review.holes.map((hole) => JSON.stringify(hole)));
  return {
    world: plans,
    said,
    prose: there.prose.filter((scene) => scene.world === plans),
    contested: there.contested.filter((holding) => !contested.has(holdingSlot(holding))),
    holes: there.holes.filter((hole) => !holes.has(JSON.stringify(hole))),
  };
}

function contestedAtEnds(rows: readonly ViewRow[]): Map<string, Holding> {
  return new Map(
    new Timeline(rows).ends().flatMap((end) =>
      holdingsOf(rows, end, [])
        .filter((holding) => holding.contested)
        .map((holding): [string, Holding] => [
          end + "\u0000" + holding.subject + "\u0000" + holding.predicate,
          holding,
        ]),
    ),
  );
}

/** A world `branch` proposes changes to: the one named, else the one base it forks from. */
export function intoOf(worlds: Worlds, branch: string, named: string | undefined): string {
  if (named !== undefined) {
    return named;
  }
  const bases = worlds.bases(branch, null);
  return bases.length === 1
    ? (bases[0] as string)
    : refusal(
        bases.length === 0
          ? branch + " forks from no world: name the world it merges into with --into"
          : branch + " forks from " + bases.join(" and ") + ": name the world it merges into with --into",
        { world: branch, bases },
      );
}

/** What canon holds for a fact's subject and predicate at its moment, before a merge. */
function heldBefore(before: readonly ViewRow[], row: Row): Holding | null {
  if (!isFact(row) || row.at === null || !new Timeline(before).has(row.at)) {
    return null;
  }
  return (
    holdingsOf(before, row.at, [row.subject as string]).find((holding) => holding.predicate === row.predicate) ?? null
  );
}

function reviewOf(
  worlds: Worlds,
  into: string,
  branch: string,
  input: {
    readonly only?: readonly string[] | undefined;
    readonly keep?: readonly string[] | undefined;
    readonly yield?: readonly string[] | undefined;
    readonly allow?: readonly string[] | undefined;
  },
): Review {
  const only = [...new Set(input.only ?? [])].sort();
  const keep = [...new Set(input.keep ?? [])].sort();
  const yielded = [...new Set(input.yield ?? [])].sort();
  const allow = [...new Set(input.allow ?? [])].sort();
  const taken = proposed(worlds, branch, only, yielded);
  const before = worlds.view(into, null);
  const canonBySlot = latestBySlot(before.filter((row) => !(row.world === branch && row.adopted !== null)));
  const conflicts = unseen(worlds, into, branch, taken);
  const loose = keep.filter((key) => !conflicts.some((conflict) => names(key, conflict.branch)));
  if (loose.length > 0) {
    return refusal(
      "--keep " +
        loose.join(", ") +
        " names no slot where canon spoke since " +
        branch +
        " did" +
        (conflicts.length > 0
          ? "; the conflicting slots are " + conflicts.map((conflict) => conflict.slot).join(", ")
          : ""),
      { keep: loose, conflicts: conflicts.map((conflict) => conflict.slot) },
    );
  }
  const after = worlds.merging(into, branch, only, yielded).view(into, null);
  const branchView = worlds.view(branch, null);
  const timeAfter = new Timeline(after);
  const prose: ContradictedScene[] = [];
  const unplaced: string[] = [];
  for (const scene of latestByName(after, "scene").values()) {
    const from = scene.adopted !== null && scene.world === branch ? branchView : before;
    const at = scene.at as string;
    const was = new Timeline(from);
    if (!timeAfter.has(at)) {
      if (was.has(at)) {
        unplaced.push(scene.name as string);
      }
      continue;
    }
    const states = statesOf(scene);
    // A proposal's own prose answers to canon whole, not only where the merge moves canon.
    const verdicts =
      was.has(at) && from === before
        ? newConflicts(from, after, at, states)
        : states.map((stated) => verdictOf(timeAfter, after, stated.at ?? at, stated)).filter(isConflict);
    if (verdicts.length > 0) {
      prose.push({ name: scene.name as string, world: scene.world, at, order: scene.told, verdicts });
    }
  }
  prose.sort((a, b) => comparePosition(a.order, b.order) || byText(a.name, b.name));
  const contestedBefore = contestedAtEnds(before);
  const holesBefore = new Set(holesOf(before, into).map((hole) => JSON.stringify(hole)));
  const fork = worlds.fork(branch, null);
  const own = worlds.own(branch, null).filter((row) => CONTENT.has(row.kind) || row.kind === "fork");
  const reserved = touchesOf(worlds.reserved(into), taken, timeAfter, allow);
  const stray = allow.filter((key) => !reserved.some((touch) => touch.slot === key));
  if (stray.length > 0) {
    return refusal(
      "--allow " +
        stray.join(", ") +
        " names no reserved slot " +
        branch +
        " speaks in" +
        (reserved.length > 0 ? "; it speaks in " + reserved.map((touch) => touch.slot).join(", ") : ""),
      { allow: stray, reserved: reserved.map((touch) => touch.slot) },
    );
  }
  return {
    world: branch,
    into,
    question: fork?.question ?? null,
    authors: [...new Set(own.flatMap((row) => (row.by === null ? [] : [row.by])))].sort(),
    merged: latestByName(worlds.own(into, null), "merge").has(branch),
    changes: [...latestBySlot(taken).values()]
      .sort((a, b) => effective(a) - effective(b))
      .map((row) => ({
        slot: slotName(row),
        row,
        canon: canonBySlot.get(overrideKey(row)) ?? null,
        held: heldBefore(before, row),
      })),
    conflicts,
    open: conflicts.filter((conflict) => !keep.some((key) => names(key, conflict.branch))),
    kept: keep,
    prose,
    unplaced: unplaced.sort(),
    contested: [...contestedAtEnds(after)].filter(([key]) => !contestedBefore.has(key)).map(([, holding]) => holding),
    holes: holesOf(after, into).filter((hole) => !holesBefore.has(JSON.stringify(hole))),
    passed: [...worlds.passedOver(into), ...worlds.passedOver(branch)].filter(
      (row) => CONTENT.has(row.kind) || row.kind === "merge" || row.kind === "reserve",
    ),
    reserved,
  };
}

function passedLine(row: Row): string {
  return (
    "  " +
    row.world +
    ": " +
    (row.kind === "merge" ? "adopts " + row.name : recordLine({ ...row, adopted: null }).trim()) +
    (row.author === null
      ? ", signed by no key this workspace's trust lists"
      : ", by " + row.by + ", whom the trust grants no set-aside over canon")
  );
}

/** What stands in a merge's way: conflicts need a side named, the rest a reason given. */
function blockers(review: Review): { readonly sides: number; readonly waivable: number } {
  return {
    sides: review.open.length + review.reserved.filter((touch) => !touch.allowed).length,
    waivable: review.prose.length + review.unplaced.length + review.contested.length + review.holes.length,
  };
}

/** The open proposals on the same canon, other than this one. */
export function siblingsOf(worlds: Worlds, into: string, branch: string): string[] {
  return worlds
    .lifecycle()
    .filter(
      (fork) => fork.world !== branch && fork.bases.includes(into) && !fork.dropped && !fork.mergedInto.includes(into),
    )
    .map((fork) => fork.world);
}

function overlapsOf(worlds: Worlds, review: Review, siblings: readonly string[]): Overlap[] {
  const mine = new Map(review.changes.map((change) => [overrideKey(change.row), change.row]));
  return siblings.flatMap((sibling) =>
    [...latestBySlot(worlds.mine(sibling, null)).values()].flatMap((theirs) => {
      const own = mine.get(overrideKey(theirs));
      return own === undefined || saying(own) === saying(theirs)
        ? []
        : [{ proposal: sibling, slot: slotName(own), mine: own, theirs }];
    }),
  );
}

function byWhom(row: Row): string {
  return row.by === null ? "" : " \u00b7 by " + row.by;
}

function saidLine(row: ViewRow): string {
  return recordLine(row).trim() + byWhom(row);
}

function summaryOf(review: Review): string {
  const { sides, waivable } = blockers(review);
  const parts = [
    ...(review.open.length > 0 ? [review.open.length + " slot(s) canon changed since the proposal spoke"] : []),
    ...(review.reserved.some((touch) => !touch.allowed)
      ? [review.reserved.filter((touch) => !touch.allowed).length + " reserved slot(s) the keeper has not allowed"]
      : []),
    ...(review.prose.length > 0 ? [review.prose.length + " scene(s) whose prose canon would contradict"] : []),
    ...(review.unplaced.length > 0 ? [review.unplaced.length + " scene(s) whose moment would leave the timeline"] : []),
    ...(review.contested.length > 0 ? [review.contested.length + " slot(s) left contested"] : []),
    ...(review.holes.length > 0 ? [review.holes.length + " knowledge hole(s) opened"] : []),
  ];
  return sides + waivable === 0 ? "clean" : parts.join(", ");
}

function touchLines(touch: Touch): string[] {
  return [
    "  " +
      touch.slot +
      (touch.from === null ? "" : " from " + touch.from) +
      (touch.note === null ? "" : ": " + touch.note) +
      (touch.allowed ? " (allowed)" : ""),
    ...touch.rows.map((row) => "    " + saidLine(row)),
    ...touch.scenes.map((scene) => "    " + saidLine(scene) + ", whose prose speaks there"),
  ];
}

function againstLines(against: Against): string[] {
  const found = against.said.length + against.prose.length + against.contested.length + against.holes.length;
  return [
    "Against the plans in " +
      against.world +
      ", for the keeper alone: " +
      (found === 0 ? "nothing the proposal breaks there" : found + " finding(s)"),
    ...against.said.flatMap((said) => [
      "  " + said.slot,
      "    proposal: " + saidLine(said.proposal),
      "    plans:    " + saidLine(said.plan),
    ]),
    ...against.prose.flatMap((scene) => [
      "  " + scene.name + " (" + scene.world + ") at " + scene.at,
      ...scene.verdicts.map((verdict) => "    " + verdictLine(verdict)),
    ]),
    ...against.contested.map((holding) => holdingLine(holding, against.world)),
    ...against.holes.map((hole) => "  " + holeLine(hole)),
  ];
}

function reviewLines(review: Review): string[] {
  return [
    ...(review.reserved.length > 0
      ? [
          "Reserved by canon's keeper (allow each with --allow, or leave it out with --yield):",
          ...review.reserved.flatMap(touchLines),
        ]
      : []),
    ...(review.conflicts.length > 0
      ? [
          "Conflicts with canon, where it spoke since the proposal did (name each with --keep or --yield):",
          ...review.conflicts.flatMap((conflict) => [
            "  " + conflict.slot + (review.kept.some((key) => names(key, conflict.branch)) ? " (kept)" : ""),
            "    proposal: " + saidLine(conflict.branch),
            "    canon:    " + saidLine(conflict.canon),
          ]),
        ]
      : []),
    ...(review.prose.length > 0
      ? [
          "Prose canon would contradict once merged (fix the prose in the proposal, or merge --over a reason):",
          ...review.prose.flatMap((scene) => [
            "  " +
              scene.name +
              " (" +
              scene.world +
              ") at " +
              scene.at +
              (scene.order === null ? "" : ", told at " + scene.order),
            ...scene.verdicts.map((verdict) => "    " + verdictLine(verdict)),
          ]),
        ]
      : []),
    ...(review.unplaced.length > 0
      ? ["Scenes whose moment the merge takes out of the timeline: " + review.unplaced.join(", ")]
      : []),
    ...(review.contested.length > 0
      ? ["Slots the merge leaves contested:", ...review.contested.map((holding) => holdingLine(holding, review.into))]
      : []),
    ...(review.holes.length > 0
      ? ["Knowledge holes the merge opens:", ...review.holes.map((hole) => "  " + holeLine(hole))]
      : []),
    ...(review.passed.length > 0 ? ["Passed over, counted by no view here:", ...review.passed.map(passedLine)] : []),
  ];
}

function mergeCall(
  review: Review,
  extra: Partial<MergeInput>,
): { readonly operation: string; readonly input: unknown } {
  return {
    operation: "musai.world/merge",
    input: {
      world: review.into,
      branch: review.world,
      ...(review.kept.length > 0 ? { keep: review.kept } : {}),
      ...extra,
    },
  };
}

/** Who wrote a row, by the name the trust gives them and without their key. */
function whoOf(row: Row): string {
  return row.by === null ? "a key no trust here lists" : row.by.replace(/ \(key:[^)]*\)$/, "");
}

/** A row in the words of a series bible, with no command syntax. */
function plainLine(row: Row): string {
  if (!isFact(row)) {
    return recordLine({ ...row, adopted: null }).trim();
  }
  const value =
    row.retract === 1
      ? "no longer stated"
      : row.kind === "amount"
        ? "adds " + row.amount
        : row.value === null
          ? "so"
          : clipped(row.value);
  return row.subject + "'s " + row.predicate + ": " + value + ", from " + row.at;
}

function numbered(lines: readonly string[]): string[] {
  return lines.map((line, index) => index + 1 + ". " + line);
}

function section(title: string, lines: readonly string[], count = lines.length): string[] {
  return lines.length === 0 ? [] : ["", "## " + title + " (" + count + ")", ...lines];
}

/** The approval report, one page for writer and keeper alike, save the plans only the keeper's
 * workspace holds. */
function reportLines(review: Review, against: Against | null, overlaps: readonly Overlap[]): string[] {
  const { sides, waivable } = blockers(review);
  const authors = [...new Set(review.changes.map((change) => whoOf(change.row)))].sort();
  const writers = authors.length === 0 ? "its writer" : authors.join(" and ");
  const barred = review.reserved.filter((touch) => !touch.allowed);
  const contradictions = [
    ...review.open.map(
      (conflict) =>
        "- " +
        plainLine(conflict.branch) +
        ". Canon changed after this was written: it holds " +
        plainLine(conflict.canon) +
        " (" +
        whoOf(conflict.canon) +
        ").",
    ),
    ...review.prose.flatMap((scene) =>
      scene.verdicts.map(
        (verdict) =>
          "- Scene " + scene.name + ": \u201c" + clipped(verdict.sentence) + "\u201d " + verdict.reason + ".",
      ),
    ),
    ...review.unplaced.map((name) => "- Scene " + name + " would lose its moment in the timeline."),
    ...review.contested.map((holding) => "- Left stated two ways:" + holdingLine(holding, review.into)),
    ...review.holes.map((hole) => "- Who knows what: " + holeLine(hole) + "."),
  ];
  const decisions = [
    ...review.open.map(
      (conflict) =>
        conflict.slot +
        ": take the submission's word (merge --keep " +
        conflict.slot +
        ") or keep canon's (--yield " +
        conflict.slot +
        ").",
    ),
    ...barred.map(
      (touch) =>
        touch.slot +
        " is reserved: allow the submission there (merge --allow " +
        touch.slot +
        ") or leave those parts out (--yield " +
        leaveOut(touch).join(" --yield ") +
        ").",
    ),
    ...(waivable > 0
      ? [
          'What the merge would break above: approve over it with a stated reason (merge --over "<reason>"), ' +
            "or send it back to " +
            writers +
            " to revise.",
        ]
      : []),
  ];
  const planned =
    against === null
      ? []
      : [
          ...against.said.map(
            (entry) => "- " + plainLine(entry.proposal) + ". The plans hold " + plainLine(entry.plan) + ".",
          ),
          ...against.prose.flatMap((scene) =>
            scene.verdicts.map(
              (verdict) =>
                "- Planned scene " +
                scene.name +
                ": \u201c" +
                clipped(verdict.sentence) +
                "\u201d " +
                verdict.reason +
                ".",
            ),
          ),
          ...against.contested.map((holding) => "- Left stated two ways:" + holdingLine(holding, against.world)),
          ...against.holes.map((hole) => "- Who knows what: " + holeLine(hole) + "."),
        ];
  return [
    "# Submission " + review.world + " to " + review.into + (review.question === null ? "" : ": " + review.question),
    "",
    "Written by " + writers + ". " + review.changes.length + " change(s).",
    review.merged
      ? "Merged into canon before."
      : sides + waivable === 0
        ? "Verdict: nothing stands in the way; the keeper can approve it as it is."
        : "Verdict: the keeper has " + decisions.length + " decision(s) to make before it can be approved.",
    ...section(
      "What it adds",
      numbered(
        review.changes.map(
          (change) =>
            plainLine(change.row) +
            (change.canon !== null
              ? ". It replaces canon's " + plainLine(change.canon) + " (" + whoOf(change.canon) + ")."
              : change.held !== null && !holdsValue(change.held, change.row.value)
                ? ". It changes canon, which holds " + valuesText(change.held) + " there."
                : ", new to canon."),
        ),
      ),
    ),
    ...section("Where it contradicts canon", contradictions),
    ...section(
      "What it touches that is reserved",
      review.reserved.flatMap((touch) => [
        "- " +
          touch.slot +
          (touch.from === null ? "" : " from " + touch.from) +
          (touch.note === null ? "" : ". The keeper's note: " + touch.note) +
          (touch.allowed ? " (allowed)" : ""),
        ...touch.rows.map((row) => "  - " + plainLine(row)),
        ...touch.scenes.map((scene) => "  - scene " + scene.name + ", whose prose speaks there"),
      ]),
      review.reserved.length,
    ),
    ...section(
      "Other submissions saying otherwise",
      overlaps.map(
        (overlap) => "- " + overlap.proposal + " (" + whoOf(overlap.theirs) + "): " + plainLine(overlap.theirs),
      ),
    ),
    ...section("What the keeper decides", numbered(decisions)),
    ...(against === null
      ? []
      : [
          ...section("Against the keeper's unpublished plans, not for the writer", planned),
          ...(planned.length === 0
            ? ["", "Nothing here runs into the plans in " + against.world + "."]
            : [
                "",
                "Leave a part out with --yield, or move the plans; this section names what the writer is not told.",
              ]),
        ]),
  ];
}

/** The two ways through what needs a side: the proposal's word where canon moved and in each
 * reserved slot, or canon's in both. */
function sidesCalls(
  review: Review,
  narrowed: Partial<MergeInput>,
  yielded: readonly string[],
): { readonly operation: string; readonly input: unknown }[] {
  const open = review.open.map((conflict) => conflict.slot);
  const barred = review.reserved.filter((touch) => !touch.allowed);
  const allowed = review.reserved.filter((touch) => touch.allowed).map((touch) => touch.slot);
  const keep = [...review.kept, ...open];
  const allow = [...allowed, ...barred.map((touch) => touch.slot)];
  const left = [...yielded, ...open, ...barred.flatMap(leaveOut)];
  return [
    mergeCall(review, { ...narrowed, ...(keep.length > 0 ? { keep } : {}), ...(allow.length > 0 ? { allow } : {}) }),
    mergeCall(review, { ...narrowed, yield: left, ...(allowed.length > 0 ? { allow: allowed } : {}) }),
  ];
}

export function answerReview(call: ReaderCall<ReviewInput>, worlds: Worlds, siblings: readonly string[]): unknown {
  const { world } = call.arguments;
  const into = intoOf(worlds, world, call.arguments.into);
  const review = reviewOf(worlds, into, world, call.arguments);
  const overlaps = overlapsOf(worlds, review, siblings);
  const { sides, waivable } = blockers(review);
  const narrowed = {
    ...((call.arguments.only ?? []).length === 0 ? {} : { only: call.arguments.only }),
    ...((call.arguments.yield ?? []).length === 0 ? {} : { yield: call.arguments.yield }),
  };
  const against =
    call.arguments.plans === undefined
      ? null
      : againstPlans(worlds, call.arguments.plans, world, review, call.arguments);
  const next =
    sides + waivable === 0
      ? [mergeCall(review, narrowed)]
      : sides > 0
        ? sidesCalls(review, narrowed, call.arguments.yield ?? [])
        : review.prose.map((scene) => ({ operation: "musai.world/check", input: { world, scene: scene.name } }));
  const text =
    call.arguments.report === true
      ? reportLines(review, against, overlaps)
      : [
          "Proposal " +
            world +
            " into " +
            into +
            (review.question === null ? "" : ": " + review.question) +
            (review.merged ? " (merged before)" : ""),
          "By " + (review.authors.length === 0 ? "no attested principal" : review.authors.join(", ")),
          review.changes.length +
            " change(s); " +
            (sides + waivable === 0
              ? "clean: merge --world " + into + " --branch " + world
              : "blocked: " + summaryOf(review)),
          ...(review.changes.length > 0
            ? [
                "Changes:",
                ...review.changes.map(
                  (change) =>
                    "  " +
                    saidLine(change.row) +
                    (change.canon === null
                      ? ""
                      : "\n    canon holds " + recordLine(change.canon).trim() + byWhom(change.canon)),
                ),
              ]
            : []),
          ...reviewLines(review),
          ...(overlaps.length > 0
            ? [
                "Other open proposals saying otherwise in the same slots (whichever merges second resolves them):",
                ...overlaps.map(
                  (overlap) => "  " + overlap.proposal + ", " + overlap.slot + ": " + saidLine(overlap.theirs),
                ),
              ]
            : []),
          ...(sides > 0
            ? ["Merge it keeping the proposal's word with --keep, or canon's with --yield, per slot."]
            : waivable > 0
              ? [
                  "Reland the scenes in " +
                    world +
                    " from check --world " +
                    world +
                    " --scene <name>, or merge --over a reason.",
                ]
              : []),
          ...(against === null ? [] : againstLines(against)),
        ];
  return {
    kind: "answer",
    text: text.join("\n"),
    data: {
      world,
      into,
      question: review.question,
      authors: review.authors,
      merged: review.merged,
      status: sides + waivable === 0 ? "clean" : "blocked",
      changes: review.changes.map((change) => ({
        slot: change.slot,
        ...said(change.row),
        canon: change.canon === null ? null : said(change.canon),
        held: change.held,
      })),
      conflicts: review.conflicts.map((conflict) => ({
        slot: conflict.slot,
        kept: review.kept.some((key) => names(key, conflict.branch)),
        proposal: said(conflict.branch),
        canon: said(conflict.canon),
      })),
      prose: review.prose,
      unplaced: review.unplaced,
      contested: review.contested,
      holes: review.holes,
      passed: review.passed.map((row) => ({ ...said({ ...row, adopted: null }), keeps: keeps(row) })),
      overlaps: overlaps.map((overlap) => ({
        proposal: overlap.proposal,
        slot: overlap.slot,
        mine: said(overlap.mine),
        theirs: said(overlap.theirs),
      })),
      reserved: review.reserved.map((touch) => ({
        slot: touch.slot,
        from: touch.from,
        note: touch.note,
        allowed: touch.allowed,
        rows: touch.rows.map(said),
        scenes: touch.scenes.map((scene) => scene.name),
      })),
      plans:
        against === null
          ? null
          : {
              world: against.world,
              said: against.said.map((entry) => ({
                slot: entry.slot,
                proposal: said(entry.proposal),
                plan: said(entry.plan),
              })),
              prose: against.prose,
              contested: against.contested,
              holes: against.holes,
            },
      next,
    },
  };
}

/** A row as a review hands it on: what it says, in which world, and who attested it. */
function said(row: ViewRow): Record<string, unknown> {
  return {
    kind: row.kind,
    world: row.world,
    name: row.name,
    subject: row.subject,
    predicate: row.predicate,
    at: row.at,
    value: row.kind === "amount" ? row.amount : row.value,
    retract: row.retract === 1,
    line: recordLine(row).trim(),
    author: row.author,
    by: row.by,
  };
}

/** Refuses a reservation in a what-if, from a moment canon lacks, or a lift of none that stands. */
export function refuseStrayReserve(worlds: Worlds, input: ReserveInput): void {
  if (worlds.fork(input.world, null) !== null) {
    throw new VerbRefusal(input.world + " is a what-if: a reservation belongs to the canon it proposes to");
  }
  if (input.from !== undefined && !new Timeline(worlds.view(input.world, null)).has(input.from)) {
    throw new VerbRefusal(input.world + " has no moment " + input.from + " to reserve " + input.slot + " from");
  }
  if (input.lift === true && !worlds.reserved(input.world).some((reserve) => reserve.name === input.slot)) {
    throw new VerbRefusal(input.slot + " is not reserved in " + input.world + ": nothing to lift");
  }
}

/** Refuses a merge a review finds blocked: a conflict with no side named, or breakage with no
 * reason given. */
export function refuseBlockedMerge(worlds: Worlds, input: MergeInput): void {
  const review = (() => {
    try {
      return reviewOf(worlds, input.world, input.branch, input);
    } catch (error) {
      if (error instanceof ReaderRefusal) {
        throw new VerbRefusal(error.message);
      }
      throw error;
    }
  })();
  const { sides, waivable } = blockers(review);
  if (sides === 0 && (waivable === 0 || input.over !== undefined)) {
    return;
  }
  const reread = { operation: "musai.world/review", input: { world: input.branch, into: input.world } };
  const open = review.open.map((conflict) => conflict.slot);
  const barred = review.reserved.filter((touch) => !touch.allowed);
  const allow = [...(input.allow ?? []), ...barred.map((touch) => touch.slot)];
  throw new VerbRefusal(
    [
      input.branch +
        " cannot merge into " +
        input.world +
        ": " +
        summaryOf(review) +
        (sides === 0
          ? "; give a reason with --over"
          : barred.length === 0
            ? "; name a side for each conflict with --keep or --yield"
            : review.open.length === 0
              ? "; --allow or --yield each reserved slot"
              : "; name a side for each conflict with --keep or --yield, and --allow or --yield each reserved slot"),
      ...reviewLines(review),
    ].join("\n"),
    sides > 0
      ? [
          reread,
          {
            operation: "musai.world/merge",
            input: { ...input, keep: [...(input.keep ?? []), ...open], ...(allow.length > 0 ? { allow } : {}) },
          },
          {
            operation: "musai.world/merge",
            input: { ...input, yield: [...(input.yield ?? []), ...open, ...barred.flatMap(leaveOut)] },
          },
        ]
      : [reread],
  );
}
