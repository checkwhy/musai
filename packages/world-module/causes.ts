import type { PlotInput, PredicateKind, ProbesInput, WhyInput } from "./inputs.ts";
import { holeLine, learnsText, listed, Minds } from "./minds.ts";
import { appendTo, byText, type ids, isFact, latestBy, type ReaderCall, type ViewRow } from "./rows.ts";
import { PLOT_KINDS } from "./schemas.ts";
import type { Hole } from "./stave.ts";
import { holesOf } from "./stave.ts";
import { type Entry, entryOf, kindsOf, reliancesOf, slotKey } from "./vocabulary.ts";
import { clipped, holdsValue, isNarration, matches, sameValue } from "./words.ts";
import { holdingOf, knownMoment, overrideKey, speakingRows, type Timeline, type Worlds } from "./worlds.ts";

/** A cause as a read holds it: what it explains, and the entries that bring it about. */
interface Link {
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value: string | null;
  readonly because: readonly Entry[];
  readonly chance: boolean;
  readonly note: string | null;
  readonly source: string | null;
}

/** How one entry of a cause stands where the effect happens. */
type EntryStanding = "holds" | "knows" | "unfounded" | "backwards" | "unknown" | "otherwise";

type PlotKind = "uncaused" | "unstated" | "unfounded" | "backwards" | "unknown" | "otherwise" | "unpaid" | "chance";

interface PlotHole {
  readonly kind: PlotKind;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value: string | null;
  readonly entry: Entry | null;
  readonly holds: readonly (string | null)[];
  readonly when: readonly string[];
  readonly note: string | null;
  readonly source: string | null;
  readonly breaks: readonly string[];
}

interface Explained {
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value: string | null;
  readonly chance: boolean;
  readonly note: string | null;
  readonly source: string | null;
  readonly because: readonly {
    readonly entry: Entry;
    readonly standing: EntryStanding;
    readonly when: readonly string[];
    readonly cause: Explained | null;
  }[];
}

export function linkOf(row: ViewRow): Link {
  return {
    subject: row.subject as string,
    predicate: row.predicate as string,
    at: row.at as string,
    value: row.value,
    because: (JSON.parse(row.because ?? "[]") as string[]).flatMap((entry) => entryOf(entry) ?? []),
    chance: row.chance !== null,
    note: row.note,
    source: row.source,
  };
}

export function entryText(entry: Entry): string {
  return (
    (entry.knower === null ? "" : entry.knower + " acting on ") +
    entry.subject +
    " " +
    entry.predicate +
    (entry.value === null ? "" : " = " + clipped(entry.value))
  );
}

function linkText(link: Link, value: string | null): string {
  return link.subject + " " + link.predicate + (value === null ? "" : " = " + clipped(value)) + " at " + link.at;
}

/** Either value matching the other, since a cause names a value in fewer words than canon may. */
export function compatible(a: string | null, b: string | null): boolean {
  return a === null || b === null || matches(a, b) || matches(b, a);
}

/** Why each fact of a world comes to hold, as its causes record it, and where that chain breaks. */
export class Causes {
  readonly minds: Minds;
  readonly links: readonly Link[];
  readonly setups: readonly ViewRow[];
  private readonly timeline: Timeline;
  private readonly facts: readonly ViewRow[];
  private readonly kinds: ReadonlyMap<string, PredicateKind>;
  private readonly parents = new Map<Link, (Link | null)[]>();
  private readonly children = new Map<Link, Link[]>();

  constructor(now: readonly ViewRow[]) {
    this.minds = new Minds(now);
    this.timeline = this.minds.timeline;
    this.facts = now.filter((row) => isFact(row) && this.timeline.has(row.at as string));
    this.kinds = kindsOf(now);
    const placed = (row: ViewRow) => this.timeline.has(row.at as string);
    this.links = [...latestBy(now, "cause", overrideKey).values()].filter(placed).map(linkOf);
    this.setups = [...latestBy(now, "setup", overrideKey).values()].filter(placed);
    for (const link of this.links) {
      const parents = link.because.map((entry) =>
        this.causeOf(entry.subject, entry.predicate, entry.value, link.at, link),
      );
      this.parents.set(link, parents);
      for (const parent of parents) {
        if (parent !== null) {
          appendTo(this.children, parent, link);
        }
      }
    }
  }

