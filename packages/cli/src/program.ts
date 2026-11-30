import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import {
  clockFromEnvironment,
  type Distribution,
  eventsSince,
  flagSpelling,
  holdsWorkspace,
  type InstalledOperations,
  installedManifests,
  installedOperations,
  installedVerbDescriptor,
  kernelCommandNames,
  LAB_COMMAND,
  locateWorkspace,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  otherBuilds,
  principalNameFromEnvironment,
  runHandler,
  type SubscriptionTrace,
  sessionFromEnvironment,
  startWorkspaceFor,
  WORKSPACE_VARIABLE,
  type Workspace,
  type WorkspaceRefusal,
  workspaceNaming,
} from "@musai/api-core";
import { exitCodeForClass, isKernelError, type KernelError, type NextCall, type ShippedModule } from "@musai/records";
import { commandLine } from "@musai/run";
import { Command, CommanderError } from "commander";
import { renderEventLine, renderProjection, renderRefusalProjection } from "./render.js";

/** A failure naming no reason is a defect: exit 1, the code the table keeps for the kernel. */
function reportFailureAsBug(error: unknown): void {
  const failure = error instanceof Error ? error : new Error(String(error));
  const debugging = (process.env["MUSAI_DEBUG"] ?? "").length > 0;
  process.stderr.write(`${debugging ? (failure.stack ?? failure.message) : failure.message}\n`);
  process.exitCode = 1;
}

/** `tty` only while standard input is an interactive terminal; a script, a hook or an agent's shell
 * is a `process`, whose answers are an agent's. The machine's user never stands for a principal. */
function terminalChannel(): Pick<OperationContext, "via" | "principalName" | "session"> {
  const session = sessionFromEnvironment();
  return {
    via: process.stdin.isTTY === true ? "tty" : "process",
    ...principalNameFromEnvironment(),
    ...(session === undefined ? {} : { session }),
  };
}

/** The command line a person or a model types for `call`, or its operation and input where no
 * verb here answers it. */
