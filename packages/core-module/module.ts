interface EnvelopeRequest {
  readonly protocol: number;
  readonly contribution: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
}

interface ContributionEntry {
  readonly kind: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
  readonly output: unknown;
  readonly documentation: string;
  readonly runsOnTree?: "always" | "never" | "when-its-recipes-do";
}

const MODULE_NAME = "musai.core";

function respond(output: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: true, output, diagnostics: [] }));
}

function respondError(code: string, data: unknown, message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: false, error: { code, data, message } }));
}

interface ParserInput {
  readonly output: string;
  readonly exitCode: number;
}

/** Names no recipe, substrate or path, so no selected item depends on where a run happened. */
const PARSER_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["output", "exitCode"],
  properties: {
    output: { type: "string" },
    exitCode: { type: "number" },
  },
};

const UNCONSTRAINED_SCHEMA = true;

function parseWholeRun(input: ParserInput): Record<string, unknown> {
  return { output: input.output };
}

function parseExitCode(input: ParserInput): Record<string, unknown> {
  return { exitCode: input.exitCode };
}

/** Normalises line endings so a range reads the same whichever convention the output used. */
function normalizedLines(output: string): readonly string[] {
  return output.replace(/\r\n/g, "\n").split("\n");
}

/** Every range the output holds, since no channel carries a caller's bounds. A range outside it
 * is a key never produced, refused at admission. */
function parseLineRange(input: ParserInput): Record<string, unknown> {
  const lines = normalizedLines(input.output);
  const map: Record<string, unknown> = {};
  for (let start = 1; start <= lines.length; start++) {
    for (let end = start; end <= lines.length; end++) {
      map[String(start) + "-" + String(end)] = lines.slice(start - 1, end).join("\n");
    }
  }
  return map;
}

function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Keys every node, container and leaf alike, by its RFC 6901 pointer. */
function flattenToPointerMap(value: unknown, prefix: string, map: Record<string, unknown>): void {
  map[prefix] = value;
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      flattenToPointerMap(item, prefix + "/" + String(index), map);
    });
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flattenToPointerMap(item, prefix + "/" + escapePointerSegment(key), map);
    }
  }
}

/** Output that is not JSON throws, rather than answering a map where every pointer looks absent. */
function parsePointer(input: ParserInput): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.output);
  } catch (error) {
    throw new Error(
      "the pointer parser could not parse the observation's output as JSON: " +
        (error instanceof Error ? error.message : String(error)),
    );
  }
  const map: Record<string, unknown> = {};
  flattenToPointerMap(parsed, "", map);
  return map;
}

function outcomeOf(body: string): string {
  if (/<failure\b/.test(body)) {
    return "failed";
  }
  if (/<error\b/.test(body)) {
    return "errored";
  }
  if (/<skipped\b/.test(body)) {
    return "skipped";
  }
  return "passed";
}

function parseTestReport(input: ParserInput): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  const pattern = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (;;) {
    const match = pattern.exec(input.output);
    if (match === null) {
      break;
    }
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const nameMatch = /\bname="([^"]*)"/.exec(attrs);
    if (nameMatch === null) {
      continue;
    }
    map[nameMatch[1]!] = outcomeOf(body);
  }
  return map;
}

const WHOLE_RUN_ID = MODULE_NAME + "/whole-run";
const EXIT_CODE_ID = MODULE_NAME + "/exit-code";
const LINE_RANGE_ID = MODULE_NAME + "/line-range";
const POINTER_ID = MODULE_NAME + "/pointer";
const TEST_REPORT_ID = MODULE_NAME + "/test-report";

const PARSERS: Record<string, (input: ParserInput) => Record<string, unknown>> = {
  [WHOLE_RUN_ID]: parseWholeRun,
  [EXIT_CODE_ID]: parseExitCode,
  [LINE_RANGE_ID]: parseLineRange,
  [POINTER_ID]: parsePointer,
  [TEST_REPORT_ID]: parseTestReport,
};