  recorded(): boolean {
    return this.links.length + this.setups.length > 0;
  }

  /** The value a cause explains: its own, or what canon holds for the slot at its moment. */
  effectValue(link: Link): string | null {
    const held = this.minds.truth(link.subject, link.predicate, link.at)?.values ?? [];
    return link.value ?? (held.length === 1 ? (held[0] as string | null) : null);
  }

  /** The latest cause at or before `asked` explaining the slot with a compatible value. */
  causeOf(subject: string, predicate: string, value: string | null, asked: string, besides: Link | null): Link | null {
    let found: Link | null = null;
    for (const link of this.links) {
      if (
        link !== besides &&
        link.subject === subject &&
        link.predicate === predicate &&
        this.timeline.applies(link.at, asked) &&
        compatible(this.effectValue(link), value) &&
        (found === null || this.minds.storyPlace(link.at) >= this.minds.storyPlace(found.at))
      ) {
        found = link;
      }
    }
    return found;
  }

  /** Every effect this cause leads to through recorded causes, in story order. */
  breaks(link: Link): string[] {
    const reached = new Set<Link>();
    const queue = [...(this.children.get(link) ?? [])];
    while (queue.length > 0) {
      const next = queue.shift() as Link;
      if (next !== link && !reached.has(next)) {
        reached.add(next);
        queue.push(...(this.children.get(next) ?? []));
      }
    }
    return [...reached]
      .sort((a, b) => this.minds.storyPlace(a.at) - this.minds.storyPlace(b.at))
      .map((reachedLink) => linkText(reachedLink, this.effectValue(reachedLink)));
  }

  /** Every effect resting on a fact no cause explains: causes naming it, and all they lead to. */
  restingOn(subject: string, predicate: string, value: string | null, at: string): string[] {
    const resting = this.links.filter((link) =>
      link.because.some(
        (entry, index) =>
          entry.subject === subject &&
          entry.predicate === predicate &&
          compatible(entry.value, value) &&
          this.timeline.applies(at, link.at) &&
          (this.parents.get(link) ?? [])[index] === null,
      ),
    );
    return [...new Set(resting.flatMap((link) => [linkText(link, this.effectValue(link)), ...this.breaks(link)]))];
  }

  private holdsAt(entry: Entry, moment: string): boolean {
    const truth = this.minds.truth(entry.subject, entry.predicate, moment);
    return truth !== null && !truth.contested && holdsValue(truth, entry.value);
  }

  /** How an entry stands where its effect happens, with the moments that bear on it. */
  standing(entry: Entry, at: string): { readonly standing: EntryStanding; readonly when: readonly string[] } {
    if (entry.knower !== null) {
      const belief = this.minds.acting(entry.knower, entry.subject, entry.predicate, at);
      const learns = this.minds.learnsAt(entry.knower, entry.subject, entry.predicate);
      if (belief === null) {
        return { standing: "unknown", when: learns };
      }
      const held = belief.values.some((value) => compatible(value, entry.value));
      const later = held
        ? this.minds.foreknown(entry.value ?? belief.values[0] ?? null, belief.from, entry.subject, entry.predicate, at)
        : [];
      if (later.length > 0) {
        return { standing: "backwards", when: later };
      }
      return { standing: held ? "knows" : "otherwise", when: learns };
    }
    const moments = [
      ...new Set(
        this.facts
          .filter((row) => row.subject === entry.subject && row.predicate === entry.predicate)
          .map((row) => row.at as string),
      ),
    ];
    const by = moments.filter((moment) => this.timeline.applies(moment, at) && this.holdsAt(entry, moment));
    if (by.length > 0 || this.holdsAt(entry, at)) {
      return { standing: "holds", when: by };
    }
    const later = moments.filter((moment) => this.timeline.applies(at, moment) && this.holdsAt(entry, moment));
    return later.length > 0
      ? { standing: "backwards", when: [...later].sort((a, b) => this.minds.storyPlace(a) - this.minds.storyPlace(b)) }
      : { standing: "unfounded", when: [] };
  }

