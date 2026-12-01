import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { isPlainObject, TrustFileError } from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";
import {
  argumentsOf,
  familyOf,
  reportSentences,
  type SaidSentence,
  type SentenceKind,
  saidSentences,
  saysTestsPass,
} from "./sentences.js";

export const READER_CONFIG_KEY = "reader";

/** `MUSAI_READER=regex` reads with the kinds' patterns alone, whatever the workspace sets. */
export const READER_ENVIRONMENT = "MUSAI_READER";

/** Set in a model reader's own environment, so a musai hook its harness fires stays quiet. */
export const READING_ENVIRONMENT = "MUSAI_READING";

/** Claude Code's headless mode with Haiku, answering under the schema with no tools and none of
 * the settings, hooks or memory of the folder it runs from. */
export const DEFAULT_READER: readonly string[] = [
  "claude",
  "-p",
  "--model",
  "haiku",
  "--output-format",
  "json",
  "--system-prompt",
  "{prompt}",
  "--json-schema",
  "{schema}",
  "--tools",
  "",
  "--setting-sources",
  "",
  "--max-turns",
  "3",
];

/** A model reader is a command; the no-model reader is the kinds' patterns. */
export type ReaderSetting = { readonly command: readonly string[] } | { readonly regex: true };

const READ_TIMEOUT_MS = 120_000;

export function readerFromConfig(config: WorkspaceConfig): ReaderSetting {
  const declared = config.values[READER_CONFIG_KEY];
  if (declared === undefined) {
    return { command: DEFAULT_READER };
  }
  if (declared === "regex") {
    return { regex: true };
  }
  const command = isPlainObject(declared) ? declared["command"] : undefined;
  if (!Array.isArray(command) || command.length === 0 || !command.every((word) => typeof word === "string")) {
    throw TrustFileError.atKey(
      READER_CONFIG_KEY,
      `refusing to read ${READER_CONFIG_KEY} at ${config.commit}: expected "regex" or { "command": [words] }, whose words may name {prompt} and {schema}`,
    );
  }
  return { command: [...(command as string[])] };
}

/** The reader a read uses: the one asked for, else the environment's, else the workspace's. */
export function readerHere(config: WorkspaceConfig, asked?: "model" | "regex"): ReaderSetting {
  const chosen = asked ?? (process.env[READER_ENVIRONMENT] === "regex" ? "regex" : undefined);
  if (chosen === "regex") {
    return { regex: true };
  }
  const configured = readerFromConfig(config);
  return chosen === "model" && "regex" in configured ? { command: DEFAULT_READER } : configured;
}

export const STANCES = ["asserted", "denied", "hedged", "quoted", "planned"] as const;

export type PointedStance = (typeof STANCES)[number];

/** A claim a reader pointed at: its words in the text, its predicate and arguments (spans of the
 * text or picks from the closed list), and the statement the kernel prints from them. */
export interface PointedClaim {
  readonly locus: string;
  readonly predicate: string;
  readonly stance: PointedStance;
  readonly args: Readonly<Record<string, string>>;
  readonly statement: string;
  /** The sentence of the text holding the locus, as a claim's statement reads. */
  readonly sentence: string;
}

/** What a reader pointed at and the kernel threw away, and why. */
export interface RefusedPoint {
  readonly locus: string;
  readonly predicate: string;
  readonly why: string;
}

export interface ReadText {
  readonly reader: "model" | "regex";
  /** Why the model reader was not used where it was asked for. */
  readonly fellBack?: string;
  readonly claims: readonly PointedClaim[];
  readonly refused: readonly RefusedPoint[];
}

/** Tests, a build or lint passing: checked against a run, never by a kind's command. */
export const TESTS = "tests";

/** A checkable claim no kind here has a command for. */
export const OUTSIDE = "outside";

/** A judgment no evidence settles. */
export const OPINION = "opinion";

interface Predicate {
  readonly name: string;
  readonly says: string;
  readonly args: readonly string[];
}

/** The predicates a model reader points with: each family a kind says something for, then the
 * three every reading has. */
