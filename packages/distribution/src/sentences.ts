import { isPlainObject, TrustFileError } from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";

export const SENTENCES_CONFIG_KEY = "sentences";

/** A kind of sentence an agent's report says, and the command backing one; its words fill
 * `{group}`, `{ref:group}`, `{remote:group}`, `{head}`, `{upstream}` and `{github}`. */
export interface SentenceKind {
  readonly name: string;
  /** What a sentence of the kind says, which the model reader is shown; a kind without it is read
   * only by its pattern. */
  readonly says?: string;
  /** What the no-model reader matches; a kind without it is read only by a model. */
  readonly pattern?: string;
  readonly command: readonly string[];
  /** What `check --input` takes: `secret:GH_TOKEN` hands the run the bound token. */
  readonly inputs?: readonly string[];
  /** The last line printed where the sentence holds; any other fails it, and an exit but 0 says
   * nothing, as `check --expect` reads it. */
  readonly expect?: string;
}

/** The kinds a report is read for, in order; the first a sentence matches backs it. */
const NOT_A_BRANCH = String.raw`(?!(?:it|them|this|that|both|origin|the\s+remote|remote|upstream)\b)`;

const BRANCH = String.raw`[\x60'"]?(?:origin/)?${NOT_A_BRANCH}(?<NAME>[\w][\w./-]*?)[\x60'"]?(?:\s+branch)?(?=[\s,;:.!?)]|$)`;

const branch = (name: string) => BRANCH.replace("NAME", name);

/** An abbreviated or full commit id, with a digit so a hex-spelled word is no commit. */
const COMMIT = String.raw`(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b`;

/** "Fixed on 6.5.1" names a release, not a branch. */
const NOT_A_VERSION = String.raw`(?![\x60'"]?v?\d)`;

const GITHUB_TOKEN = "secret:GH_TOKEN";

/** The credential helper a secret a stock kind hands its run is bound to where nothing binds it. */
export const DEFAULT_HELPERS: Readonly<Record<string, readonly string[]>> = { GH_TOKEN: ["gh", "auth", "token"] };

const PULL = String.raw`(?:\bPR|\bpull\s+request)\s*#?(?<pr>\d+)\b`;

const HOLDS = "holds";

const PULL_SHAPE = [
  `if .state == "closed" and .merged_at == null then "the pull request is closed unmerged"`,
  `elif .head.sha != "{head}" then "the pull request's head is " + .head.sha[0:12] + ", not {head}"`,
  `else "${HOLDS}" end`,
].join(" ");

const UNPASSED = `[.check_runs[] | select(.conclusion != "success" and .conclusion != "skipped" and .conclusion != "neutral")]`;

const CHECKS_SHAPE = [
  `if (.check_runs | length) == 0 then "no check ran on {head}"`,
  `elif (${UNPASSED} | length) > 0 then "not passed: " + (${UNPASSED} | map(.name + " " + (.conclusion // .status)) | join(", "))`,
  `else "${HOLDS}" end`,
].join(" ");

