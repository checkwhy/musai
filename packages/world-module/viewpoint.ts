import { refusal } from "./errors.ts";
import type { ViewpointInput } from "./inputs.ts";
import { type Belief, beliefLine, knownKnower, listed, Minds, type Standing } from "./minds.ts";
import { byText, READER, type ReaderCall } from "./rows.ts";
import { slotKey, splitSlot } from "./vocabulary.ts";
import { comparePosition, type Worlds } from "./worlds.ts";

/** How a character comes by a belief: seeing what holds, a teller's word, or taking a value. */
type Means = "sees" | "told" | "takes";

interface Witnessed {
  readonly subject: string;
  readonly predicate: string;
  readonly values: readonly (string | null)[];
  readonly means: Means;
  readonly from: string | null;
  readonly standing: Standing;
  readonly holds: readonly (string | null)[] | null;
  readonly source: string | null;
  readonly sooner: readonly string[];
}

/** A believed fact moving on where the character does not see it, leaving the belief behind. */
interface Unseen {
  readonly subject: string;
  readonly predicate: string;
  readonly believes: readonly (string | null)[];
  readonly holds: readonly (string | null)[] | null;
}

interface Beat {
  readonly moment: string;
  readonly learns: readonly Witnessed[];
  readonly unseen: readonly Unseen[];
  readonly scenes: readonly string[];
}

interface Unlearned {
  readonly subject: string;
  readonly predicate: string;
  readonly holds: readonly (string | null)[] | null;
  readonly knowers: readonly string[];
}

/** One character's version of a world: each moment as they live it, and what they never learn. */
function viewpointOf(minds: Minds, knower: string): { beats: Beat[]; never: Unlearned[]; ending: Belief[] } {
  const timeline = minds.timeline;
  const order = timeline.storyOrder();
  const mine = minds.learnings.filter((row) => row.knower === knower && timeline.has(row.at as string));
  const others = minds.knowers().filter((other) => other !== knower);
  const sooner = (subject: string, predicate: string, at: string): string[] =>
    others.filter(
      (other) =>
        minds.learnsAt(other, subject, predicate).some((moment) => minds.storyPlace(moment) < minds.storyPlace(at)) &&
        minds.belief(other, subject, predicate, at)?.standing === "knows",
    );
  const known = new Set(minds.slotsOf(knower));
  let before = new Map<string, Belief>();
  const beats = order.map((moment): Beat => {
    const beliefs = new Map(
      [...known].flatMap((slot) => {
        const [subject, predicate] = splitSlot(slot);
        const belief = minds.belief(knower, subject, predicate, moment);
        return belief === null ? [] : [[slot, belief] as const];
      }),
    );
    const unseen = [...beliefs]
      .filter(([slot, belief]) => {
        const was = before.get(slot);
        const relearned = mine.some(
          (row) => row.at === moment && slotKey(row.subject as string, row.predicate as string) === slot,
        );
        return !relearned && was?.standing === "knows" && belief.standing === "outdated";
      })
      .map(
        ([, belief]): Unseen => ({
          subject: belief.subject,
          predicate: belief.predicate,
          believes: belief.values,
          holds: belief.holds,
        }),
      );
    before = beliefs;
    const learns = mine
      .filter((row) => row.at === moment)
      .sort((a, b) => byText(a.subject, b.subject) || byText(a.predicate, b.predicate))
      .map((row): Witnessed => {
        const subject = row.subject as string;
        const predicate = row.predicate as string;
        const belief = minds.belief(knower, subject, predicate, moment) as Belief;
        return {
          subject,
          predicate,
          values: belief.values,
          means: row.teller !== null ? "told" : row.value !== null ? "takes" : "sees",
          from: row.teller,
          standing: belief.standing,
          holds: belief.holds,
          source: row.source,
          sooner: sooner(subject, predicate, moment),
        };
      });
    const scenes = [...minds.scenes.values()]
      .filter((scene) => scene.at === moment)
      .sort((a, b) => comparePosition(a.told, b.told) || byText(a.name, b.name))
      .map((scene) => scene.name as string);
    return { moment, learns, unseen, scenes };
  });
  const last = order.at(-1);
  const never = [...new Set(minds.learnings.map((row) => slotKey(row.subject as string, row.predicate as string)))]
    .filter((slot) => !known.has(slot) && splitSlot(slot)[0] !== knower)
    .sort()
    .map((slot): Unlearned => {
      const [subject, predicate] = splitSlot(slot);
      const knowers = others.filter((other) => minds.slotsOf(other).includes(slot));
      const first = knowers
        .flatMap((other) => minds.learnsAt(other, subject, predicate))
        .sort((a, b) => minds.storyPlace(a) - minds.storyPlace(b))[0];
      return {
        subject,
        predicate,
        holds: first === undefined ? null : (minds.truth(subject, predicate, first)?.values ?? null),
        knowers,
      };
    });
  const ending =
    last === undefined
      ? []
      : [...known]
          .map(splitSlot)
          .flatMap(([subject, predicate]) => minds.belief(knower, subject, predicate, last) ?? [])
          .filter((belief) => belief.standing !== "knows");
  return { beats, never, ending };
}