  /** Each narrated value a slot takes over a different one that held before it. */
  changes(): { readonly row: ViewRow; readonly was: readonly (string | null)[] }[] {
    const narrated = speakingRows(this.facts).filter(
      (row) =>
        row.kind === "fact" &&
        row.retract === 0 &&
        row.value !== null &&
        isNarration(row.voice) &&
        !["moves", "many"].includes(this.kinds.get(row.predicate as string) ?? "changes"),
    );
    const seen = new Set<string>();
    return narrated.flatMap((row) => {
      const at = row.at as string;
      const key = slotKey(row.subject as string, row.predicate as string) + "\u0000" + at;
      if (seen.has(key)) {
        return [];
      }
      seen.add(key);
      const earlier = narrated
        .filter(
          (other) =>
            other.subject === row.subject &&
            other.predicate === row.predicate &&
            other.at !== at &&
            this.timeline.applies(other.at as string, at),
        )
        .map((other) => (other.until === at ? { ...other, until: null } : other));
      const was =
        earlier.length === 0
          ? null
          : holdingOf(this.timeline, at, earlier, this.kinds.get(row.predicate as string) ?? "changes");
      if (was === null || was.values.some((value) => value !== null && sameValue(value, row.value as string))) {
        return [];
      }
      return [{ row, was: was.values }];
    });
  }

  private paid(setup: ViewRow): boolean {
    const at = setup.at as string;
    const uses = (entry: Entry, moment: string) =>
      entry.subject === setup.subject &&
      entry.predicate === setup.predicate &&
      compatible(entry.value, setup.value) &&
      this.timeline.applies(at, moment);
    return (
      this.links.some(
        (link) =>
          link.because.some((entry) => uses(entry, link.at)) ||
          (link.subject === setup.subject &&
            link.predicate === setup.predicate &&
            this.timeline.standsAfter(link.at, at)),
      ) ||
      [...this.minds.scenes.values()].some(
        (scene) =>
          this.timeline.has(scene.at as string) &&
          reliancesOf(scene).some((reliance) => uses(reliance, scene.at as string)),
      )
    );
  }