const PARSER_CONTRIBUTIONS: readonly ContributionEntry[] = [
  {
    kind: "parser",
    id: WHOLE_RUN_ID,
    version: "1",
    input: PARSER_INPUT_SCHEMA,
    output: UNCONSTRAINED_SCHEMA,
    documentation: "selects the observation's whole output under one key",
  },
  {
    kind: "parser",
    id: EXIT_CODE_ID,
    version: "1",
    input: PARSER_INPUT_SCHEMA,
    output: UNCONSTRAINED_SCHEMA,
    documentation: "selects the observation's own exit code",
  },
  {
    kind: "parser",
    id: LINE_RANGE_ID,
    version: "1",
    input: PARSER_INPUT_SCHEMA,
    output: UNCONSTRAINED_SCHEMA,
    documentation:
      'selects the lines between two 1-indexed inclusive bounds, keyed by "<start>-<end>", normalised across line-ending conventions',
  },
  {
    kind: "parser",
    id: POINTER_ID,
    version: "1",
    input: PARSER_INPUT_SCHEMA,
    output: UNCONSTRAINED_SCHEMA,
    documentation: "parses the observation's output as JSON and selects a value by its RFC 6901 pointer",
  },
  {
    kind: "parser",
    id: TEST_REPORT_ID,
    version: "1",
    input: PARSER_INPUT_SCHEMA,
    output: UNCONSTRAINED_SCHEMA,
    documentation: "turns a JUnit-shaped test report into a keyed map of case names to outcomes",
  },
];

interface RuleInput {
  readonly claimId: string;
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly evidence: readonly RuleEvidence[];
  readonly refusals?: readonly RuleRefusal[];
  readonly invocations?: readonly RuleInvocation[];
}

/** One receipt as the rule reads it; `timedOut` where the recipe's deadline ended the run. */
interface RuleEvidence {
  readonly runId: string;
  readonly exitCode: number;
  readonly output: string;
  readonly timedOut?: true;
  readonly deadlineSeconds?: number;
}

/** A need the kernel could not give, so the rule concludes naming why instead of asking again. */
interface RuleRefusal {
  readonly need: unknown;
  readonly error: { readonly code: string; readonly message: string };
}

/** `need` is what the rule matches an answer to its own ask by. */
interface RuleInvocation {
  readonly need: unknown;
  readonly moduleRecord: string;
  readonly output: unknown;
}

/** One canonical-JSON string under one reserved key, not a dimension per parameter field. */
const PARAMETERS_CONDITION = "musai.core/declarative";

/** Named so an expectation can point at what it selected from. */
interface DeclarativeRecipe {
  readonly name: string;
  readonly kind: "run" | "fetch";
  readonly recipe: unknown;
}

interface FieldRef {
  readonly recipe: string;
  readonly field: "output" | "exitCode";
}

/** Decided inline. Any other kind names the contribution that decides it, so a pack adds kinds. */
type DeclarativeExpectation =
  | { readonly kind: "equals"; readonly selector: FieldRef; readonly value: unknown }
  | { readonly kind: "differsFrom"; readonly selector: FieldRef; readonly value: unknown }
  | {
      readonly kind: "exitCodeIs";
      readonly recipe: string;
      readonly value: number;
      readonly failsWith?: readonly number[];
      readonly control?: boolean;
    }
  | { readonly kind: "keyExists"; readonly selector: FieldRef; readonly key: string }
  | { readonly kind: "valueIs"; readonly selector: FieldRef; readonly value: string; readonly within?: string }
  | { readonly kind: "selectedItemsEqual"; readonly left: FieldRef; readonly right: FieldRef }
  | { readonly kind: "selectedItemsDiffer"; readonly left: FieldRef; readonly right: FieldRef };

const EXPECTATION_KINDS = [
  "equals",
  "differsFrom",
  "exitCodeIs",
  "keyExists",
  "valueIs",
  "selectedItemsEqual",
  "selectedItemsDiffer",
];

/** Its kind is the id of the contribution that decides it; the rest is that contribution's. */
interface ContributedExpectation {
  readonly kind: string;
}

interface DeclarativeParameters {
  readonly recipes: readonly DeclarativeRecipe[];
  readonly expectations: readonly (DeclarativeExpectation | ContributedExpectation)[];
}

function isInlineExpectation(
  expectation: DeclarativeExpectation | ContributedExpectation,
): expectation is DeclarativeExpectation {
  return EXPECTATION_KINDS.indexOf(expectation.kind) !== -1;
}

/** Folded into the rule's conclusive error rather than thrown, so the loop concludes. */
class ParameterError extends Error {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** RFC 8785 has no form for a non-finite number or a lone surrogate, and JSON text holds either. */
function hasCanonicalForm(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value === "string") {
    return !/\p{Cs}/u.test(value);
  }
  if (Array.isArray(value)) {
    return value.every(hasCanonicalForm);
  }
  if (isPlainObject(value)) {
    return Object.entries(value).every(([key, item]) => hasCanonicalForm(key) && hasCanonicalForm(item));
  }
  return true;
}

const UNREADABLE_PARAMETERS =
  "the " + PARAMETERS_CONDITION + " condition does not read as the interpreter's parameters";

