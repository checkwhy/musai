export const FINDING_REASONS = [
  "unread",
  "empty",
  "cut-off",
  "uncovered",
  "other-world",
  "unknown-name",
  "unordered",
  "law",
  "contradiction",
  "dispute",
  "disagreed",
  "hole",
  "plot",
  "lint",
  "may-be-one",
  "check",
] as const;

export type FindingReason = (typeof FINDING_REASONS)[number];

/** One thing a build answers about a file: where, why, what it says, and what it rests on. */
export interface Finding {
  readonly file: string | null;
  /** Counted from 1; 0 where the finding is about the file as a whole or no line. */
  readonly line: number;
  readonly reason: FindingReason;
  /** The check that raised it, as the build names its group. */
  readonly check: string;
  /** Set where the scribe's own writing is at fault and the file lands only once it is fixed. */
  readonly blocks: boolean;
  readonly says: string;
  /** The words of the line, where the finding is about one. */
  readonly words: string | null;
  /** The name the build knows that is nearest one it does not. */
  readonly nearest: string | null;
  /** Every other `file:line` the finding cites. */
  readonly restsOn: readonly string[];
}

export const FINDING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["file", "line", "reason", "check", "blocks", "says", "words", "nearest", "restsOn"],
  properties: {
    file: { type: ["string", "null"] },
    line: { type: "integer", minimum: 0 },
    reason: { enum: FINDING_REASONS },
    check: { type: "string" },
    blocks: { type: "boolean" },
    says: { type: "string" },
    words: { type: ["string", "null"] },
    nearest: { type: ["string", "null"] },
    restsOn: { type: "array", items: { type: "string" } },
  },
} as const;

interface Problem {
  readonly path: string;
  readonly line: number;
  readonly words: string;
  readonly problem: string;
}

/** A check's finding as the build gives it as data. */
interface FoundRow {
  readonly at: string | null;
  readonly code: string;
  readonly says: string;
  readonly restsOn: readonly string[];
  /** The finding's parameters, then its columns, as its declaration orders them. */
  readonly values?: readonly string[];
}

/** What a world's build answers as data, in the parts a finding is read from. */
export interface BuildData {
  readonly problems: readonly Problem[];
  readonly findings: Readonly<Record<string, { readonly data: { readonly rows?: readonly FoundRow[] } }>>;
}

const BY_CHECK: Readonly<Record<string, FindingReason>> = {
  laws: "law",
  contradictions: "contradiction",
  disputes: "dispute",
  holes: "hole",
  plot: "plot",
  lint: "lint",
  "story order": "unordered",
  "names that may be one": "may-be-one",
  readings: "disagreed",
};

/** Listed beside the findings and counted toward none, as the build itself counts them. */
const UNCOUNTED = new Set(["types"]);

function nearestIn(text: string): string | null {
  return /did you mean ([^?\s]+)\?/.exec(text)?.[1] ?? null;
}

/** A build's answer as findings, unread lines first; a check's finding is kept only where it
 * cites `file`, so what earlier files already showed is not shown again. */
export function findingsOf(data: BuildData, file: string, readAhead = false): Finding[] {
  const unread = data.problems.map(
    (problem): Finding => ({
      file: problem.path,
      line: problem.line,
      reason: /^no \S+ \S+/.test(problem.problem) && nearestIn(problem.problem) !== null ? "unknown-name" : "unread",
      check: "unread",
      blocks: true,
      says: problem.problem,
      words: problem.words === "" ? null : problem.words,
      nearest: nearestIn(problem.problem),
      restsOn: [],
    }),
  );
  const checked = Object.entries(data.findings).flatMap(([check, { data: found }]) =>
    UNCOUNTED.has(check)
      ? []
      : (found.rows ?? []).flatMap((row): Finding[] => {
          if (![row.at, ...row.restsOn].some((at) => at?.startsWith(file + ":"))) {
            return [];
          }
          const split = row.at?.lastIndexOf(":") ?? -1;
          const reason = BY_CHECK[check] ?? "check";
          return [
            {
              file: row.at === null ? null : row.at.slice(0, split),
              line: row.at === null ? 0 : Number(row.at.slice(split + 1)),
              reason,
              check,
              // An open order a text may mean, unless its reader never saw the passage before it.
              blocks:
                row.code === "loose" ||
                (readAhead && row.code === "unordered" && row.at?.startsWith(file + ":") === true),
              says: row.says.split("\n")[0] as string,
              words: null,
              nearest: nearestIn(row.says),
              restsOn: [...row.restsOn],
            },
          ];
        }),
  );
  return [...unread, ...checked];
}