  holes(): PlotHole[] {
    const hole = (
      kind: PlotKind,
      link: Link | null,
      fields: Partial<PlotHole> & Pick<PlotHole, "subject" | "predicate" | "at" | "value">,
    ): PlotHole => ({
      kind,
      entry: null,
      holds: [],
      when: [],
      note: link?.note ?? null,
      source: link?.source ?? null,
      breaks: link === null ? [] : this.breaks(link),
      ...fields,
    });
    const caused = new Set(this.links.map((link) => slotKey(link.subject, link.predicate) + "\u0000" + link.at));
    const uncaused = this.changes()
      .filter(({ row }) => !caused.has(slotKey(row.subject as string, row.predicate as string) + "\u0000" + row.at))
      .map(({ row, was }) =>
        hole("uncaused", null, {
          subject: row.subject as string,
          predicate: row.predicate as string,
          at: row.at as string,
          value: row.value,
          holds: was,
          source: row.source,
          breaks: this.restingOn(row.subject as string, row.predicate as string, row.value, row.at as string),
        }),
      );
    const linked = this.links.flatMap((link) => {
      const effect = {
        subject: link.subject,
        predicate: link.predicate,
        at: link.at,
        value: this.effectValue(link),
      };
      const truth = this.minds.truth(link.subject, link.predicate, link.at);
      const found: PlotHole[] = [];
      if (truth === null || !holdsValue(truth, link.value)) {
        found.push(hole("unstated", link, { ...effect, holds: truth?.values ?? [] }));
      }
      if (link.chance) {
        found.push(hole("chance", link, effect));
      }
      for (const entry of link.because) {
        const { standing, when } = this.standing(entry, link.at);
        if (standing !== "holds" && standing !== "knows") {
          const holds =
            entry.knower === null
              ? (this.minds.truth(entry.subject, entry.predicate, link.at)?.values ?? [])
              : (this.minds.acting(entry.knower, entry.subject, entry.predicate, link.at)?.values ?? []);
          found.push(hole(standing, link, { ...effect, entry, holds, when }));
        }
      }
      return found;
    });
    const unpaid = this.setups
      .filter((setup) => !this.paid(setup))
      .map((setup) =>
        hole("unpaid", null, {
          subject: setup.subject as string,
          predicate: setup.predicate as string,
          at: setup.at as string,
          value: setup.value,
          note: setup.note,
          source: setup.source,
        }),
      );
    return [...uncaused, ...linked, ...unpaid].sort(
      (a, b) =>
        this.minds.storyPlace(a.at) - this.minds.storyPlace(b.at) ||
        PLOT_KINDS.indexOf(a.kind) - PLOT_KINDS.indexOf(b.kind) ||
        byText(a.subject + "/" + a.predicate, b.subject + "/" + b.predicate),
    );
  }

  explain(link: Link, seen: ReadonlySet<Link> = new Set([link])): Explained {
    const parents = this.parents.get(link) ?? [];
    return {
      subject: link.subject,
      predicate: link.predicate,
      at: link.at,
      value: this.effectValue(link),
      chance: link.chance,
      note: link.note,
      source: link.source,
      because: link.because.map((entry, index) => {
        const parent = parents[index] ?? null;
        return {
          entry,
          ...this.standing(entry, link.at),
          cause: parent === null || seen.has(parent) ? null : this.explain(parent, new Set([...seen, parent])),
        };
      }),
    };
  }
}

const ENTRY_STANDING: Readonly<Record<EntryStanding, string>> = {
  holds: "holds by then",
  knows: "believed there",
  unfounded: "UNFOUNDED: canon never holds it by then",
  backwards: "BACKWARDS: it holds only later",
  unknown: "UNKNOWN: not known there",
  otherwise: "OTHERWISE: believed otherwise there",
};

function explainedLines(node: Explained, depth: number): string[] {
  const pad = "  ".repeat(depth);
  const head =
    node.subject +
    " " +
    node.predicate +
    (node.value === null ? "" : " = " + clipped(node.value)) +
    " at " +
    node.at +
    (node.chance ? ", by chance" : "") +
    (node.note === null ? "" : ": " + clipped(node.note));
  return [
    pad + head,
    ...node.because.flatMap((item) => [
      pad +
        "  because " +
        entryText(item.entry) +
        "  (" +
        ENTRY_STANDING[item.standing] +
        (item.when.length === 0 ? "" : ", " + item.when.join(", ")) +
        ")",
      ...(item.cause === null ? [] : explainedLines(item.cause, depth + 2)),
    ]),
  ];
}

function breaksText(breaks: readonly string[]): string {
  if (breaks.length === 0) {
    return "";
  }
  const shown = breaks.slice(0, 5).join("; ");
  return "; it leads to " + shown + (breaks.length > 5 ? " and " + (breaks.length - 5) + " more" : "");
}