/** The kernel's own reading rule, so a condition the kernel refuses this refuses too. */
function parseParameters(conditions: Readonly<Record<string, unknown>>): DeclarativeParameters {
  const raw = conditions[PARAMETERS_CONDITION];
  let parsed: unknown;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!isPlainObject(parsed)) {
    throw new ParameterError(UNREADABLE_PARAMETERS);
  }
  const { recipes, expectations } = parsed;
  const readable =
    Array.isArray(recipes) &&
    recipes.every((entry) => isPlainObject(entry) && isPlainObject(entry.recipe) && hasCanonicalForm(entry.recipe)) &&
    Array.isArray(expectations) &&
    expectations.every((entry) => isPlainObject(entry) && typeof entry.kind === "string" && entry.kind.length > 0);
  if (!readable) {
    throw new ParameterError(UNREADABLE_PARAMETERS);
  }
  (expectations as Record<string, unknown>[]).forEach((expectation, index) => {
    const missing = missingInlineField(expectation);
    if (missing !== null) {
      throw new ParameterError(
        "the declarative interpreter's " +
          String(expectation.kind) +
          " expectation at index " +
          index +
          " does not name " +
          missing,
      );
    }
  });
  return parsed as unknown as DeclarativeParameters;
}

const FIELD_REF = 'a recipe by name and its field, "output" or "exitCode"';

function isFieldRef(value: unknown): boolean {
  return (
    isPlainObject(value) && typeof value.recipe === "string" && (value.field === "output" || value.field === "exitCode")
  );
}

/** What an inline kind reads and its expectation lacks, or `null` where every field is there. */
function missingInlineField(expectation: Record<string, unknown>): string | null {
  const kind = expectation.kind;
  if (kind === "equals" || kind === "differsFrom") {
    if (!isFieldRef(expectation.selector)) {
      return "its selector as " + FIELD_REF;
    }
    return Object.hasOwn(expectation, "value") ? null : "the value it compares against";
  }
  if (kind === "exitCodeIs") {
    if (typeof expectation.recipe !== "string") {
      return "its recipe by name";
    }
    if (typeof expectation.value !== "number") {
      return "the exit code it expects as a number";
    }
    if (expectation.control !== undefined && typeof expectation.control !== "boolean") {
      return "control as a boolean";
    }
    const failsWith = expectation.failsWith;
    const codes = Array.isArray(failsWith) && failsWith.every((code) => Number.isInteger(code));
    return failsWith === undefined || (codes && !failsWith.includes(expectation.value))
      ? null
      : "failsWith as the exit codes that decide it does not hold, apart from the one it expects";
  }
  if (kind === "keyExists") {
    if (!isFieldRef(expectation.selector)) {
      return "its selector as " + FIELD_REF;
    }
    return typeof expectation.key === "string" ? null : "the key it looks for as a string";
  }
  if (kind === "valueIs") {
    if (!isFieldRef(expectation.selector)) {
      return "its selector as " + FIELD_REF;
    }
    if (typeof expectation.value !== "string") {
      return "the value it expects as a string";
    }
    const within = expectation.within;
    if (within === undefined) {
      return null;
    }
    return typeof within === "string" && toleranceOf(within) !== null && decimalOf(expectation.value) !== null
      ? null
      : "within as a decimal, or a decimal followed by %, beside a decimal value";
  }
  if (kind === "selectedItemsEqual" || kind === "selectedItemsDiffer") {
    if (!isFieldRef(expectation.left)) {
      return "its left side as " + FIELD_REF;
    }
    return isFieldRef(expectation.right) ? null : "its right side as " + FIELD_REF;
  }
  return null;
}

/** Evidence arrives in the order the recipes were declared, so a count mismatch breaks the only
 * tie from evidence to recipe and concludes here. */
function evidenceByRecipeName(
  parameters: DeclarativeParameters,
  evidence: RuleInput["evidence"],
): Record<string, RuleInput["evidence"][number]> {
  if (evidence.length !== parameters.recipes.length) {
    throw new ParameterError(
      "the declarative interpreter holds evidence for " +
        evidence.length +
        " of its " +
        parameters.recipes.length +
        " recipes, so no expectation can be told which recipe it reads from",
    );
  }
  const byName: Record<string, RuleInput["evidence"][number]> = {};
  parameters.recipes.forEach((recipe, index) => {
    byName[recipe.name] = evidence[index]!;
  });
  return byName;
}

