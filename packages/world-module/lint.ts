import { Causes, compatible, linkOf, plotLine } from "./causes.ts";
import { refusal } from "./errors.ts";
import { type Belief, holeLine, listed, Minds } from "./minds.ts";
import { byText, isFact, latestBy, latestByName, type ReaderCall, type ViewRow } from "./rows.ts";
import { LINT_KINDS } from "./schemas.ts";
import { holesOf } from "./stave.ts";
import { contractTerms, type Entry, entryOf, reliancesOf, slotKey, splitSlot } from "./vocabulary.ts";
import { clipped, holdsValue } from "./words.ts";
import { comparePosition, overrideKey, readsOf, speakingRows, statesOf, type Worlds } from "./worlds.ts";

export function beliefText(belief: Belief): string {
  return belief.values.map((value) => (value === null ? "(set)" : clipped(value))).join(" | ");
}

/** What a telling puts before the reader: a fact, a plant, a learning shown, or a cause given. */
type CueKind = "fact" | "setup" | "learn" | "cause";

/** One record the telling states, with the keys a later scene can lean on it by. */
interface Cue {
  readonly kind: CueKind;
  readonly keys: readonly string[];
  readonly text: string;
  readonly scene: string | null;
  readonly position: string | null;
  readonly source: string | null;
  readonly record: string;
  readonly value: string | null;
}

/** Something a scene needs the reader to hold already: a slot, or a character knowing one. */
interface Lean {
  readonly key: string;
  readonly text: string;
  readonly via: "reads" | "relies" | "because";
}

/** A scene as the book holds it: where it stands, what it tells, what it leans on. */
interface Staged {
  readonly name: string;
  readonly at: string;
  readonly order: string | null;
  readonly pov: string | null;
  readonly tells: readonly Cue[];
  readonly leans: readonly Lean[];
  readonly touches: readonly string[];
}

/** A plant on the page: the setup's slot, and where the telling plants it. */
interface Plant {
  readonly cue: Cue;
  readonly subject: string;
  readonly predicate: string;
  readonly value: string | null;
}

type LintKind = "unprepared" | "unfired" | "idle" | "quiet" | "dropped" | "pov" | "empty";

/** One countable thing about the telling a writer wants seen on every save. */
export interface Finding {
  readonly kind: LintKind;
  readonly key: string;
  readonly scene: string | null;
  readonly subject: string | null;
  readonly span: number | null;
  readonly text: string;
  readonly source?: string;
}

function knowKey(knower: string, subject: string, predicate: string): string {
  return knower + ":" + slotKey(subject, predicate);
}

function cueSlot(row: ViewRow): string {
  const value = row.value ?? row.amount;
  return row.subject + " " + row.predicate + (value === null ? "" : " = " + clipped(value));
}

function leansOfEntry(entry: Entry, via: Lean["via"]): Lean[] {
  const slot: Lean = { key: slotKey(entry.subject, entry.predicate), text: entry.subject + " " + entry.predicate, via };
  return entry.knower === null || entry.knower === entry.subject
    ? [slot]
    : [
        slot,
        {
          key: knowKey(entry.knower, entry.subject, entry.predicate),
          text: entry.knower + " knowing " + entry.subject + " " + entry.predicate,
          via,
        },
      ];
}

/** The book as a build: each scene in telling order, what it tells and what it leans on. */
export class Manuscript {
  readonly scenes: readonly Staged[];
  readonly placed: readonly Staged[];
  readonly cues: readonly Cue[];
  /** What planned scenes end with, told from each scene's place in the telling. */
  readonly promised: readonly Cue[];
  readonly plants: readonly Plant[];
  readonly knowers: ReadonlySet<string>;
  readonly minds: Minds;
  private readonly sceneRows: ReadonlyMap<string, ViewRow>;
  private readonly ordered: readonly ViewRow[];
  private readonly causes: readonly ViewRow[];
  private readonly explained: readonly ViewRow[];