export function plotLine(hole: PlotHole): string {
  const effect =
    hole.subject + " " + hole.predicate + (hole.value === null ? "" : " = " + clipped(hole.value)) + " at " + hole.at;
  const entry = hole.entry === null ? "" : entryText(hole.entry);
  const told = hole.source === null ? "" : " (told at " + hole.source + ")";
  const lines: Record<PlotKind, string> = {
    uncaused:
      effect +
      told +
      ": changes from " +
      listed(hole.holds) +
      ", and no cause is recorded" +
      (hole.breaks.length === 0 ? ", nor does any rest on it" : ""),
    unstated: effect + ": a cause explains it, but canon holds " + listed(hole.holds) + " there",
    unfounded: effect + ": caused by " + entry + ", which canon never holds by then",
    backwards: effect + ": caused by " + entry + ", which holds only later, from " + hole.when.join(", "),
    unknown:
      effect +
      ": caused by " +
      entry +
      ", which " +
      (hole.entry?.knower ?? "") +
      " cannot know there; " +
      learnsText(hole.when),
    otherwise:
      effect +
      ": caused by " +
      entry +
      ", but " +
      (hole.entry?.knower ?? "") +
      " believes " +
      listed(hole.holds) +
      " there",
    unpaid:
      effect.replace(" at " + hole.at, " planted at " + hole.at) +
      told +
      (hole.note === null ? "" : " (" + clipped(hole.note) + ")") +
      ": no later cause or action uses it",
    chance: effect + ": happens by chance",
  };
  return "[" + hole.kind + "] " + lines[hole.kind] + breaksText(hole.breaks);
}

export function answerPlot(call: ReaderCall<PlotInput>, worlds: Worlds): unknown {
  const { world } = call.arguments;
  const kinds = call.arguments.kind ?? [];
  const causes = new Causes(worlds.view(world, null));
  const holes = causes.holes().filter((hole) => kinds.length === 0 || kinds.includes(hole.kind));
  const counts = Object.fromEntries(
    PLOT_KINDS.map((kind) => [kind, holes.filter((hole) => hole.kind === kind).length]),
  ) as Record<PlotKind, number>;
  const bearing = holes.filter((hole) => hole.kind === "uncaused" && hole.breaks.length > 0).length;
  const tally = PLOT_KINDS.filter((kind) => counts[kind as PlotKind] > 0)
    .map((kind) => counts[kind as PlotKind] + " " + kind)
    .join(", ");
  const head =
    holes.length === 0
      ? "No plot hole through causes in " + world + (causes.recorded() ? "." : ", which records no cause or setup yet.")
      : holes.length + " plot hole(s) through causes in " + world + ": " + tally;
  const notes = [
    ...(counts.uncaused > 0
      ? [
          "uncaused means no cause is recorded: record one with cause, or --chance; a predicate that changes " +
            "freely, as where someone is, needs none once declared with predicate --kind moves. " +
            bearing +
            " of " +
            counts.uncaused +
            " have effects resting on them",
        ]
      : []),
    ...(causes.recorded() ? [] : ["Record why facts come to hold with cause, and what the telling plants with setup."]),
  ];
  return {
    kind: "answer",
    text: [head, ...holes.map(plotLine), ...notes].join("\n"),
    data: { world, counts, holes },
  };
}

/** A question to the telling whose answer, a verbatim quote, lands through `operation`. */
interface Probe {
  readonly source: string;
  readonly kind: string;
  readonly flag: string;
  readonly question: string;
  readonly operation: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly fill: readonly string[];
  readonly may: readonly string[];
}

const QUOTE = " Quote the words verbatim; if the text does not, answer nothing.";

function slotText(subject: string, predicate: string, value: string | null): string {
  return subject + " " + predicate + (value === null ? "" : " = " + value);
}

export function entryString(entry: Entry): string {
  return (
    (entry.knower === null ? "" : entry.knower + ":") +
    entry.subject +
    "/" +
    entry.predicate +
    (entry.value === null ? "" : "=" + entry.value)
  );
}

function withValue(input: Record<string, unknown>, value: string | null): Record<string, unknown> {
  return value === null ? input : { ...input, value };
}