function fieldValue(ref: FieldRef, byName: Record<string, RuleInput["evidence"][number]>): unknown {
  const entry = byName[ref.recipe];
  if (entry === undefined) {
    throw new ParameterError(
      "the declarative interpreter's parameter object names a recipe with no matching evidence: " + ref.recipe,
    );
  }
  return ref.field === "output" ? entry.output : entry.exitCode;
}

/** A decimal held exactly: its digits as an integer and how many of them follow the point. */
interface Decimal {
  readonly digits: bigint;
  readonly scale: number;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

function decimalOf(text: string): Decimal | null {
  const parsed = DECIMAL.exec(text);
  if (parsed === null) {
    return null;
  }
  const fraction = parsed[3] ?? "";
  const digits = BigInt(parsed[2]! + fraction);
  return { digits: parsed[1] === "-" ? -digits : digits, scale: fraction.length };
}

/** Both at the larger scale, so they compare as integers. */
function aligned(left: Decimal, right: Decimal): readonly [bigint, bigint, number] {
  const scale = Math.max(left.scale, right.scale);
  const up = (decimal: Decimal) => decimal.digits * 10n ** BigInt(scale - decimal.scale);
  return [up(left), up(right), scale];
}

/** A tolerance as an absolute decimal, or a share of the expected value where it ends in %. */
function toleranceOf(text: string): { readonly amount: Decimal; readonly relative: boolean } | null {
  const relative = text.endsWith("%");
  const amount = decimalOf(relative ? text.slice(0, -1) : text);
  return amount === null || amount.digits < 0n ? null : { amount, relative };
}

/** The last line of an output holding anything, trimmed: where a command prints its value. */
function lastLine(output: unknown): string | null {
  if (typeof output !== "string") {
    return null;
  }
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length === 0 ? null : lines[lines.length - 1]!;
}

/** Whether `read` lies within `within` of `expected`, decided on exact decimals, never doubles. */
function isWithin(read: Decimal, expected: Decimal, within: string): boolean {
  const { amount, relative } = toleranceOf(within)!;
  const [x, v, scale] = aligned(read, expected);
  const gap = (x > v ? x - v : v - x) * 10n ** BigInt(amount.scale);
  return relative ? gap * 100n <= amount.digits * (v < 0n ? -v : v) : gap <= amount.digits * 10n ** BigInt(scale);
}

function valueOutcome(
  expectation: Extract<DeclarativeExpectation, { kind: "valueIs" }>,
  byName: Record<string, RuleInput["evidence"][number]>,
): Outcome {
  const where = expectation.selector.recipe + "'s last line";
  const line = lastLine(fieldValue(expectation.selector, byName));
  const wanted =
    JSON.stringify(expectation.value) + (expectation.within === undefined ? "" : " within " + expectation.within);
  if (line === null) {
    return { met: false, untested: true, reason: where + " is empty, so it read no value to compare with " + wanted };
  }
  const read = decimalOf(line);
  const expected = decimalOf(expectation.value);
  if (expectation.within !== undefined && read === null) {
    return {
      met: false,
      untested: true,
      reason: where + " reads " + JSON.stringify(line) + ", no decimal to compare with " + wanted,
    };
  }
  const met =
    read !== null && expected !== null
      ? isWithin(read, expected, expectation.within ?? "0")
      : line === expectation.value;
  return {
    met,
    reason: where + " reads " + JSON.stringify(line) + (met ? ", which is " : ", which is not ") + wanted,
  };
}

/** An unmet expectation is `untested` where the run could not decide the sentence it judges. */
interface Outcome {
  readonly met: boolean;
  readonly reason: string;
  readonly untested?: true;
}

/** The shell's exit for a program it could not find. */
const EXIT_PROGRAM_NOT_FOUND = 127;

/** By `grep`'s, `test`'s and pytest's convention, 1 is the one exit that decides no. */
const DECIDED_NO: readonly number[] = [1];

/** `@musai/records`' ceiling and signal base, held here as literals since a module imports nothing:
 * above the ceiling a shell reports a signal as 128 plus its number, the kernel as 256 plus it. */
const ANSWERING_EXIT_CEILING = 128;
const SIGNAL_EXIT_BASE = 256;

/** POSIX's numbers for the signals that end a run, which a pure rule cannot ask the OS for. */
const SIGNAL_NAMES: Readonly<Record<number, string>> = {
  1: "SIGHUP",
  2: "SIGINT",
  3: "SIGQUIT",
  6: "SIGABRT",
  9: "SIGKILL",
  11: "SIGSEGV",
  13: "SIGPIPE",
  15: "SIGTERM",
};

/** A fetch's code is its HTTP status, -1 where no answer came: every other status decides. */
const FETCH_NO_ANSWER = -1;

/** How many of a run's last output lines an undecided reason quotes, and how long each may be. */
const TAIL_LINES = 5;
const TAIL_LINE_LENGTH = 200;

function outputTail(output: string): string {
  const lines = output.trimEnd().split("\n").slice(-TAIL_LINES);
  if (lines.length === 1 && lines[0] === "") {
    return "; it printed nothing";
  }
  const clipped = lines.map((line) => (line.length > TAIL_LINE_LENGTH ? line.slice(0, TAIL_LINE_LENGTH) + "…" : line));
  return "; its last lines:\n" + clipped.map((line) => "  " + line).join("\n");
}

/** Why an exit other than the expected one was taken as deciding the sentence does not hold. */
function decidedNoBecause(
  expectation: { readonly value: number; readonly failsWith?: readonly number[] },
  fetched: boolean,
): string {
  if (fetched || expectation.failsWith !== undefined) {
    return "";
  }
  return expectation.value === 0
    ? ", and an exit of 1 is taken as the command having run and decided the sentence does not hold; a command that exits 1 on any error by habit should exit another code there, or name the codes that decide with failsWith"
    : ", and with no failsWith named, every exit but " + String(expectation.value) + " decides it does not hold";
}

/** Why a run that answered with neither code decided nothing, naming its exit or signal. */
function undecidedBy(
  recipe: string,
  entry: RuleEvidence,
  value: number,
  failsWith: readonly number[],
  fetched = false,
): string {
  const tail = outputTail(entry.output);
  if (fetched && entry.exitCode === FETCH_NO_ANSWER) {
    return recipe + " got no answer from where it fetches, so it decided nothing" + tail;
  }
  if (entry.timedOut === true) {
    return (
      recipe +
      " outlived its deadline of " +
      String(entry.deadlineSeconds) +
      " s and was ended, so it decided nothing" +
      tail
    );
  }
  if (entry.exitCode > ANSWERING_EXIT_CEILING) {
    const number = entry.exitCode - (entry.exitCode >= SIGNAL_EXIT_BASE ? SIGNAL_EXIT_BASE : ANSWERING_EXIT_CEILING);
    const signal = SIGNAL_NAMES[number] ?? "signal " + String(number);
    return recipe + " was ended by " + signal + " (exit " + String(entry.exitCode) + "), so it decided nothing" + tail;
  }
  if (entry.exitCode === EXIT_PROGRAM_NOT_FOUND) {
    return (
      recipe +
      " exited 127, so a program it runs was not on the declared PATH and the sentence was never tested: " +
      "name each program with --tool <name> (tool over MCP)" +
      tail
    );
  }
  return (
    recipe +
    " exited " +
    String(entry.exitCode) +
    ", which decides neither way: " +
    (failsWith.length === 0
      ? "only an exit of " + String(value) + " answers, by the line it prints last,"
      : String(value) + " says it holds and " + failsWith.join(" or ") + " that it does not,") +
    " so anything else is a run that could not decide" +
    tail
  );
}

function evaluateExpectation(
  expectation: DeclarativeExpectation,
  byName: Record<string, RuleInput["evidence"][number]>,
  fetched: ReadonlySet<string>,
): Outcome {
  if (expectation.kind === "equals") {
    const value = fieldValue(expectation.selector, byName);
    const met = JSON.stringify(value) === JSON.stringify(expectation.value);
    return {
      met,
      reason:
        expectation.selector.recipe +
        "." +
        expectation.selector.field +
        (met ? " equals " : " does not equal ") +
        JSON.stringify(expectation.value),
    };
  }
  if (expectation.kind === "differsFrom") {
    const value = fieldValue(expectation.selector, byName);
    const met = JSON.stringify(value) !== JSON.stringify(expectation.value);
    return {
      met,
      reason:
        expectation.selector.recipe +
        "." +
        expectation.selector.field +
        (met ? " differs from " : " does not differ from ") +
        JSON.stringify(expectation.value),
    };
  }
  if (expectation.kind === "exitCodeIs") {
    const entry = byName[expectation.recipe];
    if (entry === undefined) {
      throw new ParameterError(
        "the declarative interpreter's parameter object names a recipe with no matching evidence: " +
          expectation.recipe,
      );
    }
    const failsWith = expectation.failsWith ?? DECIDED_NO;
    const met = entry.timedOut !== true && entry.exitCode === expectation.value;
    // Expecting another exit than 0 with no codes named, every clean exit but the expected decides.
    const anyOther = expectation.failsWith === undefined && expectation.value !== 0;
    const decides =
      fetched.has(expectation.recipe) && expectation.failsWith === undefined
        ? entry.exitCode !== FETCH_NO_ANSWER
        : anyOther
          ? entry.exitCode <= ANSWERING_EXIT_CEILING
          : failsWith.includes(entry.exitCode);
    if (!met && (entry.timedOut === true || !decides)) {
      const reason = undecidedBy(
        expectation.recipe,
        entry,
        expectation.value,
        failsWith,
        fetched.has(expectation.recipe),
      );
      return {
        met,
        untested: true,
        reason:
          expectation.control === true
            ? "the control could not decide, so nothing backs the check's answer: " + reason
            : reason,
      };
    }
    if (!met && expectation.control === true) {
      return {
        met,
        untested: true,
        reason:
          expectation.recipe +
          " exited " +
          String(entry.exitCode) +
          " where the control should exit " +
          String(expectation.value) +
          ", so nothing shows the command tells a target that has it from one that does not",
      };
    }
    return {
      met,
      reason:
        expectation.recipe +
        "'s exit code is " +
        String(entry.exitCode) +
        (met
          ? " as expected"
          : ", not " + String(expectation.value) + decidedNoBecause(expectation, fetched.has(expectation.recipe))),
    };
  }
  if (expectation.kind === "valueIs") {
    return valueOutcome(expectation, byName);
  }
  if (expectation.kind === "keyExists") {
    const value = fieldValue(expectation.selector, byName);
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = typeof value === "string" ? (JSON.parse(value) as Record<string, unknown>) : undefined;
    } catch {
      parsed = undefined;
    }
    const met = parsed !== undefined && Object.hasOwn(parsed, expectation.key);
    return {
      met,
      reason:
        expectation.selector.recipe +
        "." +
        expectation.selector.field +
        (met ? " holds the key " : " does not hold the key ") +
        expectation.key,
    };
  }
  const left = fieldValue(expectation.left, byName);
  const right = fieldValue(expectation.right, byName);
  const equal = JSON.stringify(left) === JSON.stringify(right);
  if (expectation.kind === "selectedItemsEqual") {
    return {
      met: equal,
      reason:
        expectation.left.recipe +
        " and " +
        expectation.right.recipe +
        (equal ? " select equal items" : " select differing items"),
    };
  }
  return {
    met: !equal,
    reason:
      expectation.left.recipe +
      " and " +
      expectation.right.recipe +
      (!equal ? " select differing items" : " select equal items"),
  };
}