const WHOLE_FILE: Readonly<Record<"empty" | "cut-off" | "uncovered", string>> = {
  empty: "the file states nothing: write a statement for each thing the passage states",
  "cut-off": "the reply stopped before its canon fence closed, so the file ends early: write it whole",
  uncovered: "the file leaves out marks the passage holds",
};

/** The finding for a file that states nothing past its world line, as an empty reply writes. */
export function emptyFinding(text: string, file: string): Finding | null {
  const stated = text.split("\n").some((line) => {
    const words = line.replace(/(^|\s)#.*$/, "").trim();
    return words !== "" && !/^world\s/.test(words);
  });
  return stated ? null : wholeFileFinding(file, "empty");
}

/** The finding for a file whose world line names another world than the one scribed into. */
export function worldFinding(text: string, file: string, world: string): Finding | null {
  const named = /^world\s+(\S+)/m.exec(text)?.[1];
  if (named === undefined || named === world) {
    return null;
  }
  return {
    ...wholeFileFinding(file, "empty"),
    reason: "other-world",
    says: "the file names world " + named + ", and this text is scribed into world " + world + ": write world " + world,
  };
}

/** A finding about the file as a whole, raised before any build reads it. */
export function wholeFileFinding(file: string, reason: "empty" | "cut-off" | "uncovered"): Finding {
  return {
    file,
    line: 0,
    reason,
    check: "unread",
    blocks: true,
    says: WHOLE_FILE[reason],
    words: null,
    nearest: null,
    restsOn: [],
  };
}

/** The finding for a file that leaves out marks the passage holds (a scene's number, a chapter's
 * title), each mark the first group of `marks`, found as a word on a line that states at it. */
export function uncoveredFinding(passage: string, text: string, marks: RegExp, file: string): Finding | null {
  const held = [...passage.matchAll(marks)].map((found) => (found[1] ?? found[0]).trim());
  const stating = statingLines(text);
  const missing = [...new Set(held)].filter((mark) => mark !== "" && !new RegExp(wordOf(mark)).test(stating));
  if (missing.length === 0) {
    return null;
  }
  return {
    ...wholeFileFinding(file, "uncovered"),
    says:
      `the file leaves out ${missing.length} of the passage's ${new Set(held).size} marks: ` +
      missing.slice(0, 20).join(", ") +
      (missing.length > 20 ? ", ..." : "") +
      "; a moment line only declares a mark: write what the passage states at each, or a bare " +
      "@ line at one that states nothing, to the passage's last line",
  };
}

// A declaration orders a mark and a comment names it; neither says the passage was read there.
function statingLines(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .filter((line) => !/^\s*moment\s/.test(line))
    .join("\n");
}

function wordOf(mark: string): string {
  const escaped = mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const edge = (char: string) => (/\d/.test(char) ? "\\d" : "\\w");
  return `(?<!${edge(mark[0] as string)})${escaped}(?!${edge(mark.at(-1) as string)})`;
}

/** A finding as one line a model reads, its rests indented under it. */
export function findingLine(finding: Finding): string {
  const at =
    finding.file === null ? "" : finding.line === 0 ? finding.file + ": " : finding.file + ":" + finding.line + ": ";
  return (
    at +
    "[" +
    finding.reason +
    "] " +
    finding.says +
    (finding.words === null ? "" : "\n    " + finding.words) +
    (finding.restsOn.length === 0 ? "" : "\n    rests on " + finding.restsOn.join(", "))
  );
}