function probesOf(world: string, rows: readonly ViewRow[], id: ReturnType<typeof ids>): Probe[] {
  const causes = new Causes(rows);
  const minds = causes.minds;
  const knowing = (
    source: string,
    kind: string,
    flag: string,
    knower: string,
    subject: string,
    predicate: string,
    value: string | null,
    at: string,
  ): Probe => ({
    source,
    kind,
    flag,
    question:
      "How does " +
      knower +
      " come to know " +
      slotText(subject, predicate, value) +
      " by " +
      at +
      ": does the text show them told it, seeing it, or knowing it from before the story? A passage where " +
      knower +
      " acts on it or says it shows only that they believe it, and is no answer." +
      QUOTE,
    operation: id.learnVerb,
    input: withValue({ world, knower, subject, predicate, at }, value),
    fill: ["readFrom"],
    may: ["at", "from"],
  });
  const stating = (source: string, kind: string, flag: string, entry: Entry, at: string): Probe => ({
    source,
    kind,
    flag,
    question:
      "Does the text state " + slotText(entry.subject, entry.predicate, entry.value) + " by " + at + "?" + QUOTE,
    operation: id.factVerb,
    input: withValue({ world, subject: entry.subject, predicate: entry.predicate, at }, entry.value),
    fill: entry.value === null ? ["value", "readFrom"] : ["readFrom"],
    may: ["at"],
  });
  const fromPlot = causes.holes().flatMap((hole): Probe[] => {
    const flag = plotLine(hole);
    const effect = slotText(hole.subject, hole.predicate, hole.value);
    const entry = hole.entry;
    if (hole.kind === "uncaused") {
      return [
        {
          source: "plot",
          kind: hole.kind,
          flag,
          question:
            "At " +
            hole.at +
            ", " +
            effect +
            " (it was " +
            listed(hole.holds) +
            "). Does the text say or plainly show what brings this change about? The occasion on which the " +
            "new value first shows is not its cause. Name each cause as subject/predicate=value, or " +
            "knower:subject/predicate=value for a character acting on a belief, or mark it chance only " +
            "where the text makes it a coincidence." +
            QUOTE,
          operation: id.causeVerb,
          input: withValue({ world, subject: hole.subject, predicate: hole.predicate, at: hole.at }, hole.value),
          fill: ["because", "readFrom"],
          may: ["chance", "note"],
        },
      ];
    }
    if ((hole.kind === "unfounded" || hole.kind === "backwards") && entry !== null) {
      return [stating("plot", hole.kind, flag, entry, hole.at)];
    }
    if ((hole.kind === "unknown" || hole.kind === "otherwise") && entry?.knower != null) {
      const { knower, subject, predicate, value } = entry;
      return [knowing("plot", hole.kind, flag, knower, subject, predicate, value, hole.at)];
    }
    if (hole.kind === "unpaid") {
      return [
        {
          source: "plot",
          kind: hole.kind,
          flag,
          question:
            effect +
            " is planted at " +
            hole.at +
            ". Does a later passage use it, so that something happens because of it?" +
            " Name what happens as a fact of the world and the moment it comes to hold." +
            QUOTE,
          operation: id.causeVerb,
          input: {
            world,
            because: [
              entryString({ knower: null, subject: hole.subject, predicate: hole.predicate, value: hole.value }),
            ],
          },
          fill: ["subject", "predicate", "at", "readFrom"],
          may: ["value", "note"],
        },
      ];
    }
    return [];
  });
  const told = (hole: Hole): string | null =>
    minds.learnings.find(
      (row) =>
        row.knower === hole.knower &&
        row.subject === hole.subject &&
        row.predicate === hole.predicate &&
        row.at === hole.at &&
        row.teller === hole.teller,
    )?.value ?? null;
  const fromHoles = holesOf(rows, world).flatMap((hole): Probe[] => {
    const flag = holeLine(hole);
    if (hole.kind === "unknown" || hole.kind === "otherwise") {
      const { knower, subject, predicate, acts, at } = hole;
      return [knowing("holes", hole.kind, flag, knower, subject, predicate, acts, at)];
    }
    if ((hole.kind === "teller" || hole.kind === "unsourced") && hole.teller !== null) {
      const value = told(hole);
      return [knowing("holes", hole.kind, flag, hole.teller, hole.subject, hole.predicate, value, hole.at)];
    }
    if (hole.kind === "foreknown") {
      return [];
    }
    const entry = { knower: null, subject: hole.subject, predicate: hole.predicate, value: null };
    return [stating("holes", hole.kind, flag, entry, hole.at)];
  });
  const seen = new Set<string>();
  return [...fromPlot, ...fromHoles].filter((probe) => {
    const key = probe.operation + JSON.stringify(probe.input);
    return !seen.has(key) && seen.add(key) !== undefined;
  });
}