  constructor(rows: readonly ViewRow[]) {
    this.minds = new Minds(rows);
    this.sceneRows = latestByName(rows, "scene");
    this.ordered = [...this.sceneRows.values()].sort(
      (a, b) => comparePosition(a.told, b.told) || byText(a.name, b.name),
    );
    const cue = (row: ViewRow, kind: CueKind, keys: readonly string[], text: string): Cue => ({
      kind,
      keys,
      text,
      scene: this.owner(row.source),
      position: this.position(row.source),
      source: row.source,
      record: row.record,
      value: kind === "cause" ? null : (row.value ?? row.amount),
    });
    const sourced = (row: ViewRow) => row.source !== null && row.retract !== 1;
    const facts = rows
      .filter((row) => isFact(row) && sourced(row))
      .map((row) => cue(row, "fact", [slotKey(row.subject as string, row.predicate as string)], cueSlot(row)));
    const setups = [...latestBy(rows, "setup", overrideKey).values()].filter(sourced);
    this.plants = setups.map((row) => ({
      cue: cue(
        row,
        "setup",
        [slotKey(row.subject as string, row.predicate as string)],
        cueSlot(row) + (row.note === null ? "" : " (" + clipped(row.note) + ")"),
      ),
      subject: row.subject as string,
      predicate: row.predicate as string,
      value: row.value,
    }));
    const learns = speakingRows(rows.filter((row) => row.kind === "learn"))
      .filter((row) => row.retract === 0 && sourced(row))
      .map((row) => {
        const slot = slotKey(row.subject as string, row.predicate as string);
        const known = knowKey(row.knower as string, row.subject as string, row.predicate as string);
        return cue(row, "learn", row.value === null ? [known] : [known, slot], row.knower + " learns " + cueSlot(row));
      });
    this.causes = [...latestBy(rows, "cause", overrideKey).values()].filter(sourced);
    const caused = this.causes.map((row) =>
      cue(row, "cause", ["why:" + slotKey(row.subject as string, row.predicate as string)], "why " + cueSlot(row)),
    );
    this.promised = this.ordered.flatMap((row) =>
      contractTerms(row).after.flatMap((raw): Cue[] => {
        const entry = entryOf(raw);
        return entry === null || entry.knower !== null
          ? []
          : [
              {
                kind: "fact",
                keys: [slotKey(entry.subject, entry.predicate)],
                text: entry.subject + " " + entry.predicate + (entry.value === null ? "" : " " + clipped(entry.value)),
                scene: row.name as string,
                position: row.told,
                source: row.source,
                record: row.record,
                value: entry.value,
              },
            ];
      }),
    );
    this.explained = [...latestBy(rows, "cause", overrideKey).values()].filter((row) => row.retract !== 1);
    this.cues = [...facts, ...this.plants.map((plant) => plant.cue), ...learns, ...caused, ...this.promised];
    this.scenes = this.ordered.map((row) => this.staged(row));
    this.placed = this.scenes.filter((scene) => scene.order !== null);
    this.knowers = new Set([
      ...rows.filter((row) => row.kind === "learn").map((row) => row.knower as string),
      ...this.scenes.flatMap((scene) => [
        ...(scene.pov === null ? [] : [scene.pov]),
        ...reliancesOf(this.sceneRows.get(scene.name) as ViewRow).map((reliance) => reliance.knower),
      ]),
    ]);
  }

  has(name: string): boolean {
    return this.sceneRows.has(name);
  }

  /** The scene a telling belongs to: the one it names, or the last placed at or before it. */
  owner(source: string | null): string | null {
    if (source === null) {
      return null;
    }
    if (source.startsWith("scene:")) {
      return source.slice(6);
    }
    let found: string | null = null;
    for (const scene of this.ordered) {
      if (scene.told !== null && comparePosition(scene.told, source) <= 0) {
        found = scene.name as string;
      }
    }
    return this.ordered.find((scene) => scene.told === source)?.name ?? found;
  }

  private position(source: string | null): string | null {
    if (source === null) {
      return null;
    }
    return source.startsWith("scene:") ? (this.sceneRows.get(source.slice(6))?.told ?? null) : source;
  }