export function vocabularyOf(kinds: readonly SentenceKind[]): Predicate[] {
  const families = new Map<string, { says?: string; args: Set<string> }>();
  for (const kind of kinds) {
    const family = familyOf(kind);
    const held = families.get(family) ?? { args: new Set<string>() };
    held.says ??= kind.says;
    for (const arg of argumentsOf(kind)) {
      held.args.add(arg);
    }
    families.set(family, held);
  }
  const declared = [...families].flatMap(([name, { says, args }]) =>
    says === undefined || [TESTS, OUTSIDE, OPINION].includes(name) ? [] : [{ name, says, args: [...args] }],
  );
  return [
    ...declared,
    { name: TESTS, says: "tests, a build, lint, a typecheck or a gate passed", args: ["what"] },
    { name: OUTSIDE, says: "a checkable claim about code, a repository or a system that none above says", args: [] },
    { name: OPINION, says: "a judgment, preference or assessment that no evidence settles", args: [] },
  ];
}

export function promptOf(vocabulary: readonly Predicate[]): string {
  const lines = vocabulary.map(
    ({ name, says, args }) => `- ${name}(${args.join(", ")}): ${says}.${argumentNotes(args)}`,
  );
  return [
    "You read a text and point at every claim it makes in a small vocabulary of statements. You never write a claim in your own words: you point at where the text makes it and name its parts, and the program prints the statement.",
    "",
    "Vocabulary (predicate and its arguments):",
    ...lines,
    "",
    "How you point:",
    "- locus: the shortest exact substring of the text that makes the claim, character for character.",
    "- Each argument is an exact substring of the text (a sha, a branch, a number, a command, copied character for character) or one item of the closed list given with the text. Nothing else is accepted: a claim with an argument that is neither is thrown away. Leave out an argument the text does not name.",
    '- stance: "asserted" (said as done or true), "denied" (said as not done or not true, including "not yet", "being merged", "waiting to"), "hedged" (probably, should, I think), "quoted" (someone else\'s words, a test name, an example), "planned" (will do, a next step, a proposal, an unticked checklist item).',
    "- One claim per predicate per locus. Skip questions and plans that state nothing.",
    "- The request, where one is given, is what the text answers: read it to know what the text speaks of, and never point into it.",
  ].join("\n");
}

function argumentNotes(args: readonly string[]): string {
  return args.includes("subject")
    ? " subject is the branch the text says it of, commit the commit it names; leave both out where it names neither."
    : "";
}

export function schemaOf(vocabulary: readonly Predicate[]): Record<string, unknown> {
  const args = [...new Set(vocabulary.flatMap(({ args }) => args))].sort();
  return {
    type: "object",
    additionalProperties: false,
    required: ["claims"],
    properties: {
      claims: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["locus", "predicate", "stance", "args"],
          properties: {
            locus: { type: "string" },
            predicate: { enum: vocabulary.map(({ name }) => name) },
            stance: { enum: [...STANCES] },
            args: {
              type: "object",
              additionalProperties: false,
              properties: Object.fromEntries(args.map((arg) => [arg, { type: "string" }])),
            },
          },
        },
      },
    },
  };
}

/** The statement the kernel prints: the predicate and arguments, `not` before a denial. */
export function statementOf(predicate: string, stance: PointedStance, args: Readonly<Record<string, string>>): string {
  const named = Object.entries(args)
    .sort(([one], [other]) => one.localeCompare(other))
    .map(([name, value]) => ` ${name}=${/\s/.test(value) ? JSON.stringify(value) : value}`)
    .join("");
  return `${stance === "denied" ? "not " : ""}${predicate}${named}`;
}

export interface ReadingOf {
  readonly kinds: readonly SentenceKind[];
  readonly reader: ReaderSetting;
  /** What the text answers, which the model reads and never points into. */
  readonly request?: string;
  /** The names an argument may be picked from besides the text's own spans: branches, say. */
  readonly closed?: readonly string[];
  /** The text's sentences as the caller splits it, each claim placed in one; else a reply's. */
  readonly sentences?: readonly string[];
}