function probeLine(probe: Probe): string {
  const verb = probe.operation.slice(probe.operation.lastIndexOf("/") + 1);
  return (
    "[" +
    probe.source +
    ":" +
    probe.kind +
    "] " +
    probe.question +
    "\n  answered: " +
    verb +
    " " +
    JSON.stringify(probe.input) +
    " with " +
    probe.fill.join(", ") +
    (probe.may.length === 0 ? "" : ", and " + probe.may.join(", ") + " where the text gives them")
  );
}

export function answerProbes(call: ReaderCall<ProbesInput>, worlds: Worlds, id: ReturnType<typeof ids>): unknown {
  const { world } = call.arguments;
  const from = call.arguments.from ?? [];
  const probes = probesOf(world, worlds.view(world, null), id).filter(
    (probe) => from.length === 0 || from.includes(probe.source),
  );
  const head =
    probes.length === 0
      ? "No flag of " + world + " that a missing record could explain."
      : probes.length +
        " probe(s) for " +
        world +
        ": each flag may mean only that nothing was recorded. Put each question alone to a reader of the " +
        "text who has not seen the flags; land an answer through its operation with --read-from on the quote, " +
        "which refuses a misquote, land nothing where the text is silent, then run plot and holes again.";
  return { kind: "answer", text: [head, ...probes.map(probeLine)].join("\n"), data: { world, probes } };
}

export function answerWhy(call: ReaderCall<WhyInput>, worlds: Worlds): unknown {
  const { world, subject, predicate, at } = call.arguments;
  const causes = new Causes(worlds.view(world, null));
  const timeline = causes.minds.timeline;
  if (at !== undefined) {
    knownMoment(timeline, world, at);
  }
  const slot = causes.links.filter((link) => link.subject === subject && link.predicate === predicate);
  const latest = slot.reduce<Link | null>(
    (found, link) =>
      found === null || causes.minds.storyPlace(link.at) >= causes.minds.storyPlace(found.at) ? link : found,
    null,
  );
  const held = at === undefined ? [] : (causes.minds.truth(subject, predicate, at)?.values ?? []);
  const value = held.length === 1 ? (held[0] as string | null) : null;
  const link = at === undefined ? latest : causes.causeOf(subject, predicate, value, at, null);
  if (link === null) {
    const changes = causes
      .changes()
      .filter(({ row }) => row.subject === subject && row.predicate === predicate)
      .map(({ row }) => row.at as string);
    const text =
      "No recorded cause for " +
      subject +
      " " +
      predicate +
      (at === undefined ? "" : " at or before " + at) +
      (changes.length > 0 ? "; it changes at " + changes.join(", ") : "") +
      ": record one with cause --subject " +
      subject +
      " --predicate " +
      predicate +
      " --at <moment> --because <subject/predicate>";
    return { kind: "answer", text, data: { world, subject, predicate, at: at ?? null, cause: null, leads: [] } };
  }
  const explained = causes.explain(link);
  const leads = causes.breaks(link);
  return {
    kind: "answer",
    text: [
      ...explainedLines(explained, 0),
      leads.length === 0 ? "It leads to nothing recorded." : "It leads to: " + leads.join("; "),
    ].join("\n"),
    data: { world, subject, predicate, at: at ?? null, cause: explained, leads },
  };
}
