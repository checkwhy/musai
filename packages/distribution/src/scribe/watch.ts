import { createHash } from "node:crypto";

/** A predicate a watch file declares: its canon line as written, and what it means. */
export interface Watched {
  readonly name: string;
  readonly line: string;
  readonly means: string | null;
}

/** A question a watch file asks of the world once the text is read. */
export interface Question {
  readonly name: string;
  readonly question: string;
}

export interface WatchFile {
  readonly predicates: readonly Watched[];
  readonly questions: readonly Question[];
}

/** A watch file's lines: `predicate` lines in the canon language, `ask <name>: <Stave question>`,
 * comments and blank lines; any other line is refused with its number. */
export function watchOf(text: string): WatchFile | { readonly line: number; readonly problem: string } {
  const predicates: Watched[] = [];
  const questions: Question[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (line === "") {
      continue;
    }
    const predicate = /^predicate\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\b(.*)$/u.exec(line);
    if (predicate !== null) {
      if (/;\s*assume\b/.test(line)) {
        return { line: index + 1, problem: "scribe sets ; assume itself, from what has been read: leave it out" };
      }
      const means = /;\s*means\s+(.+?)\s*(?:;|$)/.exec(line)?.[1] ?? null;
      predicates.push({ name: predicate[1] as string, line, means: means?.replace(/^"(.*)"$/, "$1") ?? null });
      continue;
    }
    const ask = /^ask\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*:\s*(.+)$/u.exec(line);
    if (ask !== null) {
      questions.push({ name: ask[1] as string, question: ask[2] as string });
      continue;
    }
    return {
      line: index + 1,
      problem: "a watch file holds predicate lines and ask <name>: <question> lines; read " + line,
    };
  }
  return { predicates, questions };
}

/** What a passage was read for, written by musai into the file it landed from. */
const MARK = /^# read for: (.*)$/m;

/** Each predicate a file's mark says its passage was read for, with the meaning read by. */
export function readMarks(text: string): Map<string, string> {
  const found = MARK.exec(text);
  const out = new Map<string, string>();
  for (const each of (found?.[1] ?? "").split(",")) {
    const [name, digest] = each.trim().split("@");
    if (name !== undefined && name !== "" && digest !== undefined) {
      out.set(name, digest);
    }
  }
  return out;
}

/** The file with its mark naming every predicate it was read for, after its world line. */
export function marked(text: string, read: ReadonlyMap<string, string>): string {
  const mark =
    "# read for: " +
    [...read]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, digest]) => name + "@" + digest)
      .join(", ");
  const unmarked = text.replace(/^# read for: .*\n?/m, "");
  const lines = unmarked.split("\n");
  const at = lines.findIndex((line) => /^world\s/.test(line));
  lines.splice(at + 1, 0, mark);
  return lines.join("\n");
}

/** What a reading of a predicate is held to: its name, its kind and what it means, so a reading
 * by an earlier meaning does not count once the meaning changes. */
export function meaningDigest(name: string, kind: string, means: string | null): string {
  return createHash("sha256")
    .update(name + "\u0000" + kind + "\u0000" + (means ?? ""))
    .digest("hex")
    .slice(0, 8);
}

/** A predicate line's kind, `changes` where it names none. */
export function kindOf(line: string): string {
  const word = /^predicate\s+\S+\s+(changes|moves|fixed|once|many|amount)\b/.exec(line);
  return word?.[1] ?? "changes";
}

/** The canon file of the watched predicates scribe declares: open while some passage is unread
 * for one, closed over the story time of the passages read for it. */
export function watchCanon(
  world: string,
  predicates: readonly Watched[],
  read: ReadonlyMap<string, number>,
  passages: number,
  covered: ReadonlyMap<string, string>,
): string {
  return [
    "world " + world,
    ...predicates.flatMap((p) => {
      const count = read.get(p.name) ?? 0;
      const spans = covered.get(p.name) ?? "";
      return [
        "# " + p.name + ": read in " + count + " of " + passages + " passage(s)",
        count >= passages ? p.line : p.line + " ; assume open" + (spans === "" ? "" : " ; covered " + spans),
      ];
    }),
    "",
  ].join("\n");
}

/** The moments a canon file declares, in its order. */
export function momentsOf(text: string): string[] {
  return [...text.matchAll(/^moment\s+([^\s#;]+)/gm)].map((m) => m[1] as string);
}

/** The story time the passages read for a predicate cover, as canon spans: each run of
 * consecutive passages from its first moment to its last, since a text tells its time in order. */
export function coveredSpans(read: readonly number[], moments: readonly (readonly string[])[]): string {
  const spans: [string, string][] = [];
  let last = -2;
  for (const index of [...read].sort((a, b) => a - b)) {
    const here = moments[index] ?? [];
    const [first, end] = [here[0], here[here.length - 1]];
    if (first === undefined || end === undefined) {
      last = index;
      continue;
    }
    const open = spans[spans.length - 1];
    if (open !== undefined && index === last + 1) {
      open[1] = end;
    } else {
      spans.push([first, end]);
    }
    last = index;
  }
  return spans.map(([a, b]) => (a === b ? a : a + ".." + b)).join(", ");
}

/** A passage's further readings, each its own file beside the first: `tale-007.r1.canon`. */
export function rereadFile(base: string, n: number): string {
  return base.replace(/\.canon$/, ".r" + n + ".canon");
}

/** The reply without the lines that declare a watched predicate, which scribe declares alone. */
export function withoutDeclarations(text: string, watched: ReadonlySet<string>): string {
  return text
    .split("\n")
    .filter((line) => {
      const declared = /^predicate\s+(\S+)/.exec(line);
      return declared === null || !watched.has(declared[1] as string);
    })
    .join("\n");
}

/** Whether a file states nothing: its world line, comments and moment openings alone. */
export function statesNothing(text: string): boolean {
  return text.split("\n").every((line) => {
    const words = line.replace(/(^|\s)#.*$/, "").trim();
    return words === "" || /^world\s/.test(words) || /^@\S+$/.test(words);
  });
}

/** What a model is handed to turn a question in words into a watch file: the question, the text's
 * opening lines, the canon language, and the last draft's problem where one was refused. */
export function questionBrief(
  question: string,
  source: string,
  opening: string,
  guide: string,
  problem: string | null,
): string {
  return [
    `A reader will read ${source} for one question, and only for what it needs. Write the watch file`,
    "the reading is for, in one ```watch fence and nothing else:",
    "",
    "- one line per predicate the question reads: `predicate <name> one|many ; means <the definition a",
    "  reader applies to the text, in words>`; a predicate's value is written as `subject.<name> = value`",
    "- one line `ask <name>: <the question in Stave>` over those predicates, each read placed at a",
    "  story moment with `at story-time: ?m`, and bounded in time (`?m before <moment>`) where the",
    "  question is, so the reading can stop once the moments it needs are read",
    "",
    "The question:",
    question,
    "",
    `How ${source} opens:`,
    opening,
    ...(problem === null ? [] : ["", "The last draft was refused:", problem, "Write it again, fixed."]),
    "",
    "The canon language and Stave:",
    guide,
  ].join("\n");
}

/** The watch file a reply holds: its fenced body, else the reply itself. */
export function watchReply(reply: string): string {
  const fenced = /```[a-z]*\n([\s\S]*?)```/.exec(reply);
  return (fenced === null ? reply : (fenced[1] as string)).trim() + "\n";
}
