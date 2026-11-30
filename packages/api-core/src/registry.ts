import {
  type Action,
  type ContributionEntry,
  type EffectClass,
  isOperationContribution,
  isReason,
  type Reason,
  SchemaCompiler,
  type VersionString,
} from "@musai/records";
import type { OperationContext } from "./context.js";
import type { NamedManifest } from "./contribution.js";

export type { Mode, OperationContext, WorkspaceRefusal } from "./context.js";

export type JsonSchema = boolean | Record<string, unknown>;

export interface CliProjection {
  readonly verb: string;
  readonly positional: readonly string[];
  readonly flags: readonly string[];
  readonly describe: string;
  /** The noun a two-word verb hangs off, set only where the bare verb would be ambiguous. */
  readonly group?: string;
  /** The array input that takes every word after the positionals, `--` and options included,
   * and may be left out where the input does not require it. */
  readonly rest?: string;
  /** The object input `--input <file>` fills with the file's JSON, `-` reading standard input. */
  readonly input?: string;
  /** The inputs any one of which, given, chooses this operation over the one whose `verb` it
   * shares, so one command answers for both. */
  readonly selectedBy?: readonly string[];
  /** A flag's name on the command line where it is not its input's. */
  readonly spelled?: Readonly<Record<string, string>>;
}