function nextCallLine(distribution: Distribution, call: NextCall): string {
  const found = [...distribution.registry.entries()].find(([, descriptor]) => descriptor.id === call.operation);
  if (found === undefined) {
    return `${call.operation} ${JSON.stringify(call.input)}`;
  }
  const [key, descriptor] = found;
  const lab = distribution.publicOperations !== undefined && !distribution.publicOperations.has(key);
  const words = [
    distribution.command ?? distribution.name,
    ...(lab ? [LAB_COMMAND] : []),
    ...(descriptor.cli.group === undefined ? [] : [descriptor.cli.group]),
    descriptor.cli.verb,
    ...descriptor.cli.positional.flatMap((name) => (call.input[name] === undefined ? [] : [String(call.input[name])])),
  ];
  for (const flag of descriptor.cli.flags) {
    const value = call.input[flag];
    if (value === undefined || value === false) {
      continue;
    }
    const spelled = `--${flagSpelling(descriptor.cli, flag)}`;
    if (value === true) {
      words.push(spelled);
    } else if (Array.isArray(value)) {
      words.push(...value.flatMap((item) => [spelled, String(item)]));
    } else {
      words.push(spelled, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
  }
  const rest = descriptor.cli.rest === undefined ? undefined : call.input[descriptor.cli.rest];
  return commandLine(Array.isArray(rest) ? [...words, "--", ...rest.map(String)] : words);
}

/** No newline under --json, so a refusal's bytes hash like a success's. */
function reportRefusal(error: KernelError, json: boolean, distribution: Distribution): void {
  const rendered = renderRefusalProjection(error, json, (call) => nextCallLine(distribution, call));
  process.stderr.write(json ? rendered : `${rendered}\n`);
  process.exitCode = exitCodeForClass(error.code);
}

/** Never stdout, which carries only the operation's own output. */
function reportRefusalToStderr(refusal: WorkspaceRefusal): void {
  console.error(`refused ${refusal.path} at ${refusal.commit}: ${refusal.reason}`);
}

/** Never stdout, which carries only the operation's output. */
function reportNoticeToStderr(notice: string): void {
  process.stderr.write(`${notice}\n`);
}

/** Never stdout, which carries only the operation's output. */
async function reportSubscriptionToStderr(trace: SubscriptionTrace): Promise<void> {
  process.stderr.write(
    `subscription ${JSON.stringify(trace.subscription)} refused ${trace.event.name}: ${JSON.stringify(trace.error.code)}: ${JSON.stringify(trace.error.message)}\n`,
  );
}

interface Globals {
  readonly workspace?: string;
  readonly scope: string;
  readonly expectHead?: string;
  readonly events?: boolean;
}

/** Streams from the beginning, since a one-shot process holds no cursor, and on stderr, since
 * stdout carries only the operation's output. */
async function streamEvents(context: OperationContext): Promise<void> {
  using opened = await openWorkspace(context);
  const { events } = await eventsSince(opened);
  for (const event of events) {
    process.stderr.write(`${renderEventLine(event)}\n`);
  }
}

/** Commander parses either spelling back to the same camelCase key. */
function kebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function flagProperty(
  descriptor: OperationDescriptor,
  flag: string,
): { type?: unknown; description?: unknown } | undefined {
  const input = descriptor.input;
  if (typeof input !== "object" || input === null) {
    return undefined;
  }
  const properties = (input as { properties?: Record<string, unknown> }).properties;
  const property = properties?.[flag];
  return typeof property === "object" && property !== null
    ? (property as { type?: unknown; description?: unknown })
    : undefined;
}

function isRequired(descriptor: OperationDescriptor, name: string): boolean {
  const input = descriptor.input;
  const required = typeof input === "object" && input !== null ? (input as { required?: unknown }).required : undefined;
  return Array.isArray(required) && required.includes(name);
}

function isBooleanFlag(descriptor: OperationDescriptor, flag: string): boolean {
  return flagProperty(descriptor, flag)?.type === "boolean";
}

/** What a flag means, as its input schema describes it, else its name. */
function flagHelp(descriptor: OperationDescriptor, flag: string): string {
  const description = flagProperty(descriptor, flag)?.description;
  return typeof description === "string" ? description : flag;
}

/** A hook hands its payload on standard input, which no flag can carry. */
async function jsonInput(file: string): Promise<unknown> {
  const source = file === "-" ? "standard input" : file;
  let read: string;
  try {
    read = file === "-" ? await text(process.stdin) : await readFile(file, "utf8");
  } catch (error) {
    throw new OperationError({
      reason: "invalid-input",
      about: [source],
      detail: `refusing --input: ${source} could not be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`,
    });
  }
  try {
    return JSON.parse(read);
  } catch {
    throw new OperationError({
      reason: "invalid-input",
      about: [source],
      detail: `refusing --input: ${source} is not JSON`,
    });
  }
}

function isObjectFlag(descriptor: OperationDescriptor, flag: string): boolean {
  return flagProperty(descriptor, flag)?.type === "object";
}

function objectFlagValue(flag: string, spelled: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(spelled);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OperationError({
      reason: "invalid-input",
      about: [`--${kebabCase(flag)}`],
      detail: `refusing --${kebabCase(flag)}: it takes one JSON object, such as '{"key": "value"}'`,
    });
  }
  return parsed as Record<string, unknown>;
}

/** A list written whole, as an MCP call would send it, is refused: the flag would take it as one
 * value, a path or a target named by its brackets. */
function singleValue(flag: string, spelled: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(spelled);
  } catch {
    return spelled;
  }
  if (!Array.isArray(parsed)) {
    return spelled;
  }
  const spelling = `--${kebabCase(flag)}`;
  const repeated = parsed.map((each) => `${spelling} ${typeof each === "string" ? each : JSON.stringify(each)}`);
  throw new OperationError({
    reason: "invalid-input",
    about: [spelling],
    detail: `refusing ${spelling} ${spelled}: a flag takes one value each time, so repeat it, as ${repeated.join(" ") || `${spelling} a ${spelling} b`}`,
  });
}

/** Whether a flag's schema takes whole numbers, alone or as the items of a repeated flag. */
function takesIntegers(descriptor: OperationDescriptor, flag: string): boolean {
  const property = flagProperty(descriptor, flag) as { type?: unknown; items?: { type?: unknown } } | undefined;
  return property?.type === "integer" || (property?.type === "array" && property.items?.type === "integer");
}