  private staged(row: ViewRow): Staged {
    const name = row.name as string;
    const tells = this.cues.filter((cue) => cue.scene === name);
    const reads = readsOf(row);
    const told = this.causes.filter((cause) => this.owner(cause.source) === name);
    const leans = [
      ...reads.flatMap((key) => {
        const entry = key.includes("/") ? entryOf(key) : null;
        return entry === null ? [] : leansOfEntry(entry, "reads");
      }),
      ...reliancesOf(row).flatMap((reliance) => leansOfEntry(reliance, "relies")),
      ...told.flatMap((cause) => linkOf(cause).because.flatMap((entry) => leansOfEntry(entry, "because"))),
      ...contractTerms(row).after.flatMap((raw) => {
        const entry = entryOf(raw);
        return entry === null || entry.knower !== null
          ? []
          : this.explained
              .filter((cause) => cause.subject === entry.subject && cause.predicate === entry.predicate)
              .flatMap((cause) => linkOf(cause).because.flatMap((each) => leansOfEntry(each, "because")));
      }),
    ];
    const unique = [...new Map(leans.map((lean) => [lean.key, lean])).values()];
    const stated = statesOf(row).map((claim) => claim.subject);
    const touches = new Set([
      ...reads.map((key) => (key.includes("/") ? splitSlot(key)[0] : key)),
      ...unique.map((lean) => splitSlot(lean.key.slice(lean.key.indexOf(":") + 1))[0]),
      ...unique.flatMap((lean) => (lean.key.includes(":") ? [lean.key.slice(0, lean.key.indexOf(":"))] : [])),
      ...tells.flatMap((cue) => cue.keys.map((key) => splitSlot(key.slice(key.indexOf(":") + 1))[0])),
      ...tells.flatMap((cue) =>
        cue.kind === "learn" ? [cue.keys[0]?.slice(0, cue.keys[0].indexOf(":")) as string] : [],
      ),
      ...stated,
      ...(row.voice === null ? [] : [row.voice]),
    ]);
    return {
      name,
      at: row.at as string,
      order: row.told,
      pov: row.voice,
      tells,
      leans: unique,
      touches: [...touches].sort(),
    };
  }

  /** The earliest placed telling of a key, of that value where one is given. */
  firstTold(key: string, value?: string | null): Cue | null {
    let first: Cue | null = null;
    for (const cue of this.cues) {
      if (
        cue.position !== null &&
        cue.keys.includes(key) &&
        (value === undefined || cue.value === value) &&
        (first === null || comparePosition(cue.position, first.position) < 0)
      ) {
        first = cue;
      }
    }
    return first;
  }

  /** The last placed telling of a key at or before a position. */
  lastTold(key: string, through: string): Cue | null {
    let last: Cue | null = null;
    for (const cue of this.cues) {
      if (
        cue.position !== null &&
        cue.keys.includes(key) &&
        comparePosition(cue.position, through) <= 0 &&
        (last === null || comparePosition(cue.position, last.position) >= 0)
      ) {
        last = cue;
      }
    }
    return last;
  }

  /** The first scene after a plant that uses it: a cause from it, an act on it, or a reveal. */
  payoff(plant: Plant): Staged | null {
    const planted = plant.cue.position as string;
    const uses = (entry: Entry) =>
      entry.subject === plant.subject && entry.predicate === plant.predicate && compatible(entry.value, plant.value);
    const key = slotKey(plant.subject, plant.predicate);
    return (
      this.placed.find((scene) => {
        if (comparePosition(scene.order, planted) <= 0) {
          return false;
        }
        const row = this.sceneRows.get(scene.name) as ViewRow;
        const told = this.causes.filter((cause) => this.owner(cause.source) === scene.name).map(linkOf);
        return (
          told.some((link) => link.because.some(uses) || slotKey(link.subject, link.predicate) === key) ||
          reliancesOf(row).some(uses) ||
          scene.tells.some((cue) => cue.kind === "learn" && cue.keys.includes(key))
        );
      }) ?? null
    );
  }
}

export function stagedName(scene: Staged): string {
  return scene.name + (scene.order === null ? "" : " (" + scene.order + ")");
}

export function cueWhere(cue: Cue): string {
  return cue.scene === null ? "at " + cue.position : cue.scene + " (" + cue.position + ")";
}