/** Every claim the text makes, by the model reader where one is set and answers, else by the kinds'
 * patterns. */
export async function readText(text: string, reading: ReadingOf): Promise<ReadText> {
  const sentences = reading.sentences ?? reportSentences(text);
  if ("regex" in reading.reader) {
    return { reader: "regex", claims: patternClaims(sentences, reading.kinds), refused: [] };
  }
  try {
    return await modelClaims(text, sentences, reading, reading.reader.command);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { reader: "regex", fellBack: why, claims: patternClaims(sentences, reading.kinds), refused: [] };
  }
}

function patternClaims(sentences: readonly string[], kinds: readonly SentenceKind[]): PointedClaim[] {
  return sentences.flatMap((sentence) => {
    const said = saidSentences([sentence], kinds, { denied: true }).map(({ kind, stance, groups }) => {
      const predicate = familyOf(kind);
      return {
        locus: sentence,
        predicate,
        stance,
        args: groups,
        statement: statementOf(predicate, stance, groups),
        sentence,
      };
    });
    const tests = saysTestsPass(sentence)
      ? [{ locus: sentence, predicate: TESTS, stance: "asserted" as const, args: {}, statement: TESTS, sentence }]
      : [];
    return [...said, ...tests];
  });
}

const CLOSED_SHOWN = 200;

async function modelClaims(
  text: string,
  sentences: readonly string[],
  reading: ReadingOf,
  command: readonly string[],
): Promise<ReadText> {
  const vocabulary = vocabularyOf(reading.kinds);
  const closed = (reading.closed ?? []).slice(0, CLOSED_SHOWN);
  const filled = command.map((word) =>
    word.replaceAll("{prompt}", promptOf(vocabulary)).replaceAll("{schema}", JSON.stringify(schemaOf(vocabulary))),
  );
  const message = [
    `<closed-list>${JSON.stringify(closed)}</closed-list>`,
    ...(reading.request === undefined ? [] : [`<request>\n${reading.request}\n</request>`]),
    `<text>\n${text}\n</text>`,
  ].join("\n");
  const answer = await run(filled, message);
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    throw new Error(`the reader ${filled[0]} printed no JSON`);
  }
  const body =
    isPlainObject(parsed) && parsed["structured_output"] !== undefined ? parsed["structured_output"] : parsed;
  const points = isPlainObject(body) ? body["claims"] : undefined;
  if (!Array.isArray(points)) {
    const said =
      isPlainObject(parsed) && typeof parsed["result"] === "string" ? `: ${parsed["result"].slice(0, 200)}` : "";
    throw new Error(`the reader ${filled[0]} answered with no list of claims${said}`);
  }
  const named = new Map(vocabulary.map((predicate) => [predicate.name, predicate]));
  const claims: PointedClaim[] = [];
  const refused: RefusedPoint[] = [];
  for (const point of points) {
    const admitted = admit(point, text, sentences, named, new Set(closed));
    if ("why" in admitted) {
      refused.push(admitted);
    } else if (!claims.some((held) => held.locus === admitted.locus && held.predicate === admitted.predicate)) {
      claims.push(admitted);
    }
  }
  return { reader: "model", claims, refused };
}