function integerFlagValue(flag: string, spelled: string): number {
  const value = Number(spelled);
  if (!/^-?\d+$/.test(spelled.trim()) || !Number.isSafeInteger(value)) {
    throw new OperationError({
      reason: "invalid-input",
      about: [`--${kebabCase(flag)}`],
      detail: `refusing --${kebabCase(flag)}: it takes a whole number, not ${JSON.stringify(spelled)}`,
    });
  }
  return value;
}

function isArrayFlag(descriptor: OperationDescriptor, flag: string): boolean {
  return flagProperty(descriptor, flag)?.type === "array";
}

/** A repeated flag whose every value is one JSON object, as a list of records is spelled. */
function takesObjects(descriptor: OperationDescriptor, flag: string): boolean {
  const property = flagProperty(descriptor, flag) as { type?: unknown; items?: { type?: unknown } } | undefined;
  return property?.type === "array" && property.items?.type === "object";
}

const NO_INSTALLED_OPERATIONS: InstalledOperations = { projected: [], collisions: [] };

/** The global options that take a value, so the word after one is never a command. */
const VALUED_GLOBALS: ReadonlySet<string> = new Set(["--workspace", "--scope", "--expect-head"]);

interface Invocation {
  readonly command?: string;
  readonly workspace?: string;
  readonly scope: string;
}

function invocationOf(words: readonly string[]): Invocation {
  let command: string | undefined;
  let workspace: string | undefined;
  let scope = "default";
  for (let index = 0; index < words.length && words[index] !== "--"; index++) {
    const word = words[index]!;
    const [option, inline] = word.startsWith("--") && word.includes("=") ? word.split(/=(.*)/s) : [word, undefined];
    if (VALUED_GLOBALS.has(option!)) {
      const value = inline ?? words[++index];
      if (option === "--workspace" && value !== undefined) {
        workspace = value;
      } else if (option === "--scope" && value !== undefined) {
        scope = value;
      }
    } else if (command === undefined && !word.startsWith("-")) {
      command = word;
    }
  }
  return { command, workspace, scope };
}

/** Never stdout, which carries only the operation's output. */
function reportOtherBuilds(opened: Workspace, shipped: readonly ShippedModule[]): void {
  for (const name of otherBuilds(opened.index, (id) => opened.read(id), shipped)) {
    process.stderr.write(`${name} here is another build than this musai ships; musai init installs this build's\n`);
  }
}

/** What the CLI could project from the installed set, and why a workspace that would hold it could
 * not be read, where a command no kernel verb holds was named. */
interface ReadOperations {
  readonly installed: InstalledOperations;
  readonly unread?: string;
  /** Why a workspace that stands, and would hold the named command, refused to open. */
  readonly refused?: { readonly refusal: KernelError; readonly command: string };
}

/** Read only for a command no kernel verb holds, so a kernel verb opens no extra workspace; a
 * help listing over an unreadable workspace says so and lists the kernel's verbs alone. */
async function installedOperationsFor(distribution: Distribution, words: readonly string[]): Promise<ReadOperations> {
  const kernelNames = kernelCommandNames(distribution.registry, distribution.publicOperations);
  const { command, workspace: named, scope } = invocationOf(words);
  const listing = command === undefined || command === "help";
  if (!listing && kernelNames.has(command)) {
    return { installed: NO_INSTALLED_OPERATIONS };
  }
  const workspace = await locateWorkspace(named, process.cwd());
  if (listing && !(await holdsWorkspace(workspace))) {
    return { installed: NO_INSTALLED_OPERATIONS };
  }
  try {
    using opened = await openWorkspace({
      workspace,
      store: distribution.store,
      scope,
      now: clockFromEnvironment(),
      core: distribution.core,
      reportNotice: reportNoticeToStderr,
    });
    reportOtherBuilds(opened, (await distribution.core?.shipped?.()) ?? []);
    return { installed: installedOperations(await installedManifests(opened), kernelNames) };
  } catch (error) {
    if (!isKernelError(error)) {
      throw error;
    }
    if (command !== undefined && command !== "help") {
      return (await holdsWorkspace(workspace))
        ? { installed: NO_INSTALLED_OPERATIONS, refused: { refusal: error, command } }
        : { installed: NO_INSTALLED_OPERATIONS, unread: error.detail };
    }
    process.stderr.write(`module verbs withheld: ${error.detail}\n`);
    return { installed: NO_INSTALLED_OPERATIONS };
  }
}