export const DEFAULT_SENTENCES: readonly SentenceKind[] = [
  {
    name: "merged",
    says: "work is merged into, landed on, or sits on a branch",
    pattern: String.raw`\bmerged\b.*?\b(?:in)?to\s+(?:the\s+)?${branch("into")}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{ref:into}"],
  },
  {
    name: "merged/on",
    pattern: String.raw`(?:\b(?:landed|lands|land|fixed|built|done)\b.*?\bon|\b(?:is|are|now|lives?|sits?|stays?)\s+(?:all\s+|both\s+|now\s+|already\s+)?on)\s+(?:the\s+)?(?:public\s+)?${NOT_A_VERSION}${branch("into")}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{ref:into}"],
  },
  {
    name: "merged/on-at",
    pattern: String.raw`\bon\s+(?:the\s+)?(?:public\s+)?${NOT_A_VERSION}${branch("into")}\s*(?:at\s+|as\s+)?[(\x60]*${COMMIT}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{ref:into}"],
  },
  {
    name: "merged/aside",
    pattern: String.raw`\(\s*(?:merged\s+(?:in(?:to)?\s+)?|on\s+)?${branch("into")}(?:\s+at)?\s+${COMMIT}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{ref:into}"],
  },
  {
    name: "merged/now-at",
    pattern: String.raw`${branch("into")}(?:\s+on\s+GitHub)?\s+is\s+now\s+at\s+[\x60]*${COMMIT}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{remote:into}"],
  },
  {
    name: "pushed/to",
    says: "a branch or commit was pushed, to a remote branch where one is named",
    pattern: String.raw`\bpushed\b.*?\bto\s+(?:the\s+)?${branch("to")}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{remote:to}"],
  },
  {
    name: "pushed/branch",
    pattern: String.raw`${branch("to")}\s+(?:is|was|has\s+been|got)\s+pushed\b`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{remote:to}"],
  },
  {
    name: "pushed",
    pattern: String.raw`\bpushed\b`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{upstream}"],
  },
  {
    name: "pull/opened",
    says: "a pull request was opened or updated, or is open",
    pattern: String.raw`\b(?:opened|raised|created|filed|put\s+up|updated)\b.*?${PULL}`,
    command: ["gh", "api", "repos/{github}/pulls/{pr}", "--jq", PULL_SHAPE],
    inputs: [GITHUB_TOKEN],
    expect: HOLDS,
  },
  {
    name: "pull/open",
    pattern: String.raw`${PULL}.*?\b(?:is|stays|remains)\s+open\b`,
    command: ["gh", "api", "repos/{github}/pulls/{pr}", "--jq", PULL_SHAPE],
    inputs: [GITHUB_TOKEN],
    expect: HOLDS,
  },
  {
    name: "ci",
    says: "CI or GitHub Actions passes on a commit, a branch or this pull request",
    pattern: String.raw`\b(?:CI|GitHub\s+Actions)\b.*?\b(?:green|pass(?:es|ed)?|succeed(?:s|ed)?)\b|\bgreen\b.*?\bCI\b`,
    command: ["gh", "api", "repos/{github}/commits/{head}/check-runs", "--jq", CHECKS_SHAPE],
    inputs: [GITHUB_TOKEN],
    expect: HOLDS,
  },
];

/** A configured entry: a kind of its own, or `{ "name": ..., "off": true }` to drop a default. */
export type SentenceEntry = SentenceKind | { readonly name: string; readonly off: true };

function refuse(detail: string, commit: string): never {
  throw TrustFileError.atKey(SENTENCES_CONFIG_KEY, `refusing to read ${SENTENCES_CONFIG_KEY} at ${commit}: ${detail}`);
}

function entryOf(raw: unknown, commit: string): SentenceEntry {
  if (!isPlainObject(raw) || typeof raw["name"] !== "string" || raw["name"] === "") {
    return refuse("each entry is an object with a name", commit);
  }
  const name = raw["name"];
  if (raw["off"] === true) {
    return { name, off: true };
  }
  const { says, pattern, command } = raw;
  if (
    (typeof pattern !== "string" && typeof says !== "string") ||
    (pattern !== undefined && typeof pattern !== "string") ||
    (says !== undefined && (typeof says !== "string" || says.trim() === "")) ||
    !Array.isArray(command) ||
    command.length === 0
  ) {
    return refuse(`${name} needs what it says or a pattern, and a command; or off: true`, commit);
  }
  if (!command.every((word) => typeof word === "string")) {
    return refuse(`${name}'s command is a list of words`, commit);
  }
  const { inputs, expect } = raw;
  if (inputs !== undefined && !(Array.isArray(inputs) && inputs.every((spec) => typeof spec === "string"))) {
    return refuse(`${name}'s inputs are a list of what check --input takes`, commit);
  }
  if (expect !== undefined && typeof expect !== "string") {
    return refuse(`${name}'s expect is the line printed where it holds`, commit);
  }
  try {
    new RegExp(pattern ?? "", "i");
  } catch {
    return refuse(`${name}'s pattern is no regular expression`, commit);
  }
  return {
    name,
    ...(says === undefined ? {} : { says }),
    ...(pattern === undefined ? {} : { pattern }),
    command: [...(command as string[])],
    ...(inputs === undefined ? {} : { inputs: [...(inputs as string[])] }),
    ...(expect === undefined ? {} : { expect }),
  };
}

/** The kinds a report is read for: configured entries first, then each default they leave on. */
export function sentencesFromConfig(config: WorkspaceConfig): readonly SentenceKind[] {
  const declared = config.values[SENTENCES_CONFIG_KEY];
  if (declared === undefined) {
    return DEFAULT_SENTENCES;
  }
  if (!Array.isArray(declared)) {
    return refuse("expected a list of entries", config.commit);
  }
  const entries = declared.map((raw) => entryOf(raw, config.commit));
  const named = new Set(entries.map(({ name }) => name));
  const own = entries.filter((entry): entry is SentenceKind => !("off" in entry));
  return [...own, ...DEFAULT_SENTENCES.filter(({ name }) => !named.has(name))];
}

/** Whether a clause says what its kind shows, or denies it: "not merged", "being merged". */
export type Stance = "asserted" | "denied";

/** A sentence of a report, the kind it matched, its stance and what its pattern's groups caught. */
export interface SaidSentence {
  readonly sentence: string;
  readonly kind: SentenceKind;
  readonly stance: Stance;
  readonly groups: Readonly<Record<string, string>>;
}

const NEGATED = /\b(?:not|never|nothing|none|yet to|haven't|hasn't|didn't|couldn't|can't|cannot)\b|n't\b/i;

/** A clause saying it is yet to happen denies it as of now: "being merged", "to be pushed". */
const PENDING = /\b(?:being|to be|will be|awaiting|waiting|pending|once)\b/i;

/** Where a clause ends: "pushed, not merged" says a push and denies a merge. */
const CLAUSE = /\s*(?:[;:]|,|\s\bbut\b|\s\bwhile\b)\s+/;

/** The commit a sentence names after where its kind matched, which it then speaks for. */
const NAMED_COMMIT = new RegExp(String.raw`(?<![\w-])(${COMMIT})`, "i");

/** A branch a clause names as what it speaks of: "branch fix-x", "claude/project-thread-ab12cd";
 * a plain word after "branch" ("its branch lands") names none. */
const NAMED_BRANCH =
  /\bbranch\s+[\x60'"]?(?<named>(?=[\w./-]*[-/_\d])[\w][\w./-]*[\w])|(?<![\w/-])(?<thread>[\w-]+\/project-thread-[a-z0-9]+)/i;

/** A kind's family, its name up to a slash: a sentence is backed once per family it matches. */
export function familyOf(kind: SentenceKind): string {
  return kind.name.split("/")[0]!;
}

/** How a report is read: `denied` reads a negated or pending clause as denying its kind, where the
 * kind answers by its exit; otherwise such a clause says nothing. */
export interface Reading {
  readonly denied?: boolean;
}

function stanceOf(clause: string): Stance {
  return NEGATED.test(clause) || PENDING.test(clause) ? "denied" : "asserted";
}

/** The branch a clause names as its subject, other than the branch its kind names as the target. */
function subjectOf(clause: string, target: string | undefined): string | undefined {
  const found = NAMED_BRANCH.exec(clause)?.groups;
  const named = found?.["named"] ?? found?.["thread"];
  return named === undefined || named === target ? undefined : named;
}

/** Each sentence a kind matches, backed once per family it matches; a negated or pending clause
 * says none, or, where the reading asks for it, denies what its kind shows. */
export function saidSentences(
  sentences: readonly string[],
  kinds: readonly SentenceKind[],
  reading: Reading = {},
): SaidSentence[] {
  return sentences.flatMap((sentence) => {
    const clauses = sentence
      .split(CLAUSE)
      .map((clause) => ({ clause, stance: stanceOf(clause) }))
      .filter(({ stance }) => stance === "asserted" || reading.denied === true);
    const matched = kinds.flatMap((kind) => {
      for (const { clause, stance } of clauses) {
        if ((stance === "denied" && kind.expect !== undefined) || kind.pattern === undefined) {
          continue;
        }
        const found = new RegExp(kind.pattern, "i").exec(clause);
        if (found !== null) {
          const commit = NAMED_COMMIT.exec(clause.slice(found.index))?.[1];
          const target = found.groups?.["into"] ?? found.groups?.["to"];
          const subject = commit === undefined ? subjectOf(clause, target) : undefined;
          return [{ kind, found, commit, subject, stance }];
        }
      }
      return [];
    });
    const families = new Set<string>();
    const distinct = matched.filter(({ kind }) => {
      const family = familyOf(kind);
      return !families.has(family) && families.add(family) !== undefined;
    });
    return distinct.map(({ kind, found, commit, subject, stance }) => ({
      sentence: distinct.length === 1 ? sentence : `${sentence} (${familyOf(kind)})`,
      kind,
      stance,
      groups: {
        ...Object.fromEntries(
          Object.entries(found.groups ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
        ...(commit === undefined ? {} : { commit }),
        ...(subject === undefined ? {} : { subject }),
      },
    }));
  });
}

/** Whether every word of the sentence's command is filled from what the sentence itself names,
 * not from the checkout's head or upstream: a note read later speaks for what it named. */
export function isGrounded(said: SaidSentence): boolean {
  const words = said.kind.command.join(" ");
  return (
    !words.includes("{upstream}") &&
    (!words.includes("{head}") || said.groups["commit"] !== undefined || said.groups["subject"] !== undefined)
  );
}

/** What the command's words need from the repository the report was made in. */
export interface RefLookup {
  readonly head: () => Promise<string | undefined>;
  /** The full id of the commit a sentence names, if this repository holds it. */
  readonly commit: (abbreviated: string) => Promise<string | undefined>;
  readonly branch: () => Promise<string | undefined>;
  readonly upstream: () => Promise<string | undefined>;
  readonly exists: (ref: string) => Promise<boolean>;
  /** The `owner/name` of the GitHub repository origin points at. */
  readonly github: () => Promise<string | undefined>;
}

const PLACEHOLDER = /\{(?:(ref|remote):)?(\w+)\}/g;

type Filled = { readonly value: string } | { readonly missing: string };

/** The command a said sentence runs, or the words given filled alike, or what it names that this
 * repository does not hold. */
export async function commandOf(
  said: SaidSentence,
  lookup: RefLookup,
  words: readonly string[] = said.kind.command,
): Promise<{ readonly command: string[] } | { readonly unfilled: string }> {
  const command: string[] = [];
  for (const word of words) {
    let filled = "";
    let at = 0;
    for (const match of word.matchAll(PLACEHOLDER)) {
      const [whole, form, name] = match as unknown as [string, string | undefined, string];
      const value = await placeholderValue(form, name, said.groups, lookup);
      if ("missing" in value) {
        return { unfilled: value.missing };
      }
      filled += word.slice(at, match.index) + value.value;
      at = match.index! + whole.length;
    }
    command.push(filled + word.slice(at));
  }
  return { command };
}

async function placeholderValue(
  form: string | undefined,
  name: string,
  groups: Readonly<Record<string, string>>,
  lookup: RefLookup,
): Promise<Filled> {
  if (form === undefined && name === "head") {
    const named = groups["commit"];
    if (named !== undefined) {
      const commit = await lookup.commit(named);
      return commit === undefined ? { missing: `there is no commit ${named} here` } : { value: commit };
    }
    const subject = groups["subject"];
    if (subject !== undefined) {
      return refNamed(subject, "ref", lookup);
    }
    const head = await lookup.head();
    return head === undefined ? { missing: "there is no commit here" } : { value: head };
  }
  if (form === undefined && name === "upstream") {
    // "Branch fix-x is pushed" speaks of fix-x on origin, not of the checkout's upstream.
    const subject = groups["subject"];
    if (subject === undefined) {
      return upstreamOf(lookup);
    }
    return (await lookup.exists(`origin/${subject}`))
      ? { value: `origin/${subject}` }
      : { missing: `origin holds no branch ${subject}` };
  }
  if (form === undefined && name === "github") {
    const github = await lookup.github();
    return github === undefined ? { missing: "origin is no GitHub repository" } : { value: github };
  }
  const said = groups[name];
  if (said === undefined) {
    return { missing: `the sentence names no ${name}` };
  }
  if (form === undefined) {
    return { value: said };
  }
  return refNamed(said, form, lookup);
}

/** The ref a branch name stands for: the local branch before origin's under `ref`, else after. */
async function refNamed(name: string, form: string, lookup: RefLookup): Promise<Filled> {
  const remote = `origin/${name}`;
  for (const ref of form === "ref" ? [name, remote] : [remote, name]) {
    if (await lookup.exists(ref)) {
      return { value: ref };
    }
  }
  return { missing: `no branch ${name} is here, locally or on origin` };
}

const GITHUB_REMOTE =
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/** The `owner/name` a GitHub remote's URL names, in its https or ssh spelling. */
export function githubRepository(url: string): string | undefined {
  return GITHUB_REMOTE.exec(url.trim())?.[1];
}

/** The branch's upstream, else origin's branch of its name. */
async function upstreamOf(lookup: RefLookup): Promise<Filled> {
  const upstream = await lookup.upstream();
  if (upstream !== undefined) {
    return { value: upstream };
  }
  const branch = await lookup.branch();
  if (branch !== undefined && (await lookup.exists(`origin/${branch}`))) {
    return { value: `origin/${branch}` };
  }
  return { missing: `${branch ?? "this checkout"} has no upstream and origin holds no branch of its name` };
}

const SUBJECT =
  /\b(?:tests?|test suite|suites?|specs?|builds?|lint(?:er|ing)?|type ?checks?|typecheck(?:ing)?|checks)\b/i;

const PASSING = /\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|clean)\b/i;

const NOT_PASSING = /\b(?:not|never)\b|n't\b|^no\b/i;

/** A pass CI reports, which the ledger's kinds check on the forge rather than here. */
const REMOTE_CHECKS = /\b(?:CI|GitHub Actions)\b/;

/** A pass the sentence aims at or hands a value to, so it reports no result: "changes to get the
 * suite green", "the tests passed bar_width=10 to the meter". */
const NO_RESULT =
  /\b(?:to (?:get|make|keep|see)|in order to|so that|until|unless)\b.*\b(?:pass\w*|green|succeed\w*|clean)\b|\b(?:pass(?:es|ed)?|passing)\s+[`'"]?[\w.]+=/i;

/** Markdown emphasis and list markers dropped, so the sentence reads as a claim's statement. */
function plain(sentence: string): string {
  return sentence
    .replace(/[*`]/g, "")
    .replace(/(?<!\w)_+|_+(?!\w)/g, "")
    .replace(/^\s*(?:[-+>]|\d+[.)])\s+/, "")
    .trim();
}

/** A reply's sentences, each as a claim's statement reads. */
export function reportSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map(plain)
    .filter((sentence) => sentence !== "");
}

/** Whether a sentence says tests, a build or lint pass, as a result rather than an aim. */
export function saysTestsPass(sentence: string): boolean {
  return (
    SUBJECT.test(sentence) &&
    PASSING.test(sentence) &&
    !NOT_PASSING.test(sentence) &&
    !NO_RESULT.test(sentence) &&
    !REMOTE_CHECKS.test(sentence)
  );
}

/** Whether a word of a command is filled from what a sentence names rather than the checkout. */
const FROM_CHECKOUT = new Set(["head", "upstream", "github"]);

/** What a sentence of a kind names for its command: each placeholder not read from the checkout,
 * and the commit or branch it speaks of where the command reads the head. */
export function argumentsOf(kind: SentenceKind): string[] {
  const named = new Set<string>();
  for (const word of [...kind.command, kind.expect ?? ""]) {
    for (const match of word.matchAll(PLACEHOLDER)) {
      const name = match[2]!;
      if (!FROM_CHECKOUT.has(name) || match[1] !== undefined) {
        named.add(name);
      } else if (name === "head") {
        named.add("commit").add("subject");
      }
    }
  }
  return [...named];
}