/** A flag as a command line spells it: its own spelling where it has one, else its input's. */
export function flagSpelling(cli: CliProjection, flag: string): string {
  return (cli.spelled?.[flag] ?? flag).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** One kernel verb, declared once and projected onto every transport. */
export interface OperationDescriptor<TInput = unknown, TOutput = unknown> {
  readonly id: string;
  readonly version: VersionString;
  readonly input: JsonSchema;
  readonly output: JsonSchema;
  readonly effect: EffectClass;
  /** Checked by `perform` before any plan applies; a finer check, such as a ruling's tier, is the
   * minting verb's own. */
  readonly authority: Action | null;
  /** `false` for a verb driving a kernel primitive with nothing to preview. */
  readonly plans: boolean;
  /** The closed set of refusals it may emit. */
  readonly reasons: readonly Reason[];
  readonly documentation: string;
  /** Its input fields, dotted, that name a file or directory on this machine. */
  readonly paths?: readonly string[];
  /** Its top-level input fields a person types as text a record states, composed to NFC first. */
  readonly statements?: readonly string[];
  /** It makes the workspace it runs in, so a surface started where none stands offers it alone. */
  readonly makesWorkspace?: boolean;
  /** It reads no workspace of its caller's, so a surface where none stands yet serves it as is. */
  readonly needsNoWorkspace?: boolean;
  /** It reads claims, so where no workspace stands yet it answers that there are none, writing
   * nothing, rather than refusing. */
  readonly readsClaims?: boolean;
  readonly cli: CliProjection;
  renderText(output: TOutput): string;
  /** A failing report says so through its output, so an exit code stays a rendering concern. */
  exitCode(output: TOutput): number;
  handler(input: TInput, context: OperationContext): Promise<TOutput>;
}

/** Raised beneath every operation by a store, runner or fold and passed through as raised, so no
 * operation need declare one. */
export const KERNEL_LEVEL_REASONS: ReadonlySet<Reason> = new Set<Reason>([
  "workspace-incomplete",
  "tool-unavailable",
  "undeclared-binary",
  "record-corrupted",
  "declaration-conflict",
  "unsupported-format",
]);

export class DuplicateOperationError extends Error {
  constructor(first: OperationDescriptor, second: OperationDescriptor) {
    super(
      `two operations declare ${first.id}@${first.version}: "${first.documentation}" and "${second.documentation}"`,
    );
    this.name = "DuplicateOperationError";
  }
}

function registryKey(descriptor: Pick<OperationDescriptor, "id" | "version">): string {
  return `${descriptor.id}@${descriptor.version}`;
}

/** The lookup every surface projects from, in ascending `id@version` order so listings are
 * byte-stable. */
export function buildRegistry(
  descriptors: readonly OperationDescriptor[],
  deprecated: ReadonlySet<Reason>,
): ReadonlyMap<string, OperationDescriptor> {
  const sorted = [...descriptors].sort((a, b) => {
    const keyA = registryKey(a);
    const keyB = registryKey(b);
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  const registry = new Map<string, OperationDescriptor>();
  for (const descriptor of sorted) {
    const key = registryKey(descriptor);
    const existing = registry.get(key);
    if (existing !== undefined) {
      throw new DuplicateOperationError(existing, descriptor);
    }
    if (descriptor.cli === undefined) {
      throw new Error(`operation ${key} declares no CLI projection`);
    }
    for (const reason of descriptor.reasons) {
      if (!isReason(reason)) {
        throw new Error(`operation ${key} declares a reason outside the kernel's closed vocabulary: ${String(reason)}`);
      }
      if (deprecated.has(reason)) {
        throw new Error(`operation ${key} declares a deprecated reason, never newly declarable: ${reason}`);
      }
    }
    registry.set(key, descriptor);
  }
  return registry;
}

/** The command every operation outside a distribution's public set hangs under. */
export const LAB_COMMAND = "lab";

/** Every command a surface spells first, so a module named for one would shadow a kernel verb. A
 * command line parser answers `help` at every level. */
export function kernelCommandNames(
  registry: ReadonlyMap<string, OperationDescriptor>,
  publicOperations: ReadonlySet<string> | undefined,
): ReadonlySet<string> {
  const names = new Set(["help"]);
  for (const [key, descriptor] of registry) {
    if (publicOperations !== undefined && !publicOperations.has(key)) {
      names.add(LAB_COMMAND);
    } else {
      names.add(descriptor.cli.group ?? descriptor.cli.verb);
    }
  }
  return names;
}

/** A module's operation or reader as a verb under the module's own name. */
export interface InstalledOperation {
  readonly moduleName: string;
  readonly verb: string;
  readonly entry: ContributionEntry;
}

/** A command two or more claim, with every claimant, since preferring one would hide the
 * collision from the others. */
export interface CommandCollision {
  readonly command: string;
  readonly claimants: readonly string[];
}

export interface InstalledOperations {
  readonly projected: readonly InstalledOperation[];
  readonly collisions: readonly CommandCollision[];
}

/** By module name, then verb, so two reads at one head list alike. A module named for a kernel
 * command projects no verb, and a verb two of its versions claim projects neither. */
export function installedOperations(
  manifests: readonly NamedManifest[],
  kernelNames: ReadonlySet<string>,
): InstalledOperations {
  const projected: InstalledOperation[] = [];
  const collisions: CommandCollision[] = [];
  for (const { moduleName, manifest } of [...manifests].sort((a, b) => (a.moduleName < b.moduleName ? -1 : 1))) {
    const operations = manifest.contributions.filter(
      (entry) => isOperationContribution(entry) || entry.kind === "reader",
    );
    if (operations.length === 0) {
      continue;
    }
    if (kernelNames.has(moduleName)) {
      collisions.push({
        command: moduleName,
        claimants: [
          `the kernel's own command ${moduleName}`,
          ...operations.map((entry) => `module ${moduleName}'s ${entry.id}@${entry.version}`),
        ],
      });
      continue;
    }
    const byVerb = new Map<string, ContributionEntry[]>();
    for (const entry of operations) {
      const verb = entry.id.slice(moduleName.length + 1);
      byVerb.set(verb, [...(byVerb.get(verb) ?? []), entry]);
    }
    for (const [verb, entries] of [...byVerb].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (entries.length === 1 && verb !== "help") {
        projected.push({ moduleName, verb, entry: entries[0]! });
        continue;
      }
      collisions.push({
        command: `${moduleName} ${verb}`,
        claimants: [
          ...(verb === "help" ? [`the help every command answers`] : []),
          ...entries.map((entry) => `module ${moduleName}'s ${entry.id}@${entry.version}`),
        ],
      });
    }
  }
  return { projected, collisions };
}

export function lookupOperation(
  registry: ReadonlyMap<string, OperationDescriptor>,
  id: string,
  version: VersionString,
): OperationDescriptor {
  const key = `${id}@${version}`;
  const found = registry.get(key);
  if (found === undefined) {
    throw new Error(`no operation registered at ${key}`);
  }
  return found;
}

const schemas = new SchemaCompiler();

export type OperationInputValidation = { readonly ok: true } | { readonly ok: false; readonly errors: string };
export type OperationOutputValidation = { readonly ok: true } | { readonly ok: false; readonly errors: string };

export function validateOperationInput(descriptor: OperationDescriptor, input: unknown): OperationInputValidation {
  const validate = schemas.compile(descriptor.input);
  if (validate(input)) {
    return { ok: true };
  }
  return { ok: false, errors: schemas.errorsText(validate.errors) };
}

export function validateOperationOutput(descriptor: OperationDescriptor, output: unknown): OperationOutputValidation {
  const validate = schemas.compile(descriptor.output);
  if (validate(output)) {
    return { ok: true };
  }
  return { ok: false, errors: schemas.errorsText(validate.errors) };
}

export type SchemaValidation = { readonly ok: true } | { readonly ok: false; readonly errors: string };

export function validateAgainstSchema(schema: JsonSchema, value: unknown): SchemaValidation {
  const validate = schemas.compile(schema);
  if (validate(value)) {
    return { ok: true };
  }
  return { ok: false, errors: schemas.errorsText(validate.errors) };
}