export function cueIn(cue: Cue): string {
  return cue.scene === null ? cueWhere(cue) : "in " + cueWhere(cue);
}

export function lintOf(book: Manuscript, gap: number): Finding[] {
  const placed = book.placed;
  const index = new Map(placed.map((scene, at) => [scene.name, at]));
  const leaning = placed.flatMap((scene) => {
    const open = scene.leans.filter((lean) => {
      const first = book.firstTold(lean.key);
      return first === null || comparePosition(first.position, scene.order) > 0;
    });
    const knowing = new Set(open.filter((lean) => lean.key.includes(":")).map((lean) => lean.key.split(":")[1]));
    const missing = open
      .filter((lean) => !knowing.has(lean.key))
      .map((lean): Finding => {
        const first = book.firstTold(lean.key);
        return {
          kind: "unprepared",
          key: "unprepared " + scene.name + " " + lean.key,
          scene: scene.name,
          subject: splitSlot(lean.key.slice(lean.key.indexOf(":") + 1))[0],
          span: null,
          text:
            stagedName(scene) +
            " leans on " +
            lean.text +
            " (" +
            lean.via +
            "), which the reader is " +
            (first === null ? "never told" : "first told " + cueIn(first)),
        };
      });
    const outdated = scene.leans.flatMap((lean): Finding[] => {
      if (open.includes(lean) || lean.key.includes(":")) {
        return [];
      }
      const [subject, predicate] = splitSlot(lean.key);
      const last = book.lastTold(lean.key, scene.order as string);
      const holds = book.minds.truth(subject, predicate, scene.at);
      if (last === null || last.value === null || holds === null || holdsValue(holds, last.value)) {
        return [];
      }
      return [
        {
          kind: "unprepared",
          key: "unprepared " + scene.name + " " + lean.key,
          scene: scene.name,
          subject,
          span: null,
          text:
            stagedName(scene) +
            " leans on " +
            lean.text +
            " (" +
            lean.via +
            "), which holds " +
            listed(holds.values) +
            " there, but the reader last heard " +
            clipped(last.value) +
            " " +
            cueIn(last),
        },
      ];
    });
    return [...missing, ...outdated];
  });
  const planted = book.plants.filter((plant) => plant.cue.position !== null);
  const setups = planted.flatMap((plant): Finding[] => {
    const paid = book.payoff(plant);
    const where = plant.cue.text + ", planted " + cueIn(plant.cue);
    const key = slotKey(plant.subject, plant.predicate);
    const origin = plant.cue.source === null ? {} : { source: plant.cue.source };
    if (paid === null) {
      return [
        {
          kind: "unfired",
          key: "unfired " + key,
          scene: plant.cue.scene,
          subject: plant.subject,
          span: null,
          text: where + ", is never paid off on the page",
          ...origin,
        },
      ];
    }
    const from = placed.filter((scene) => comparePosition(scene.order, plant.cue.position) <= 0).length - 1;
    const span = (index.get(paid.name) as number) - from;
    return span > gap
      ? [
          {
            kind: "idle",
            key: "idle " + key,
            scene: plant.cue.scene,
            subject: plant.subject,
            span,
            text: where + ", waits " + span + " scenes to pay off in " + stagedName(paid),
            ...origin,
          },
        ]
      : [];
  });
  const waiting = new Set(setups.map((item) => item.subject));
  const subjects = [...new Set(placed.flatMap((scene) => scene.touches))].filter((name) => !waiting.has(name)).sort();
  const presence = subjects.flatMap((subject): Finding[] => {
    const seen = placed.flatMap((scene, at) => (scene.touches.includes(subject) ? [at] : []));
    if (seen.length < 2) {
      return [];
    }
    const label = subject + (book.knowers.has(subject) ? " (a character)" : "");
    let widest = 0;
    let after = 0;
    for (let at = 1; at < seen.length; at++) {
      const absent = (seen[at] as number) - (seen[at - 1] as number) - 1;
      if (absent > widest) {
        widest = absent;
        after = at - 1;
      }
    }
    const last = seen[seen.length - 1] as number;
    const left = placed.length - 1 - last;
    return [
      ...(widest > gap
        ? [
            {
              kind: "quiet" as const,
              key: "quiet " + subject,
              scene: (placed[seen[after + 1] as number] as Staged).name,
              subject,
              span: widest,
              text:
                label +
                " goes untouched for " +
                widest +
                " scenes, between " +
                stagedName(placed[seen[after] as number] as Staged) +
                " and " +
                stagedName(placed[seen[after + 1] as number] as Staged),
            },
          ]
        : []),
      ...(left > gap
        ? [
            {
              kind: "dropped" as const,
              key: "dropped " + subject,
              scene: (placed[last] as Staged).name,
              subject,
              span: left,
              text:
                label + " last appears in " + stagedName(placed[last] as Staged) + ", with " + left + " scenes to go",
            },
          ]
        : []),
    ];
  });
  const told = placed.filter((scene) => scene.pov !== null);
  const povs = [...new Set(told.map((scene) => scene.pov as string))].sort();
  const pov =
    povs.length < 2
      ? []
      : povs.flatMap((name): Finding[] => {
          let run = 0;
          let longest = 0;
          let ends = 0;
          placed.forEach((scene, at) => {
            run = scene.pov === name ? run + 1 : 0;
            if (run > longest) {
              longest = run;
              ends = at;
            }
          });
          const share = told.filter((scene) => scene.pov === name).length;
          return [
            ...(longest > gap
              ? [
                  {
                    kind: "pov" as const,
                    key: "pov run " + name,
                    scene: null,
                    subject: name,
                    span: longest,
                    text:
                      name +
                      " tells " +
                      longest +
                      " scenes in a row, " +
                      stagedName(placed[ends - longest + 1] as Staged) +
                      " to " +
                      stagedName(placed[ends] as Staged),
                  },
                ]
              : []),
            ...(share * 3 > told.length * 2
              ? [
                  {
                    kind: "pov" as const,
                    key: "pov share " + name,
                    scene: null,
                    subject: name,
                    span: share,
                    text: name + " tells " + share + " of the " + told.length + " scenes with a point of view",
                  },
                ]
              : []),
          ];
        });
  const empty =
    book.cues.length === 0
      ? []
      : placed.flatMap((scene): Finding[] => {
          if (scene.tells.length === 0) {
            return [
              {
                kind: "empty",
                key: "empty " + scene.name,
                scene: scene.name,
                subject: null,
                span: null,
                text: stagedName(scene) + " tells the reader nothing on record",
              },
            ];
          }
          const fresh = scene.tells.some(
            (cue) =>
              !book.cues.some(
                (other) =>
                  other.text === cue.text &&
                  other.position !== null &&
                  comparePosition(other.position, scene.order) < 0,
              ),
          );
          return fresh
            ? []
            : [
                {
                  kind: "empty",
                  key: "empty " + scene.name,
                  scene: scene.name,
                  subject: null,
                  span: null,
                  text:
                    stagedName(scene) +
                    " tells nothing new: each of its " +
                    scene.tells.length +
                    " telling(s) comes earlier",
                },
              ];
        });
  return [...leaning, ...setups, ...presence, ...pov, ...empty];
}