interface ExpectationInvoke {
  readonly kind: "invoke";
  readonly contribution: string;
  readonly input: { readonly expectation: unknown; readonly evidence: unknown };
}

function isInvoke(need: unknown): need is ExpectationInvoke {
  return typeof need === "object" && need !== null && (need as { kind?: unknown }).kind === "invoke";
}

/** A need returns as canonical JSON with sorted keys; an expectation keeps its author's order. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && sameValue(leftRecord[key], rightRecord[key]))
  );
}

/** `undefined` where the contribution answered anything but whether it was met and why. */
function expectationAnswer(output: unknown): { readonly met: boolean; readonly reason: string } | undefined {
  if (typeof output !== "object" || output === null) {
    return undefined;
  }
  const { met, reason } = output as { met?: unknown; reason?: unknown };
  return typeof met === "boolean" && typeof reason === "string" ? { met, reason } : undefined;
}

/** Requests the recipes, then invokes what decides each kind it does not know, then compares. A
 * refusal leaves the check open: refused evidence cannot say which recipe it came from. */
function decideDeclarative(input: RuleInput): unknown {
  let parameters: DeclarativeParameters;
  try {
    parameters = parseParameters(input.conditions);
  } catch (error) {
    return {
      kind: "error",
      error: {
        code: "invalid-input",
        data: { conditions: input.conditions },
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }

  const refusals = input.refusals ?? [];
  if (refusals.length > 0) {
    const refusedInvokes = refusals.filter((refusal) => isInvoke(refusal.need));
    if (refusedInvokes.length === 0) {
      return {
        kind: "verdict",
        label: "open",
        reason:
          "the kernel could not perform every recipe this check names, so nothing decides it: " +
          refusals.map((refusal) => refusal.error.message).join("; "),
      };
    }
    return {
      kind: "verdict",
      label: "open",
      reason:
        "the kernel could not invoke what decides every expectation this check names, so nothing decides it: " +
        refusedInvokes
          .map((refusal) => (refusal.need as ExpectationInvoke).contribution + ": " + refusal.error.message)
          .join("; "),
    };
  }

  if (input.evidence.length === 0) {
    return {
      kind: "request",
      needs: parameters.recipes.map((recipe) => ({ kind: recipe.kind, recipe: recipe.recipe })),
    };
  }

  try {
    const byName = evidenceByRecipeName(parameters, input.evidence);
    const invocations = input.invocations ?? [];
    const invocationFor = (expectation: ContributedExpectation): RuleInvocation | undefined =>
      invocations.find(
        (invocation) =>
          isInvoke(invocation.need) &&
          invocation.need.contribution === expectation.kind &&
          sameValue(invocation.need.input.expectation, expectation),
      );
    const unanswered = parameters.expectations.filter(
      (expectation) => !isInlineExpectation(expectation) && invocationFor(expectation) === undefined,
    );
    if (unanswered.length > 0) {
      return {
        kind: "request",
        needs: unanswered.map((expectation) => ({
          kind: "invoke",
          contribution: expectation.kind,
          input: { expectation, evidence: byName },
        })),
      };
    }

    const fetched = new Set(parameters.recipes.filter(({ kind }) => kind === "fetch").map(({ name }) => name));
    const ended = parameters.recipes.find((recipe) => byName[recipe.name]?.timedOut === true);
    if (ended !== undefined) {
      const entry = byName[ended.name]!;
      return { kind: "verdict", label: "open", reason: undecidedBy(ended.name, entry, 0, DECIDED_NO), undecided: true };
    }
    const outcomes: Outcome[] = [];
    for (const expectation of parameters.expectations) {
      if (isInlineExpectation(expectation)) {
        outcomes.push(evaluateExpectation(expectation, byName, fetched));
        continue;
      }
      const answer = expectationAnswer(invocationFor(expectation)!.output);
      if (answer === undefined) {
        return {
          kind: "verdict",
          label: "open",
          reason:
            "the contribution " +
            expectation.kind +
            " did not answer whether the expectation was met and why, so it decides no expectation and nothing decides this check",
        };
      }
      outcomes.push(answer);
    }
    const failed =
      outcomes.find((outcome) => !outcome.met && outcome.untested === true) ?? outcomes.find((outcome) => !outcome.met);
    if (failed === undefined) {
      return { kind: "verdict", label: "holds", reason: outcomes.map((outcome) => outcome.reason).join("; ") };
    }
    return failed.untested === true
      ? { kind: "verdict", label: "open", reason: failed.reason, undecided: true }
      : { kind: "verdict", label: "fails", reason: failed.reason };
  } catch (error) {
    return {
      kind: "error",
      error: {
        code: "invalid-input",
        data: { conditions: input.conditions },
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

const DECLARATIVE_ID = MODULE_NAME + "/declarative";

const DECLARATIVE_CONTRIBUTIONS: readonly ContributionEntry[] = [
  {
    kind: "rule",
    id: DECLARATIVE_ID,
    version: "1",
    input: true,
    output: true,
    documentation:
      "the interpreter every rule with no code of its own names: reads a canonical parameter object of recipes and expectations from its conditions, requests the recipes as needs, and compares the selected items against the expectations",
    runsOnTree: "when-its-recipes-do",
  },
];

/** One sentence about one repository; the command checking it is a condition, never identity, so
 * re-checking on a moved tree moves the same claim. */
const CLAIM_TYPE_CONTRIBUTIONS: readonly ContributionEntry[] = [
  {
    kind: "claim-type",
    id: MODULE_NAME + "/check@1",
    version: "1",
    input: { identityDimensions: ["statement"] },
    output: true,
    documentation:
      "a sentence about the repository it stands in, identified by its statement, checked by the command beside it",
  },
];

// Every setting the kernel consults is a slot declared here, so a receiver reads each default.

/** Carries the slot in the envelope's fixed halves, since nothing invokes a slot. */
function slotContribution(
  name: string,
  schema: unknown,
  layers: readonly string[],
  hasDefault: boolean,
  defaultValue: unknown,
  documentation: string,
): ContributionEntry {
  return {
    kind: "slot",
    id: MODULE_NAME + "/" + name,
    version: "1",
    input: { layers: [...layers], hasDefault, default: defaultValue },
    output: schema,
    documentation,
  };
}

const ISOLATION_POLICY_SCHEMA = { type: "string", enum: ["refuse", "ask", "degrade"] };

/** A rate or a bound, never near 2^53, so it stays a number. */
const NON_NEGATIVE_INTEGER_SCHEMA = { type: "integer", minimum: 0 };

const INVOCATION_LIMITS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["timeLimitMs", "memoryLimitMb"],
  properties: {
    timeLimitMs: { type: "integer", minimum: 1 },
    memoryLimitMb: { type: "integer", minimum: 1 },
  },
};

const SLOT_CONTRIBUTIONS: readonly ContributionEntry[] = [
  slotContribution(
    "isolation-policy",
    ISOLATION_POLICY_SCHEMA,
    ["project"],
    true,
    "refuse",
    "what a run does when its declared isolation level cannot be held: refuse before anything spawns, ask and record the person's answer beside the declared level, or degrade and record both the declared and the held level",
  ),
  slotContribution(
    "resolution-age",
    NON_NEGATIVE_INTEGER_SCHEMA,
    ["project"],
    true,
    0,
    "how old, in milliseconds, a resolution receipt may be before the resolution table redoes it rather than reusing it; zero means fresh per evaluation, still once per reference within it",
  ),
  slotContribution(
    "need-concurrency",
    { type: "integer", minimum: 1 },
    ["project"],
    true,
    1,
    "how many needs the restart loop may perform at once within one round",
  ),
  slotContribution(
    "invocation-limits",
    INVOCATION_LIMITS_SCHEMA,
    ["project"],
    true,
    { timeLimitMs: 2000, memoryLimitMb: 64 },
    "the time and memory limit every host bounds one invocation by",
  ),
  slotContribution(
    "pack-irreversible",
    { type: "boolean" },
    ["project"],
    true,
    false,
    "whether an operation a pack contributes may declare an irreversible effect — project-layer only, because a pack cannot grant itself the thing this decides",
  ),
];

// Declared once, so the runner's authorisation lookup and `doctor` read one list.

/** Carries the requirement in the envelope's `input` half, since nothing invokes a requirement. */
function requirementContribution(
  binary: string,
  versionPredicate: string | null,
  neededBy: string,
  install: string,
): ContributionEntry {
  return {
    kind: "requirement",
    id: MODULE_NAME + "/" + binary,
    version: "1",
    input: { binary, versionPredicate, neededBy, install },
    output: true,
    documentation: binary + ", needed by " + neededBy,
  };
}

const REQUIREMENT_CONTRIBUTIONS: readonly ContributionEntry[] = [
  requirementContribution(
    "git",
    ">=2.40",
    "the store's own put, list and swap operations, and every substrate resolved from a git tree",
    "install git from your platform's own package manager, or from git-scm.com",
  ),
  requirementContribution(
    "ssh-keygen",
    null,
    "signing and verifying an attestation's sidecar signature",
    "install the OpenSSH client, which ships ssh-keygen, from your platform's own package manager",
  ),
  requirementContribution(
    "node",
    ">=24",
    "the module hosts' own subprocess isolation and every recipe this distribution spawns Node.js for",
    "install Node.js 24 or later from nodejs.org, or from your platform's own package manager",
  ),
  requirementContribution(
    "docker",
    null,
    "a recipe declaring a container image substrate",
    "install Docker from docker.com, or your platform's own container engine package",
  ),
  requirementContribution(
    "strace",
    null,
    "a trace of what a claim's run reads in its tree, the evidence a narrowing of its inputs rests on",
    "install strace from your Linux distribution's own package manager",
  ),
  requirementContribution(
    "unshare",
    null,
    "a process namespace for a traced run, so the command cannot reach its tracer to forge the trace",
    "install util-linux from your Linux distribution's own package manager",
  ),
];

export function invoke(requestBytes: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(requestBytes);
  const request = JSON.parse(text) as EnvelopeRequest;

  if (request.contribution === "describe") {
    return respond([
      ...PARSER_CONTRIBUTIONS,
      ...DECLARATIVE_CONTRIBUTIONS,
      ...CLAIM_TYPE_CONTRIBUTIONS,
      ...SLOT_CONTRIBUTIONS,
      ...REQUIREMENT_CONTRIBUTIONS,
    ]);
  }

  if (request.contribution === "parser") {
    const parser = PARSERS[request.id];
    if (parser === undefined) {
      return respondError(
        "unknown-contribution",
        { id: request.id, contribution: request.contribution },
        request.id + " names a parser this module does not contribute",
      );
    }
    return respond(parser(request.input as ParserInput));
  }

  if (request.contribution === "rule" && request.id === DECLARATIVE_ID) {
    return respond(decideDeclarative(request.input as RuleInput));
  }

  return respondError(
    "unknown-contribution",
    { id: request.id, contribution: request.contribution },
    request.id + " names a contribution this module does not answer",
  );
}
