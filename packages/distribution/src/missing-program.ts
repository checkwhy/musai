import { join } from "node:path";
import type { RunObservation, RunRecipe } from "@musai/records";
import { BinaryNotFoundError, isContainerImageSubstrate, isToolName, printable, resolveBinaries } from "@musai/run";

/** The exits a shell reports a program it could not find or could not execute by. */
const EXITS_NOT_FOUND = new Set([126, 127]);

/** How a shell, `env`, node, Python, a package manager or a container engine reports a program it
 * could not find; Python's names a file, so a name with a path or an extension is not taken. */
const NAMED_MISSING: readonly RegExp[] = [
  /\bspawn (\S+) ENOENT\b/,
  /\bFileNotFoundError: \[(?:Errno|WinError) 2\] [^:\n]*: '([^'/\\\n]+?)(?<!\.[A-Za-z]{1,5})'/,
  /\bzsh: command not found: (\S+)/,
  /\bfish: Unknown command:? '?([^\s']+)/,
  /\bThe term '([^']+)' is not recognized as/,
  /\benv: ['‘]?([^\s'’:]+)['’]?: No such file or directory/,
  /(?:^|\n)(?:\S+: )*(?:line \d+: )?([^\s:]+): (?:command )?not found/,
  /\bexec: "([^"]+)": executable file not found/,
  /(?:^|\n)(?:\S+\/)?(?:sh|bash|dash|ksh|zsh): (?:line )?(?:\d+: )?([^\s:/]+): No such file or directory/,
  /\bexecutable file `([^`]+)` not found/,
];

/** pnpm and npm run a package script through `sh` and report only the lifecycle's failure. */
const SCRIPT_SHELL_FAILED = /\bELIFECYCLE\b/;

/** What holds a failed run's programs: the PATH its run was handed, or the image it ran in,
 * which keeps its own PATH. */
export type ProgramHolder = { readonly declared: ReadonlySet<string> } | { readonly image: string };

/** Who holds the programs of a run: its image where it was held in a container, else the
 * programs its run resolved. */
export function programHolderOf(run: {
  readonly recipe: RunRecipe;
  readonly observation: Pick<RunObservation, "isolationHeld" | "binaries">;
}): ProgramHolder {
  const image = run.recipe.substrates.find(isContainerImageSubstrate)?.uri;
  if (image !== undefined && run.observation.isolationHeld === "container") {
    return { image };
  }
  return { declared: new Set(run.observation.binaries.map((binary) => binary.name)) };
}

/** The program a run seems to have missed, `undefined` where only its exit says one was, or
 * `null` where nothing says one was. */
export function missingProgramOf(exitCode: number, output: string, holder: ProgramHolder): string | undefined | null {
  const declared = "declared" in holder ? holder.declared : new Set<string>();
  const named = NAMED_MISSING.map((shape) => shape.exec(output)?.[1]).find((name) => name !== undefined);
  // An image holds the sh a package script runs in whenever it holds the package manager.
  const scriptShell = "declared" in holder && SCRIPT_SHELL_FAILED.test(output) && !declared.has("sh");
  const guess = named ?? (scriptShell ? "sh" : undefined);
  if (guess !== undefined && declared.has(guess)) {
    return null;
  }
  if (guess === undefined && !EXITS_NOT_FOUND.has(exitCode)) {
    return null;
  }
  return guess;
}

/** Where a program is on this machine's own `PATH`, `null` where it is on none, or `undefined`
 * where nobody looked. */
export type FoundHere = (program: string) => string | null | undefined;

/** A hint naming the program a run seems to have missed, who lacks it, and whether this machine
 * holds it, or `null`. */
export function missingProgramHint(
  exitCode: number,
  output: string,
  holder: ProgramHolder,
  foundHere: FoundHere = () => undefined,
): string | null {
  const guess = missingProgramOf(exitCode, output, holder);
  if (guess === null) {
    return null;
  }
  const program = guess === undefined ? "." : `: ${guess}?`;
  // A command that negates its last step exits 0 exactly when that step was not found.
  const lead = exitCode === 0 ? "the run exited 0, but its output suggests" : `exit ${exitCode} and its output suggest`;
  if ("image" in holder) {
    return (
      `${lead} a program missing from the image ${holder.image}${program} A run in a container ` +
      "keeps its image's own PATH, which --tool and tools.json do not reach: use an image that holds it."
    );
  }
  const here = guess === undefined ? undefined : foundHere(guess);
  if (here === null) {
    return (
      `${lead} a program missing from the declared PATH${program} No directory on this machine's PATH ` +
      `holds ${guess} either, so the claim cannot be checked here: install ${guess}, or check where it is.`
    );
  }
  if (here !== undefined) {
    return (
      `${lead} a program missing from the declared PATH${program} ${guess} is on this machine, at ` +
      `${here}, and the claim does not declare it, so the run was not handed it: check again naming it, ` +
      `tool: ["${guess}"] over MCP (--tool ${guess}).`
    );
  }
  return (
    `${lead} a program missing from the declared PATH${program} Name it with --tool (tool over MCP), ` +
    "which the claim's recipe declares."
  );
}

/** Where `program` is on this process's own `PATH`, or `null` where it is on none. */
export async function programHere(program: string): Promise<string | null> {
  try {
    const [found] = await resolveBinaries([program]);
    return join(found!.directory, program);
  } catch (error) {
    if (error instanceof BinaryNotFoundError) {
      return null;
    }
    throw error;
  }
}

/** The hint `missingProgramHint` gives, having looked for the program on this machine. */
export async function missingProgramHere(
  exitCode: number,
  output: string,
  holder: ProgramHolder,
): Promise<string | null> {
  const guess = missingProgramOf(exitCode, output, holder);
  const here = typeof guess === "string" && !("image" in holder) ? await programHere(guess) : undefined;
  return missingProgramHint(exitCode, output, holder, () => here);
}

/** Why a run that looked for undeclared programs this machine holds decides nothing: its answer
 * may be only their absence. */
export function missedProgramsDetail(found: readonly { readonly name: string; readonly path: string }[]): string {
  return `undecided: the run looked for ${found.map(({ name, path }) => `${name} (${printable(path)})`).join(", ")}, which the claim did not declare, so its answer may be only that program's absence`;
}

/** Why a failing receipt reads undecided, where its output names a program it was not handed and
 * this machine holds, so every call reading it answers alike; else `undefined`. */
export async function missedProgramOf(run: {
  readonly recipe: RunRecipe;
  readonly observation: Pick<RunObservation, "isolationHeld" | "binaries" | "exitCode" | "output">;
}): Promise<string | undefined> {
  const { exitCode, output } = run.observation;
  const holder = programHolderOf(run);
  if (exitCode === 0 || typeof output !== "string" || "image" in holder) {
    return undefined;
  }
  const name = missingProgramOf(exitCode, output, holder);
  const path = typeof name === "string" && isToolName(name) ? await programHere(name) : null;
  return path === null ? undefined : missedProgramsDetail([{ name: name as string, path }]);
}
