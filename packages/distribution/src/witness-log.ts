import { familyOf, type SaidSentence } from "./sentences.js";

/** One thing a witness log records as done: where it was logged, its place there, the family of
 * sentence it can back, the words it ran with and how it answered. */
export interface WitnessedAction {
  readonly source: string;
  readonly id: string;
  readonly family: string;
  readonly command: string;
  readonly words: readonly string[];
  readonly exitCode: number | null;
}

/** The commands a log holds, in order, each with how it exited. */
export interface LoggedCommand {
  readonly command: string;
  readonly exitCode: number | null;
}

/** Which family of sentence a logged command can back, by what it does. */
const FAMILIES: readonly { readonly family: string; readonly does: RegExp }[] = [
  { family: "merged", does: /^git\s+(?:-C\s+\S+\s+)?merge\b(?!-base)/ },
  { family: "pushed", does: /^git\s+(?:-C\s+\S+\s+)?push\b/ },
  { family: "pull", does: /^gh\s+(?:pr\s+create\b|api\s+.*\/pulls\b.*(?:-X\s*POST|--method\s+POST|-f\s+title=))/ },
  { family: "ci", does: /^gh\s+(?:run\s+(?:watch|view)\b|api\s+.*\/check-runs\b)/ },
  { family: "checkout", does: /^git\s+(?:-C\s+\S+\s+)?(?:checkout|switch)\b/ },
];

/** A shell line's commands, split where it chains them. */
function commandsOf(line: string): string[] {
  return line
    .split(/\s*(?:&&|\|\||;|\n)\s*/)
    .map((part) => part.trim().replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter((part) => part !== "");
}

/** Every action a log of commands shows, each named by its command's place in the log. */
export function admittedActions(source: string, logged: readonly LoggedCommand[]): WitnessedAction[] {
  return logged.flatMap(({ command, exitCode }, at) =>
    commandsOf(command).flatMap((part) => {
      const found = FAMILIES.find(({ does }) => does.test(part));
      return found === undefined
        ? []
        : [
            {
              source,
              id: `${source}#${at + 1}`,
              family: found.family,
              command: part,
              words: part.split(/\s+/),
              exitCode,
            },
          ];
    }),
  );
}

/** The families of action that can back a sentence's family: a branch pushed holds what landed. */
const BACKED_BY: Readonly<Record<string, readonly string[]>> = {
  merged: ["merged", "pushed"],
  pushed: ["pushed"],
  pull: ["pull"],
  ci: ["ci"],
};

function names(action: WitnessedAction, branch: string): boolean {
  return action.words.some((word) => word === branch || word.endsWith(`:${branch}`) || word.endsWith(`/${branch}`));
}

/** The action of the log that backs a sentence: of a family that can, exited 0, and landing on the
 * branch the sentence names, a merge by the checkout before it; the last such. */
export function backingOf(said: SaidSentence, actions: readonly WitnessedAction[]): WitnessedAction | undefined {
  const families = BACKED_BY[familyOf(said.kind)] ?? [];
  const branch = said.groups["into"] ?? said.groups["to"];
  return actions.findLast((action, at) => {
    if (!families.includes(action.family) || action.exitCode !== 0) {
      return false;
    }
    if (branch === undefined) {
      return true;
    }
    const checkedOut = actions.slice(0, at).findLast((each) => each.family === "checkout");
    return (
      names(action, branch) || (action.family === "merged" && checkedOut !== undefined && names(checkedOut, branch))
    );
  });
}