/** Lists each command a module's verbs could not take, and who claims it. */
function withheldHelp(installed: InstalledOperations): string {
  return [
    "Module verbs withheld:",
    ...installed.collisions.map(({ command, claimants }) => `  ${command}: claimed by ${claimants.join(" and ")}`),
  ].join("\n");
}

/** Where a verb's rest follows `--`, a word before it is a second value a flag took one of, as in
 * `--reads a b`, which would otherwise run as the first word of the command. */
function refuseWordsBeforeSeparator(invoked: Command, rest: string, words: readonly string[]): void {
  let root = invoked;
  while (root.parent !== null) {
    root = root.parent;
  }
  const raw = (root as unknown as { readonly rawArgs: readonly string[] }).rawArgs;
  const separator = raw.indexOf("--");
  const before = separator === -1 ? 0 : words.length - (raw.length - separator - 1);
  if (before > 0) {
    const stray = words.slice(0, before);
    throw new OperationError({
      reason: "invalid-input",
      about: stray,
      detail: `refusing ${stray.join(" ")}: it stands before --, so it would run as the start of the ${rest}; a flag takes one value each time, so repeat it, as --reads a --reads b, or move it after -- if the ${rest} starts with it`,
    });
  }
}

/** The key commander parses a flag back to: its own spelling where it has one, else its input. */
function optionKey(descriptor: OperationDescriptor, flag: string): string {
  return descriptor.cli.spelled?.[flag] ?? flag;
}

function planHelp(descriptor: OperationDescriptor): string | undefined {
  if (descriptor.effect === "write") {
    return "preview what this write would mint, writing nothing";
  }
  return descriptor.effect === "performs" && descriptor.plans
    ? "answer from what has already run, running nothing"
    : undefined;
}

/** A flag given on the command line: an array flag never given parses to `[]`. */
function isGiven(value: unknown): boolean {
  return value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0);
}

function selectingFlags(branch: OperationDescriptor): string {
  return branch.cli.selectedBy!.map((flag) => `--${flagSpelling(branch.cli, flag)}`).join(" or ");
}

/** The operation a folded command answers with: the one whose selecting flag was given, else its
 * own. */
function chosenOperation(
  primary: OperationDescriptor,
  branches: readonly OperationDescriptor[],
  options: Record<string, unknown>,
): OperationDescriptor {
  const chosen = branches.filter((branch) =>
    branch.cli.selectedBy!.some((flag) => isGiven(options[optionKey(branch, flag)])),
  );
  if (chosen.length > 1) {
    const flags = chosen.map(selectingFlags);
    throw new OperationError({
      reason: "invalid-input",
      about: flags,
      detail: `refusing ${flags.join(" with ")}: each asks ${primary.cli.verb} a different question, so give one`,
    });
  }
  return chosen[0] ?? primary;
}

/** Refuses what the chosen operation takes no part of: a flag, a positional or a command. */
function refuseUnchosen(
  descriptor: OperationDescriptor,
  folded: readonly OperationDescriptor[],
  options: Record<string, unknown>,
  positionals: readonly (string | undefined)[],
  rest: unknown,
): void {
  if (folded.length === 1) {
    return;
  }
  const asked = descriptor.cli.selectedBy === undefined ? "" : ` ${selectingFlags(descriptor)}`;
  const refuse = (what: string) => {
    throw new OperationError({
      reason: "invalid-input",
      about: [what],
      detail: `refusing ${what}: ${descriptor.cli.verb}${asked} takes no ${what}; ${descriptor.cli.verb}${asked} --help lists what it takes`,
    });
  };
  const taken = new Set(descriptor.cli.flags.map((flag) => optionKey(descriptor, flag)));
  for (const other of folded) {
    for (const flag of other.cli.flags) {
      const key = optionKey(other, flag);
      if (!taken.has(key) && isGiven(options[key])) {
        refuse(`--${kebabCase(key)}`);
      }
    }
  }
  if (options["plan"] === true && planHelp(descriptor) === undefined) {
    refuse("--plan");
  }
  if (isGiven(options["input"]) && descriptor.cli.input === undefined && !taken.has("input")) {
    refuse("--input");
  }
  if (positionals.slice(descriptor.cli.positional.length).some((value) => value !== undefined)) {
    refuse(`argument ${JSON.stringify(positionals.find((value) => value !== undefined))}`);
  }
  if (descriptor.cli.rest === undefined && Array.isArray(rest) && rest.length > 0) {
    refuse(`command ${rest.join(" ")}`);
  }
}