export function gapOfBook(book: Manuscript, asked: number | undefined): number {
  return asked ?? Math.max(3, Math.ceil(book.placed.length / 5));
}

function lintText(world: string, book: Manuscript, gap: number, findings: readonly Finding[]): string[] {
  const counts = LINT_KINDS.map((kind) => [kind, findings.filter((item) => item.kind === kind).length] as const)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => count + " " + kind)
    .join(", ");
  const head =
    findings.length === 0
      ? "Nothing to flag in the telling of " +
        world +
        " over " +
        book.placed.length +
        " scene(s), at a gap of " +
        gap +
        "."
      : findings.length +
        " finding(s) in the telling of " +
        world +
        " over " +
        book.placed.length +
        " scene(s), at a gap of " +
        gap +
        ": " +
        counts;
  const unplaced = book.scenes.length - book.placed.length;
  return [
    head,
    ...findings.map((item) => "[" + item.kind + "] " + item.text),
    ...(unplaced > 0 ? [unplaced + " scene(s) have no --order and stand outside the telling."] : []),
    ...(book.cues.length === 0
      ? [
          "No record names where the telling states it: land facts, learns, causes and setups with --source scene:<name>.",
        ]
      : []),
  ];
}

interface CutInput {
  readonly world: string;
  readonly scene: readonly string[];
  readonly gap?: number;
}