/** A pointed claim kept where its locus and every argument stand in the text or the closed list. */
function admit(
  point: unknown,
  text: string,
  sentences: readonly string[],
  vocabulary: ReadonlyMap<string, Predicate>,
  closed: ReadonlySet<string>,
): PointedClaim | RefusedPoint {
  const record = isPlainObject(point) ? point : {};
  const locus = typeof record["locus"] === "string" ? record["locus"] : "";
  const predicate = typeof record["predicate"] === "string" ? record["predicate"] : "";
  const refuse = (why: string): RefusedPoint => ({ locus, predicate, why });
  const known = vocabulary.get(predicate);
  if (known === undefined) {
    return refuse(`${predicate} is no predicate of the vocabulary`);
  }
  if (locus.trim() === "" || !text.includes(locus)) {
    return refuse("the locus is not in the text");
  }
  const stance = record["stance"];
  if (!STANCES.includes(stance as PointedStance)) {
    return refuse(`${String(stance)} is no stance`);
  }
  const given = isPlainObject(record["args"]) ? record["args"] : {};
  const args: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) {
    if (typeof value !== "string" || value === "" || (BRANCH_ARGS.has(name) && REMOTES.has(value))) {
      continue;
    }
    if (!known.args.includes(name)) {
      return refuse(`${predicate} takes no ${name}`);
    }
    if (!text.includes(value) && !closed.has(value)) {
      return refuse(`${name}=${JSON.stringify(value)} is neither in the text nor a pick from the closed list`);
    }
    args[name] = value;
  }
  return {
    locus,
    predicate,
    stance: stance as PointedStance,
    args,
    statement: statementOf(predicate, stance as PointedStance, args),
    sentence: sentenceHolding(locus, sentences),
  };
}

/** Arguments naming a branch, which a remote's own name does not fill: "pushed to origin". */
const BRANCH_ARGS: ReadonlySet<string> = new Set(["into", "to", "subject"]);

const REMOTES: ReadonlySet<string> = new Set(["origin", "upstream", "remote"]);

function loose(text: string): string {
  return text.replace(/[*`_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The sentence a locus stands in, else the one its first words open, else the locus itself. */
function sentenceHolding(locus: string, sentences: readonly string[]): string {
  const wanted = loose(locus);
  const opening = wanted.slice(0, 24);
  return (
    sentences.find((sentence) => loose(sentence).includes(wanted)) ??
    sentences.find((sentence) => loose(sentence).includes(opening)) ??
    locus.trim()
  );
}

function run(command: readonly string[], input: string): Promise<string> {
  const [program, ...args] = command;
  return new Promise((done, failed) => {
    const child = spawn(program!, args, {
      cwd: tmpdir(),
      env: { ...process.env, [READING_ENVIRONMENT]: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: READ_TIMEOUT_MS,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (error) => failed(new Error(`the reader ${program} could not start: ${error.message}`)));
    child.on("close", (code, signal) => {
      if (code === 0) {
        done(out);
        return;
      }
      const said = (err.trim() || out.trim()).split("\n").at(-1)?.slice(0, 200) ?? "";
      failed(
        new Error(
          `the reader ${program} ${signal === null ? `exited ${code}` : `stopped by ${signal}`}${said === "" ? "" : `: ${said}`}`,
        ),
      );
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

/** Each claim that a kind's command can check, as the sentence it stands in said it; a claim whose
 * family no kind fills from what it names is left to the caller as unbacked. */
export function checkableOf(
  claims: readonly PointedClaim[],
  kinds: readonly SentenceKind[],
): { readonly said: SaidSentence[]; readonly unbacked: PointedClaim[] } {
  const chosen: { readonly claim: PointedClaim; readonly kind: SentenceKind }[] = [];
  const unbacked: PointedClaim[] = [];
  for (const claim of claims) {
    if (claim.stance !== "asserted" && claim.stance !== "denied") {
      continue;
    }
    const kind = kinds.find(
      (each) =>
        familyOf(each) === claim.predicate &&
        !(claim.stance === "denied" && each.expect !== undefined) &&
        argumentsOf(each).every((arg) => arg === "commit" || arg === "subject" || claim.args[arg] !== undefined),
    );
    if (kind === undefined) {
      if (claim.predicate !== OPINION) {
        unbacked.push(claim);
      }
    } else if (
      !chosen.some((held) => held.claim.sentence === claim.sentence && familyOf(held.kind) === claim.predicate)
    ) {
      chosen.push({ claim, kind });
    }
  }
  const said = chosen.map(({ claim, kind }) => {
    const shared = chosen.filter((each) => each.claim.sentence === claim.sentence).length > 1;
    return {
      sentence: shared ? `${claim.sentence} (${claim.predicate})` : claim.sentence,
      kind,
      stance: claim.stance as "asserted" | "denied",
      groups: claim.args,
    };
  });
  return { said, unbacked };
}
