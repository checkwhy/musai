import { type Asked, type AskedRow, ParseError, type Place, type Session, solve, type Unsettled } from "@musai/stave";
import { ReaderRefusal } from "./errors.ts";

/** Where a line leads: a file's own line, or the file that declared a record and the record. */
export interface Shown {
  readonly at: string;
  readonly record?: string;
  readonly text: string;
}

/** Where a session's places lead: a file's own line, or the record a printed line was read from. */
export interface Lines {
  readonly over: "records" | "sources";
  at(place: Place): Shown;
}

/** The lines of canon files, read as the session read them. */
export function fileLines(files: readonly { path: string; text: string }[]): Lines {
  const byPath = new Map(files.map((f) => [f.path, f.text.split("\n")]));
  return {
    over: "sources",
    at: (p) => ({ at: p.file + ":" + p.line, text: (byPath.get(p.file)?.[p.line - 1] ?? "").trim() }),
  };
}

/** The lines of a world's records printed as canon, each led back to the record and the file that
 * declared it; a record cites its line by its words, which outlive the line's number. */
export function recordLines(
  printed: { readonly text: string; readonly places: readonly (string | null)[] },
  declared: ReadonlyMap<string, string>,
): Lines {
  const lines = printed.text.split("\n");
  return {
    over: "records",
    at: (p) => {
      const place = printed.places[p.line] ?? null;
      const text = (lines[p.line - 1] ?? "").trim();
      const file = place === null ? undefined : declared.get(place);
      return file === undefined
        ? { at: place ?? p.file + ":" + p.line, text }
        : { at: file, record: place as string, text };
    },
  };
}

interface AskArguments {
  readonly world: string;
  readonly question: string;
  readonly limit?: number;
  readonly reads?: boolean;
}

const ROWS = 20;

function refused(error: unknown, question: string, world: string): never {
  if (error instanceof ParseError) {
    throw new ReaderRefusal("the question cannot be asked: " + error.message, { world, question });
  }
  throw error;
}

/** A Stave question's answer over a world, each row with the canon lines it rests on, and the
 * question echoed: the answer proves what was asked, and only that. */
export function answerAsk(session: Session, lines: Lines, args: AskArguments): unknown {
  if (args.reads === true) {
    let read: ReturnType<Session["reads"]>;
    try {
      read = session.reads(args.question);
    } catch (error) {
      refused(error, args.question, args.world);
    }
    const data = { world: args.world, question: args.question, ...read };
    const text = ["reads " + args.world + ": " + args.question, "reads: " + read.reads.join(", ")];
    return { kind: "answer", data, text: text.join("\n") };
  }
  let asked: Asked;
  try {
    asked = session.ask(args.question);
  } catch (error) {
    refused(error, args.question, args.world);
  }
  const limit = args.limit ?? ROWS;
  const placed = (rests: readonly Place[]) => rests.map((p) => lines.at(p));
  const row = (r: AskedRow) => ({ values: r.values, rests: placed(r.rests) });
  const unsettled = (u: Unsettled) => ({ ...u, rests: placed(u.rests) });
  const rows = asked.rows.slice(0, limit).map(row);
  const open = asked.open.slice(0, limit).map(row);
  const more = asked.rows.length - rows.length + (asked.open.length - open.length);
  const data = {
    world: args.world,
    question: args.question,
    over: lines.over,
    answer: asked.answer,
    columns: asked.columns,
    rows,
    open,
    rowCount: asked.rows.length,
    openCount: asked.open.length,
    rests: placed(asked.rests),
    unsettled: asked.unsettled.map(unsettled),
    reads: asked.reads,
    assumedOpen: asked.assumedOpen,
    known: asked.known,
    horizon: session.horizon(args.question) ?? null,
    more,
  };
  return { kind: "answer", data, text: askedText(data) };
}

function askedText(data: {
  readonly world: string;
  readonly question: string;
  readonly over: string;
  readonly answer: string;
  readonly columns: readonly string[];
  readonly rows: readonly { values: readonly string[]; rests: readonly Shown[] }[];
  readonly open: readonly { values: readonly string[]; rests: readonly Shown[] }[];
  readonly rests: readonly Shown[];
  readonly unsettled: readonly { slot: string; state: string; values: readonly string[]; fillers: readonly string[] }[];
  readonly reads: readonly string[];
  readonly assumedOpen: readonly string[];
  readonly more: number;
}): string {
  const rested = (rests: readonly Shown[], indent: string): string[] =>
    rests.map(
      (r) =>
        indent +
        r.at +
        (r.record === undefined ? "" : " " + r.record.slice(0, 19)) +
        (r.text === "" ? "" : "  " + r.text),
    );
  const values = (vs: readonly string[]): string => data.columns.map((c, i) => c + " = " + vs[i]).join(", ");
  const out = ["asked " + data.world + " (" + data.over + "): " + data.question, data.answer];
  for (const r of data.rows) {
    out.push("  " + values(r.values), ...rested(r.rests, "    "));
  }
  for (const r of data.open) {
    out.push("  open: " + values(r.values), ...rested(r.rests, "    "));
  }
  out.push(...rested(data.rests, "  "));
  if (data.more > 0) {
    out.push("  … " + data.more + " more row(s); raise limit to list them");
  }
  for (const u of data.unsettled) {
    out.push(
      "unsettled: " +
        u.slot +
        " is " +
        (u.state === "hole" ? "a hole" : u.state) +
        (u.values.length === 0 ? "" : " (" + u.values.join(" | ") + ")") +
        (u.fillers.length === 0 ? "" : ", filled by " + u.fillers.join(", ")),
    );
  }
  if (data.assumedOpen.length > 0) {
    out.push(
      "not whole: " +
        data.assumedOpen.join(", ") +
        " (assume open), so what no line says of them is open, not false; read the rest of the text for them",
    );
  }
  return out.join("\n");
}

interface SolveArguments {
  readonly world: string;
  readonly question: string;
}

const PLACE = /([^\s,()]+):(\d+)/g;

/** A solver question's answer over a world, its witness or reason as lines, each place it names
 * led back to the canon line. */
export function answerSolve(session: Session, lines: Lines, args: SolveArguments): unknown {
  let answer: ReturnType<typeof solve>;
  try {
    answer = solve(session, args.question);
  } catch (error) {
    refused(error, args.question, args.world);
  }
  const shown = answer.lines.map((line) =>
    line.replace(PLACE, (whole, file: string, n: string) =>
      file.endsWith(".canon") || file.endsWith(".md") || file.endsWith(".stave")
        ? lines.at({ file, line: Number(n) }).at
        : whole,
    ),
  );
  const data = {
    world: args.world,
    question: args.question,
    over: lines.over,
    answer: answer.answer,
    lines: shown,
    steps: answer.steps,
  };
  const text = [
    "asked " + args.world + " (" + lines.over + "): solver " + args.question,
    answer.answer,
    ...shown.map((l) => "  " + l),
  ];
  return { kind: "answer", data, text: text.join("\n") };
}