interface MoveInput {
  readonly world: string;
  readonly scene: string;
  readonly to: string;
  readonly gap?: number;
}

interface LintInput {
  readonly world: string;
  readonly kind?: readonly string[];
  readonly gap?: number;
}

/** A telling the cut takes with it: what it put before the reader, and who leaned on that. */
interface Lost {
  readonly cue: Cue;
  readonly keys: readonly string[];
  readonly leanedBy: readonly string[];
}

/** A telling the cut leaves for later: the reader still meets it, further on. */
interface Deferred {
  readonly cue: Cue;
  readonly key: string;
  readonly next: Cue;
}

function knownScenes(book: Manuscript, world: string, names: readonly string[]): void {
  const unknown = names.filter((name) => !book.has(name));
  if (names.length === 0 || unknown.length > 0) {
    refusal(
      names.length === 0
        ? "name the scene to cut with --scene"
        : unknown.join(", ") +
            " is no scene of world " +
            world +
            "; its scenes: " +
            book.scenes.map((scene) => scene.name).join(", "),
      { world, scene: names },
    );
  }
}

/** Every finding after an edit that was not there before, and every one the edit clears. */
function lintDiff(before: readonly Finding[], after: readonly Finding[]): { added: Finding[]; cleared: Finding[] } {
  const was = new Set(before.map((item) => item.key));
  const now = new Set(after.map((item) => item.key));
  return {
    added: after.filter((item) => !was.has(item.key)),
    cleared: before.filter((item) => !now.has(item.key)),
  };
}

/** Story holes of a world as lines: knowledge holes, then plot holes through causes. */
function storyHoles(rows: readonly ViewRow[], world: string): string[] {
  return [
    ...holesOf(rows, world).map((hole) => "[" + hole.kind + "] " + holeLine(hole)),
    ...new Causes(rows).holes().map(plotLine),
  ];
}