function witnessedLine(item: Witnessed): string {
  const how = item.means === "sees" ? "sees" : item.means === "told" ? "told by " + item.from : "takes";
  const standing =
    item.standing === "knows" ? "" : "  " + item.standing.toUpperCase() + ": holds " + listed(item.holds);
  return (
    "  " +
    how +
    " " +
    item.subject +
    " " +
    item.predicate +
    " " +
    listed(item.values) +
    (item.sooner.length > 0 ? " (after " + item.sooner.join(", ") + ")" : "") +
    standing
  );
}

export function answerViewpoint(call: ReaderCall<ViewpointInput>, worlds: Worlds): unknown {
  const { world, knower } = call.arguments;
  const minds = new Minds(worlds.view(world, null));
  if (knower === READER) {
    return refusal("the reader has no eyes in the story: name a character whose version to plan", { knower });
  }
  knownKnower(minds, world, knower);
  const { beats, never, ending } = viewpointOf(minds, knower);
  const lines: string[] = [];
  let quiet: string[] = [];
  const flush = () => {
    if (quiet.length > 0) {
      lines.push(
        (quiet.length === 1 ? quiet[0] : quiet[0] + " .. " + quiet.at(-1)) +
          ": " +
          knower +
          " learns nothing (" +
          quiet.length +
          " moment(s))",
      );
      quiet = [];
    }
  };
  for (const beat of beats) {
    if (beat.learns.length + beat.unseen.length === 0) {
      quiet.push(beat.moment);
      continue;
    }
    flush();
    lines.push(beat.moment + (beat.scenes.length > 0 ? "  (told in " + beat.scenes.join(", ") + ")" : ""));
    lines.push(...beat.learns.map(witnessedLine));
    lines.push(
      ...beat.unseen.map(
        (item) =>
          "  unseen: " +
          item.subject +
          " " +
          item.predicate +
          " moves to " +
          listed(item.holds) +
          "; " +
          knower +
          " still believes " +
          listed(item.believes),
      ),
    );
  }
  flush();
  const learned = beats.flatMap((beat) => beat.learns);
  const wrong = learned.filter((item) => item.standing === "wrong" || item.standing === "outdated");
  const present = beats.filter((beat) => beat.learns.length > 0);
  const head =
    knower +
    "'s version of " +
    world +
    ": learns at " +
    present.length +
    " of " +
    beats.length +
    " moment(s), " +
    learned.length +
    " learning(s), " +
    wrong.length +
    " wrong where learned; never learns " +
    never.length +
    "; ends believing " +
    ending.length +
    " thing(s) not so";
  const text = [
    head,
    ...lines,
    ...(never.length > 0 ? ["Never learns:"] : []),
    ...never.map(
      (item) =>
        "  " +
        item.subject +
        " " +
        item.predicate +
        " " +
        listed(item.holds) +
        (item.knowers.length > 0 ? " (learned by " + item.knowers.join(", ") + ")" : ""),
    ),
    ...(ending.length > 0 ? ["Ends believing:"] : []),
    ...ending.map((belief) => "  " + beliefLine(belief)),
    "Write each moment from knows --knower " +
      knower +
      " --at <moment>, and check the prose with --knower " +
      knower +
      ".",
  ];
  return { kind: "answer", text: text.join("\n"), data: { world, knower, beats, never, ending } };
}
