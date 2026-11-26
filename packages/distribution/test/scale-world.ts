const SCENES_PER_FILE = 400;
const SYLLABLES = ["ba", "co", "di", "fe", "ga", "hu", "ki", "lo", "ma", "ne", "pi", "ro", "sa", "tu", "vi", "zo"];
const STUFF = ["iron", "horn", "copper", "bone", "glass", "amber", "slate", "reed", "wool", "jade"];
const OBJECTS = ["key", "ring", "map", "bell", "spyglass", "satchel", "lamp", "seal", "flute", "compass"];

/** The size of an invented world: its cast, its map, its things and how many scenes it runs. */
export interface WorldSize {
  readonly people: number;
  readonly places: number;
  readonly things: number;
  readonly scenes: number;
}

/** An invented world as canon files, and the journeys planted in it that the roads cannot carry. */
export interface ScaleWorld {
  readonly files: Readonly<Record<string, string>>;
  readonly impossible: readonly string[];
}

/** Mulberry32: a whole world from one seed, the same on every machine. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function names(rng: () => number, count: number, shape: (word: string) => string): string[] {
  const taken = new Set<string>();
  while (taken.size < count) {
    let word = "";
    for (let i = 0, n = 2 + Math.floor(rng() * 2); i < n; i++) {
      word += SYLLABLES[Math.floor(rng() * SYLLABLES.length)];
    }
    taken.add(shape(word));
  }
  return [...taken];
}

const capital = (word: string) => word[0]?.toUpperCase() + word.slice(1);

/** Every place's hours to every other, along the roads (Floyd–Warshall over a small map). */
function distances(count: number, roads: readonly (readonly [number, number, number])[]): number[][] {
  const d = Array.from({ length: count }, (_, i) => Array.from({ length: count }, (_, j) => (i === j ? 0 : Infinity)));
  for (const [a, b, h] of roads) {
    (d[a] as number[])[b] = Math.min((d[a] as number[])[b] as number, h);
    (d[b] as number[])[a] = Math.min((d[b] as number[])[a] as number, h);
  }
  for (let k = 0; k < count; k++) {
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < count; j++) {
        const via = ((d[i] as number[])[k] as number) + ((d[k] as number[])[j] as number);
        if (via < ((d[i] as number[])[j] as number)) {
          (d[i] as number[])[j] = via;
        }
      }
    }
  }
  return d;
}

/** An invented world of moves along roads, payments, handed things and what each person learns,
 * true or told falsely, and one journey in every hundred scenes faster than the roads allow. */
export function scaleWorld(seed: number, size: WorldSize): ScaleWorld {
  const rng = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)] as T;
  const people = names(rng, size.people, capital);
  const places = names(rng, size.places, (word) => capital(word) + "ford");
  const things: string[] = [];
  for (let i = 0; things.length < size.things; i++) {
    const thing = "the " + pick(STUFF) + " " + pick(OBJECTS) + (i < 100 ? "" : " " + (i - 99));
    if (!things.includes(thing)) {
      things.push(thing);
    }
  }
  const roads: [number, number, number][] = [];
  for (let p = 1; p < places.length; p++) {
    roads.push([Math.floor(rng() * p), p, 2 + Math.floor(rng() * 24)]);
  }
  for (let extra = 0; extra < places.length; extra++) {
    const [a, b] = [Math.floor(rng() * places.length), Math.floor(rng() * places.length)];
    if (a !== b && !roads.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) {
      roads.push([a, b, 2 + Math.floor(rng() * 24)]);
    }
  }
  const hours = distances(places.length, roads);
  const where = people.map(() => Math.floor(rng() * places.length));
  const arrived = people.map(() => 0);
  const purse = people.map(() => 10 + Math.floor(rng() * 90));
  const holder = things.map(() => Math.floor(rng() * people.length));
  const impossible: string[] = [];

  const head = ["world story", "predicate in moves", "predicate holder changes", "predicate purse amount"];
  head.push("law roads: travel in");
  for (const [a, b, h] of roads) {
    head.push("  " + places[a] + " -- " + places[b] + " " + h + "h");
  }
  head.push("moment s0 on 1747-07-28T10:00", "@s0");
  people.forEach((who, i) => {
    head.push("  " + who + ".in = " + places[where[i] as number], "  " + who + ".purse + " + purse[i]);
  });
  things.forEach((thing, t) => {
    const who = people[holder[t] as number] as string;
    head.push("  " + thing + ".holder = " + who, "  " + who + " learns " + thing + ".holder");
  });

  const files: Record<string, string> = {};
  const flush = () => {
    files["canon/part-" + String(Object.keys(files).length).padStart(3, "0") + ".canon"] = lines.join("\n") + "\n";
  };
  let lines = head;
  let now = 0;
  let lastMover = 0;
  for (let k = 1; k < size.scenes; k++) {
    if (k % SCENES_PER_FILE === 0) {
      flush();
      lines = ["world story"];
    }
    const gap = 1 + Math.floor(rng() * 24);
    now += gap;
    lines.push("moment s" + k + " after s" + (k - 1) + " gap " + gap + "h", "@s" + k);
    const events = 1 + Math.floor(rng() * 4);
    for (let e = 0; e < events; e++) {
      const planted = k % 100 === 50 && e === 0;
      const roll = planted ? 0 : rng();
      const p = planted ? lastMover : Math.floor(rng() * people.length);
      const who = people[p] as string;
      if (roll < 0.35) {
        const from = where[p] as number;
        const reach = (hours[from] as number[])
          .map((h, to) => [h, to] as const)
          .filter(
            ([h, to]) =>
              to !== from && (planted ? h > now - (arrived[p] as number) : h <= now - (arrived[p] as number)),
          );
        if (reach.length === 0) {
          continue;
        }
        const to = pick(reach)[1];
        if (planted) {
          impossible.push(who + " reaches " + places[to] + " at s" + k);
        }
        where[p] = to;
        arrived[p] = now;
        lastMover = p;
        lines.push("  " + who + ".in = " + places[to]);
      } else if (roll < 0.6) {
        const q = Math.floor(rng() * people.length);
        const amount = 1 + Math.floor(rng() * 20);
        if (q === p || (purse[p] as number) < amount) {
          continue;
        }
        purse[p] = (purse[p] as number) - amount;
        purse[q] = (purse[q] as number) + amount;
        lines.push(
          "  " + who + ".purse - " + amount + " ; note s" + k + " pay " + e,
          "  " + people[q] + ".purse + " + amount + " ; note s" + k + " pay " + e,
        );
      } else if (roll < 0.8) {
        const t = Math.floor(rng() * things.length);
        const giver = holder[t] as number;
        if (giver === p || where[giver] !== where[p]) {
          continue;
        }
        holder[t] = p;
        const thing = things[t] as string;
        lines.push(
          "  " + thing + ".holder = " + who,
          "  " + people[giver] + " learns " + thing + ".holder",
          "  " + who + " learns " + thing + ".holder",
        );
      } else {
        const t = Math.floor(rng() * things.length);
        const q = Math.floor(rng() * people.length);
        if (q === p) {
          continue;
        }
        const told = rng() < 0.2 ? Math.floor(rng() * people.length) : (holder[t] as number);
        lines.push("  " + people[q] + " learns " + things[t] + ".holder = " + people[told] + " ; from " + who);
      }
    }
  }
  flush();
  return { files, impossible };
}