export function answerCut(call: ReaderCall<CutInput>, worlds: Worlds): unknown {
  const { world } = call.arguments;
  const rows = worlds.view(world, null);
  const book = new Manuscript(rows);
  const cut = new Set(call.arguments.scene);
  knownScenes(book, world, [...cut]);
  const gap = gapOfBook(book, call.arguments.gap);
  const owned = (row: ViewRow) => row.kind !== "scene" && cut.has(book.owner(row.source) ?? "");
  const kept = rows.filter((row) => !(row.kind === "scene" && cut.has(row.name as string)));
  const untold = kept.map((row) => (owned(row) ? { ...row, source: null } : row));
  const after = new Manuscript(untold);
  const ownCues = book.cues.filter((cue) => cue.scene !== null && cut.has(cue.scene));
  const elsewhere = (key: string, value: string | null) =>
    book.cues.filter(
      (cue) =>
        cue.keys.includes(key) &&
        cue.value === value &&
        cue.position !== null &&
        !(cue.scene !== null && cut.has(cue.scene)),
    );
  const page = lintDiff(lintOf(book, gap), lintOf(after, gap));
  const added = page.added;
  const leaning = (key: string) =>
    after.placed
      .filter((scene) => added.some((item) => item.key === "unprepared " + scene.name + " " + key))
      .map(stagedName);
  const gone = new Set<string>();
  const lost: Lost[] = ownCues.flatMap((cue) => {
    const keys = cue.keys.filter((key) => !gone.has(key) && elsewhere(key, cue.value).length === 0);
    for (const key of keys) {
      gone.add(key);
    }
    return keys.length === 0 ? [] : [{ cue, keys, leanedBy: [...new Set(keys.flatMap(leaning))] }];
  });
  const deferred: Deferred[] = ownCues.flatMap((cue) =>
    cue.keys.flatMap((key): Deferred[] => {
      const next = after.firstTold(key, cue.value);
      return next !== null && cue.position !== null && comparePosition(next.position, cue.position) > 0
        ? [{ cue, key, next }]
        : [];
    }),
  );
  const was = storyHoles(rows, world);
  const story = storyHoles(
    kept.filter((row) => !owned(row)),
    world,
  ).filter((line) => !was.includes(line));
  const names = [...cut].join(", ");
  const leaned = [...new Set(lost.flatMap((item) => item.leanedBy))];
  const head =
    lost.length + added.length + story.length === 0
      ? "Cutting " + names + " costs nothing on record: what it tells is told elsewhere first, and no finding appears."
      : "Cutting " +
        names +
        " loses " +
        lost.length +
        " telling(s) found nowhere else" +
        (leaned.length > 0 ? ", which " + leaned.length + " scene(s) lean on" : "") +
        "; " +
        added.length +
        " new finding(s) on the page; " +
        story.length +
        " new story hole(s) if its events go too.";
  const text = [
    head,
    ...(lost.length > 0 ? ["Told only there:"] : []),
    ...lost.map(
      (item) =>
        "  " +
        item.cue.text +
        (item.leanedBy.length === 0 ? ", which no scene leans on" : ": leaned on by " + item.leanedBy.join(", ")),
    ),
    ...(deferred.length > 0 ? ["Told again only later:"] : []),
    ...deferred.map((item) => "  " + item.cue.text + ": the reader next meets it " + cueIn(item.next)),
    ...(added.length > 0 ? ["New on the page:"] : []),
    ...added.map((item) => "  [" + item.kind + "] " + item.text),
    ...(story.length > 0 ? ["New in the story, if what happens there happens nowhere:"] : []),
    ...story.map((line) => "  " + line),
  ];
  return {
    kind: "answer",
    text: text.join("\n"),
    data: { world, cut: [...cut], gap, lost, deferred, added, cleared: page.cleared, story },
  };
}

export function answerMove(call: ReaderCall<MoveInput>, worlds: Worlds): unknown {
  const { world, scene, to } = call.arguments;
  const rows = worlds.view(world, null);
  const book = new Manuscript(rows);
  knownScenes(book, world, [scene]);
  const gap = gapOfBook(book, call.arguments.gap);
  const moved = rows.map((row) => (row.kind === "scene" && row.name === scene ? { ...row, told: to } : row));
  const after = new Manuscript(moved);
  const { added, cleared } = lintDiff(lintOf(book, gap), lintOf(after, gap));
  const from = book.scenes.find((staged) => staged.name === scene)?.order ?? null;
  const head =
    added.length + cleared.length === 0
      ? "Moving " + scene + " from " + (from ?? "outside the telling") + " to " + to + " changes nothing on record."
      : "Moving " +
        scene +
        " from " +
        (from ?? "outside the telling") +
        " to " +
        to +
        ": " +
        added.length +
        " new finding(s), " +
        cleared.length +
        " cleared.";
  const text = [
    head,
    ...(added.length > 0 ? ["New:"] : []),
    ...added.map((item) => "  [" + item.kind + "] " + item.text),
    ...(cleared.length > 0 ? ["Cleared:"] : []),
    ...cleared.map((item) => "  [" + item.kind + "] " + item.text),
  ];
  return { kind: "answer", text: text.join("\n"), data: { world, scene, from, to, gap, added, cleared } };
}

export function answerLint(call: ReaderCall<LintInput>, worlds: Worlds): unknown {
  const { world } = call.arguments;
  const kinds = call.arguments.kind ?? [];
  const book = new Manuscript(worlds.view(world, null));
  const gap = gapOfBook(book, call.arguments.gap);
  const findings = lintOf(book, gap).filter((item) => kinds.length === 0 || kinds.includes(item.kind));
  const counts = Object.fromEntries(
    LINT_KINDS.map((kind) => [kind, findings.filter((item) => item.kind === kind).length]),
  );
  return {
    kind: "answer",
    text: lintText(world, book, gap, findings).join("\n"),
    data: { world, gap, scenes: book.placed.length, counts, findings },
  };
}
