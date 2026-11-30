import { isPlainObject, TrustFileError } from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";

export const SENTENCES_CONFIG_KEY = "sentences";

/** A kind of sentence an agent's report says, and the command backing one; its words fill
 * `{group}`, `{ref:group}`, `{remote:group}`, `{head}`, `{upstream}` and `{github}`. */
export interface SentenceKind {
  readonly name: string;
  readonly pattern: string;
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
    pattern: String.raw`\bmerged\b.*?\b(?:in)?to\s+(?:the\s+)?${branch("into")}`,
    command: ["git", "merge-base", "--is-ancestor", "{head}", "{ref:into}"],
  },
  {
    name: "pushed/to",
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
  const { pattern, command } = raw;
  if (typeof pattern !== "string" || !Array.isArray(command) || command.length === 0) {
    return refuse(`${name} needs a pattern and a command, or off: true`, commit);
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
    new RegExp(pattern, "i");
  } catch {
    return refuse(`${name}'s pattern is no regular expression`, commit);
  }
  return {
    name,
    pattern,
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

/** A sentence of a report, the kind it matched and what its pattern's groups caught. */
export interface SaidSentence {
  readonly sentence: string;
  readonly kind: SentenceKind;
  readonly groups: Readonly<Record<string, string>>;
}

const NEGATED = /\b(?:not|never|yet to|haven't|hasn't|didn't|couldn't|can't|cannot)\b|n't\b/i;

/** A kind's family, its name up to a slash: a sentence is backed once per family it matches. */
export function familyOf(kind: SentenceKind): string {
  return kind.name.split("/")[0]!;
}

/** Each sentence a kind matches, backed once per family it matches; a negated one says none. */
export function saidSentences(sentences: readonly string[], kinds: readonly SentenceKind[]): SaidSentence[] {
  return sentences.flatMap((sentence) => {
    if (NEGATED.test(sentence)) {
      return [];
    }
    const matched = kinds.flatMap((kind) => {
      const found = new RegExp(kind.pattern, "i").exec(sentence);
      return found === null ? [] : [{ kind, found }];
    });
    const families = new Set<string>();
    const distinct = matched.filter(({ kind }) => {
      const family = familyOf(kind);
      return !families.has(family) && families.add(family) !== undefined;
    });
    return distinct.map(({ kind, found }) => ({
      sentence: distinct.length === 1 ? sentence : `${sentence} (${familyOf(kind)})`,
      kind,
      groups: Object.fromEntries(
        Object.entries(found.groups ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
    }));
  });
}

/** What the command's words need from the repository the report was made in. */
export interface RefLookup {
  readonly head: () => Promise<string | undefined>;
  readonly branch: () => Promise<string | undefined>;
  readonly upstream: () => Promise<string | undefined>;
  readonly exists: (ref: string) => Promise<boolean>;
  /** The `owner/name` of the GitHub repository origin points at. */
  readonly github: () => Promise<string | undefined>;
}

const PLACEHOLDER = /\{(?:(ref|remote):)?(\w+)\}/g;

type Filled = { readonly value: string } | { readonly missing: string };

/** The command a said sentence runs, or what it names that this repository does not hold. */
export async function commandOf(
  said: SaidSentence,
  lookup: RefLookup,
): Promise<{ readonly command: string[] } | { readonly unfilled: string }> {
  const command: string[] = [];
  for (const word of said.kind.command) {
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
    const head = await lookup.head();
    return head === undefined ? { missing: "there is no commit here" } : { value: head };
  }
  if (form === undefined && name === "upstream") {
    return upstreamOf(lookup);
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
  const remote = `origin/${said}`;
  for (const ref of form === "ref" ? [said, remote] : [remote, said]) {
    if (await lookup.exists(ref)) {
      return { value: ref };
    }
  }
  return { missing: `no branch ${said} is here, locally or on origin` };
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