export function buildProgram(
  distribution: Distribution,
  installed: InstalledOperations = NO_INSTALLED_OPERATIONS,
): Command {
  const program = new Command();
  program
    .exitOverride()
    .name(distribution.command ?? distribution.name)
    .version(distribution.version)
    .option(
      "--workspace <dir>",
      `the directory holding the workspace's .musai/; else ${WORKSPACE_VARIABLE}, else the nearest above this directory, else your home directory`,
    )
    .option("--scope <name>", "scope name", "default")
    .option(
      "--expect-head <commit>",
      "the store head this write was decided against; refuses closed if the tip has since moved",
    )
    .option("--events", "stream the scope's own events as JSON lines on stderr while the verb runs");

  const groupCommands = new Map<string, Command>();
  /** One command per path, made on first use, so `lab` and the groups under it are made once. */
  function groupAt(path: readonly string[], describe: (name: string) => string): Command {
    let parent = program;
    for (const [depth, name] of path.entries()) {
      const key = path.slice(0, depth + 1).join(" ");
      let group = groupCommands.get(key);
      if (group === undefined) {
        group = parent.command(name).description(describe(name));
        groupCommands.set(key, group);
      }
      parent = group;
    }
    return parent;
  }
  function commandFor(key: string, descriptor: OperationDescriptor): Command {
    const lab = distribution.publicOperations !== undefined && !distribution.publicOperations.has(key);
    const path = [...(lab ? [LAB_COMMAND] : []), ...(descriptor.cli.group === undefined ? [] : [descriptor.cli.group])];
    groupAt(path, (name) => (name === LAB_COMMAND ? "every other verb" : `${name}'s own verbs`));
    return groupAt([...path, descriptor.cli.verb], () => descriptor.cli.describe);
  }

  if (installed.collisions.length > 0) {
    program.addHelpText("after", `\n${withheldHelp(installed)}`);
  }
  if (distribution.reachFor !== undefined) {
    program.description(distribution.reachFor);
  }
  if (distribution.startHere !== undefined) {
    program.addHelpText("after", `\n${distribution.startHere}`);
  }

  // Help lists the public verbs in the order the distribution names them, its entrances first.
  const named = [...(distribution.publicOperations ?? [])];
  const rank = (key: string): number => (named.includes(key) ? named.indexOf(key) : named.length);
  const verbs = new Map<Command, OperationDescriptor[]>();
  const add = (command: Command, descriptor: OperationDescriptor) =>
    verbs.set(command, [...(verbs.get(command) ?? []), descriptor]);
  for (const [key, descriptor] of [...distribution.registry.entries()].sort(([a], [b]) => rank(a) - rank(b))) {
    add(commandFor(key, descriptor), descriptor);
  }
  for (const operation of installed.projected) {
    const descriptor = installedVerbDescriptor(operation, distribution.admitDrafts, distribution.citeDrafts);
    const parent = groupAt([operation.moduleName], (name) => `module ${name}'s own verbs`);
    add(parent.command(operation.verb), descriptor);
  }

  if (distribution.served !== undefined) {
    program.command(distribution.served.command).description(distribution.served.describe);
  }
  if (distribution.everyday !== undefined) {
    const everyday = new Set(
      [...distribution.everyday].map((key) => distribution.registry.get(key)?.cli.verb).filter(Boolean),
    );
    for (const command of program.commands) {
      command.helpGroup(everyday.has(command.name()) ? "Every day:" : "More:");
    }
    program.commandsGroup("More:").helpCommand(true);
  }

  for (const [verb, folded] of verbs) {
    const primary = folded.find((descriptor) => descriptor.cli.selectedBy === undefined);
    if (primary === undefined) {
      throw new Error(`command ${verb.name()} has no operation it answers with when no selecting flag is given`);
    }
    const branches = folded.filter((descriptor) => descriptor !== primary);
    const command = verb.description(primary.cli.describe);
    for (const name of primary.cli.positional) {
      command.argument(isRequired(primary, name) ? `<${name}>` : `[${name}]`);
    }
    if (primary.cli.rest !== undefined) {
      const rest = primary.cli.rest;
      command.argument(isRequired(primary, rest) ? `<${rest}...>` : `[${rest}...]`);
    }
    const spelledOnce = new Set<string>();
    for (const descriptor of folded) {
      for (const flag of descriptor.cli.flags) {
        const spelling = flagSpelling(descriptor.cli, flag);
        if (spelledOnce.has(spelling)) {
          continue;
        }
        spelledOnce.add(spelling);
        if (isBooleanFlag(descriptor, flag)) {
          command.option(`--${spelling}`, flagHelp(descriptor, flag));
        } else if (isArrayFlag(descriptor, flag)) {
          command.option(
            `--${spelling} <value>`,
            `${flagHelp(descriptor, flag)} (repeatable${takesObjects(descriptor, flag) ? ", each a JSON object" : ""})`,
            (value: string, previous: string[]) => [...previous, value],
            [] as string[],
          );
        } else if (isObjectFlag(descriptor, flag)) {
          command.option(`--${spelling} <json>`, `${flagHelp(descriptor, flag)} (a JSON object)`);
        } else {
          command.option(`--${spelling} <value>`, flagHelp(descriptor, flag));
        }
      }
    }
    const takesInput = folded.find((descriptor) => descriptor.cli.input !== undefined);
    if (takesInput?.cli.input !== undefined) {
      command.option("--input <file>", `the ${takesInput.cli.input} as a JSON file, - reading standard input`);
    }
    if (branches.length > 0) {
      command.addHelpText(
        "after",
        ["", ...branches.map((branch) => `With ${selectingFlags(branch)}: ${branch.cli.describe}`)].join("\n"),
      );
    }
    command.option("--json", "print the operation's output as canonical JSON");
    const plans = folded.find((descriptor) => planHelp(descriptor) !== undefined);
    if (plans !== undefined) {
      command.option("--plan", planHelp(plans));
    }
    command.action(async (...args: unknown[]) => {
      const invoked = args[args.length - 1] as Command;
      const cmdOptions = invoked.opts<Record<string, unknown>>();
      const descriptor = chosenOperation(primary, branches, cmdOptions);
      const positionalValues = args.slice(0, primary.cli.positional.length) as string[];
      refuseUnchosen(descriptor, folded, cmdOptions, positionalValues, args[primary.cli.positional.length]);
      const globals = invoked.optsWithGlobals<Globals>();

      const input: Record<string, unknown> = {};
      descriptor.cli.positional.forEach((name, index) => {
        if (positionalValues[index] !== undefined) {
          input[name] = positionalValues[index];
        }
      });
      if (descriptor.cli.rest !== undefined) {
        const words = args[descriptor.cli.positional.length] as string[];
        refuseWordsBeforeSeparator(invoked, descriptor.cli.rest, words);
        if (words.length > 0) {
          input[descriptor.cli.rest] = words;
        }
      }
      for (const flag of descriptor.cli.flags) {
        if (cmdOptions[optionKey(descriptor, flag)] !== undefined) {
          input[flag] = cmdOptions[optionKey(descriptor, flag)];
        }
      }
      const json = cmdOptions["json"] === true;

      // A malformed MUSAI_NOW renders like any other refusal.
      let context: OperationContext | undefined;
      let output: unknown;
      let started: string | undefined;
      try {
        const workspace = await locateWorkspace(globals.workspace, process.cwd());
        const namedBy = workspaceNaming(globals.workspace);
        const launched: OperationContext = {
          workspace,
          ...(namedBy === undefined ? {} : { workspaceNamedBy: namedBy }),
          checkout: process.cwd(),
          store: distribution.store,
          scope: globals.scope,
          reportRefusal: reportRefusalToStderr,
          reportNotice: reportNoticeToStderr,
          reportProgress: reportNoticeToStderr,
          reportSubscription: reportSubscriptionToStderr,
          expectHead: globals.expectHead,
          mode: cmdOptions["plan"] === true ? "plan" : "perform",
          now: clockFromEnvironment(),
          core: distribution.core,
          ...terminalChannel(),
        };
        context = launched;
        for (const flag of descriptor.cli.flags) {
          const spelled = input[flag];
          if (isObjectFlag(descriptor, flag) && typeof spelled === "string") {
            input[flag] = objectFlagValue(flag, spelled);
          } else if (takesObjects(descriptor, flag) && Array.isArray(spelled)) {
            input[flag] = spelled.map((each: string) => objectFlagValue(flag, each));
          } else if (isArrayFlag(descriptor, flag) && !takesIntegers(descriptor, flag) && Array.isArray(spelled)) {
            input[flag] = spelled.map((each: string) => singleValue(flag, each));
          } else if (takesIntegers(descriptor, flag) && spelled !== undefined) {
            input[flag] = Array.isArray(spelled)
              ? spelled.map((each: string) => integerFlagValue(flag, each))
              : integerFlagValue(flag, spelled as string);
          }
        }
        if (descriptor.cli.input !== undefined && typeof cmdOptions["input"] === "string") {
          input[descriptor.cli.input] = await jsonInput(cmdOptions["input"]);
        }
        started = await startWorkspaceFor(
          distribution,
          `${descriptor.id}@${descriptor.version}`,
          input,
          workspace,
          launched,
        );
        // Under --json a refusal's stderr is its bytes alone, so the line waits for success.
        if (started !== undefined && !json) {
          process.stderr.write(`${started}\n`);
        }
        output = await runHandler(descriptor, input, context);
      } catch (error) {
        if (globals.events === true && context !== undefined) {
          await streamEvents(context);
        }
        if (!isKernelError(error)) {
          reportFailureAsBug(error);
          return;
        }
        reportRefusal(error, json, distribution);
        return;
      }

      if (globals.events === true) {
        await streamEvents(context);
      }
      if (started !== undefined && json) {
        process.stderr.write(`${started}\n`);
      }
      const rendered = renderProjection(descriptor, output, json);
      process.stdout.write(json ? rendered : `${rendered}\n`);
      process.exitCode = descriptor.exitCode(output);
    });
  }

  return program;
}

