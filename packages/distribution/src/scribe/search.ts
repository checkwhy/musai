import type { Passage } from "./passages.js";
import { sumLines } from "./sums.js";

/** A statement a search found, with the lines it rests on and the words there that say it. */
export interface Hit {
  readonly moment: string;
  readonly statement: string;
  readonly from: number;
  readonly to: number;
  readonly quote: string;
}

/** A line of a search's reply that is not kept, and why. */
export interface Dropped {
  readonly words: string;
  readonly why: string;
}

const CITED = /#\s*L(\d+)(?:\s*-\s*L?(\d+))?\s*(?:"(.*)"|“(.*)”)?\s*$/;

/** The statements a search reply writes, each under its moment and citing the line it rests on;
 * a statement with no line, no quote or no moment is dropped with the reason. */
export function hitsOf(canon: string): { readonly hits: Hit[]; readonly dropped: Dropped[] } {
  const hits: Hit[] = [];
  const dropped: Dropped[] = [];
  let at: string | null = null;
  for (const raw of canon.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || /^world\s/.test(line)) {
      continue;
    }
    const block = /^@(\S+)(?:\s+(.*))?$/.exec(line);
    if (block !== null && block[2] === undefined) {
      at = block[1] as string;
      continue;
    }
    const moment = block === null ? at : (block[1] as string);
    const words = block === null ? line : (block[2] as string);
    const cited = CITED.exec(words);
    const statement = words.replace(/(^|\s)#.*$/, "").trim();
    if (moment === null) {
      dropped.push({ words: line, why: "it stands under no @moment" });
    } else if (cited === null) {
      dropped.push({ words: line, why: 'it names no line of the text it rests on (# L<n> "<words>")' });
    } else if ((cited[3] ?? cited[4] ?? "").trim() === "") {
      dropped.push({ words: line, why: "it quotes no words of the line it cites" });
    } else {
      const from = Number(cited[1]);
      hits.push({
        moment,
        statement,
        from,
        to: Math.max(from, Number(cited[2] ?? cited[1])),
        quote: (cited[3] ?? cited[4]) as string,
      });
    }
  }
  return { hits, dropped };
}

function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim();
}

/** Whether a hit's words are in the text at the lines it cites, a line either side allowed for a
 * sentence that wraps. */
export function quotedAt(lines: readonly string[], hit: Hit): boolean {
  const near = lines.slice(Math.max(0, hit.from - 2), Math.min(lines.length, hit.to + 1)).join(" ");
  const words = plain(hit.quote);
  return words !== "" && plain(near).includes(words);
}

/** The moments a passage's landed file declares or writes under. */
export function momentsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    const named = /^\s*(?:moment\s+(\S+)|@(\S+))/.exec(line);
    if (named !== null) {
      out.add((named[1] ?? named[2]) as string);
    }
  }
  return out;
}

/** Each kept hit by the passage holding the line it cites, a hit dropped where its words are not
 * there, it states no watched predicate, or its passage places no such moment. */
export function routed(
  hits: readonly Hit[],
  lines: readonly string[],
  passages: readonly Passage[],
  momentsOf: (index: number) => ReadonlySet<string>,
  watched: ReadonlySet<string>,
): { readonly byPassage: Map<number, Hit[]>; readonly dropped: Dropped[] } {
  const byPassage = new Map<number, Hit[]>();
  const dropped: Dropped[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    const words = `@${hit.moment} ${hit.statement}  # L${hit.from} "${hit.quote}"`;
    const passage = passages.find((each) => each.from <= hit.from && hit.from <= each.to);
    if (sumLines(`@${hit.moment}\n${hit.statement}`, watched).size === 0) {
      dropped.push({ words, why: "it states none of the watched predicates" });
    } else if (passage === undefined) {
      dropped.push({ words, why: `the text has no line ${hit.from}` });
    } else if (!quotedAt(lines, hit)) {
      dropped.push({ words, why: `its words are not at line ${hit.from} of the text` });
    } else if (!momentsOf(passage.index).has(hit.moment)) {
      dropped.push({
        words,
        why: `line ${hit.from} is in lines ${passage.from}-${passage.to}, whose reading places no moment ${hit.moment}`,
      });
    } else if (!seen.has(hit.moment + "\u0000" + hit.statement + "\u0000" + hit.from)) {
      seen.add(hit.moment + "\u0000" + hit.statement + "\u0000" + hit.from);
      byPassage.set(passage.index, [...(byPassage.get(passage.index) ?? []), hit]);
    }
  }
  return { byPassage, dropped };
}

/** The canon of one passage's hits, each statement under its moment with the line and words it
 * rests on beside it. */
export function searchCanon(world: string, hits: readonly Hit[]): string {
  const lines = ["world " + world];
  let at: string | null = null;
  for (const hit of [...hits].sort((a, b) => a.from - b.from)) {
    if (hit.moment !== at) {
      lines.push("@" + hit.moment);
      at = hit.moment;
    }
    lines.push(`  ${hit.statement}  # L${hit.from}${hit.to === hit.from ? "" : "-L" + hit.to} "${hit.quote}"`);
  }
  return lines.join("\n") + "\n";
}