/** A command named as a module this distribution ships but the workspace has not installed. */
async function reportUninstalled(distribution: Distribution, args: readonly string[]): Promise<void> {
  const named = args.find((arg) => !arg.startsWith("-"));
  const shipped = (await distribution.core?.shipped?.()) ?? [];
  if (named !== undefined && shipped.some((module) => module.name === named)) {
    process.stderr.write(
      `${named} is a module this musai ships, not installed in this workspace: musai init . --modules ${named}\n`,
    );
  }
}

/** A parse failure exits 2, the caller's to fix, where commander's default 1 would report a
 * kernel defect. */
export async function runCli(distribution: Distribution, given: readonly string[]): Promise<void> {
  const argv = given.length === 2 && distribution.bare !== undefined ? [...given, distribution.bare] : given;
  let read: ReadOperations | undefined;
  try {
    read = await installedOperationsFor(distribution, argv.slice(2));
    // No kernel verb holds the command, so the refusal is its cause, "unknown command" a symptom.
    if (read.refused !== undefined) {
      reportRefusal(read.refused.refusal, argv.includes("--json"), distribution);
      process.stderr.write(`so no module verb could be read, ${JSON.stringify(read.refused.command)} among them\n`);
      return;
    }
    await buildProgram(distribution, read.installed).parseAsync(argv);
  } catch (error) {
    if (isKernelError(error)) {
      reportRefusal(error, argv.includes("--json"), distribution);
    } else if (error instanceof CommanderError) {
      if (error.code === "commander.unknownCommand" && read?.unread !== undefined) {
        process.stderr.write(`no module verb was read either: ${read.unread}\n`);
      }
      if (error.code === "commander.unknownCommand") {
        await reportUninstalled(distribution, argv.slice(2));
      }
      process.exitCode = error.exitCode === 0 ? 0 : 2;
    } else {
      reportFailureAsBug(error);
    }
  }
}
