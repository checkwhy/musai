import { type ContributionEntry, recipeStandsOnTree, ruleRunsOnTree, type VersionString } from "@musai/records";
import type { RuleInput, RuleOutput } from "../rule/contract.js";
import {
  ENVELOPE_PROTOCOL,
  type EnvelopeError,
  type EnvelopeRequest,
  type EnvelopeResponse,
  type InvokedContribution,
} from "../rule/envelope.js";
import type { HostInvocation, InvocationLimits, Invoker } from "../rule/host.js";
import { InProcessHost } from "../rule/host.js";

/** A module host. `load` answers an opaque handle, never a callable that could reach around the
 * envelope. */
export interface ModuleHost<Loaded = unknown> {
  load(modulePath: string, exportName: string): Promise<Loaded>;
  /** Invokes one contribution; its entry and point are handed in, since a host holds no fold. */
  invoke(
    loaded: Loaded,
    request: EnvelopeRequest,
    contribution: InvokedContribution,
    limits?: InvocationLimits,
  ): Promise<HostInvocation>;
  /** Releases a live resource, such as a worker, that would keep the caller's process running. */
  close?(): Promise<void>;
}

/** A bundle may hold several contributions, so one is named by id and version. */
export interface HostContribution extends InvokedContribution {
  readonly id: string;
  readonly version: VersionString;
}

/** Why a rule's request for a run on the working tree breaks its declaration, or `undefined`:
 * the claim's repository names that tree, so the kernel runs it only where the rule said. */
function undeclaredTreeRun(entry: ContributionEntry, input: RuleInput, output: RuleOutput): EnvelopeError | undefined {
  if (output.kind !== "request" || ruleRunsOnTree(entry.runsOnTree, input.conditions)) {
    return undefined;
  }
  if (!output.needs.some((need) => need.kind === "run" && recipeStandsOnTree(need.recipe))) {
    return undefined;
  }
  const declared = JSON.stringify(entry.runsOnTree ?? null);
  const why =
    entry.runsOnTree === "when-its-recipes-do"
      ? "and no recipe in the claim's conditions stands on one"
      : 'where a rule whose runs stand on the caller\'s working tree declares "always"';
  return {
    code: "invalid-output",
    data: { entry: entry.id, runsOnTree: entry.runsOnTree ?? null },
    message: `${entry.id} requested a run on the working tree and declares runsOnTree ${declared}, ${why}`,
  };
}

/** Adapts a host bound to one loaded module into a rule invoker; an envelope failure becomes an
 * error output. The request names `rule`, so a host refuses a non-rule entry. */
export function invokerFromModuleHost<Loaded>(
  host: ModuleHost<Loaded>,
  loaded: Loaded,
  contribution: HostContribution,
  limits?: InvocationLimits,
): Invoker {
  return {
    invoke: async (input: RuleInput) => {
      const request: EnvelopeRequest = {
        protocol: ENVELOPE_PROTOCOL,
        contribution: "rule",
        id: contribution.id,
        version: contribution.version,
        input,
      };
      const { response, readLog }: HostInvocation = await host.invoke(loaded, request, contribution, limits);
      if (!response.ok) {
        return { output: { kind: "error", error: response.error }, readLog };
      }
      const output = response.output as RuleOutput;
      const undeclared = undeclaredTreeRun(contribution.entry, input, output);
      return { output: undeclared === undefined ? output : { kind: "error", error: undeclared }, readLog };
    },
  };
}

/** The host a caller invokes through: a test hands in a fake, any other caller the default. */
export type HostFactory = () => ModuleHost;

export const inProcessHost: HostFactory = () => new InProcessHost();

/** Invokes the bundle through a host made for the call, always closed after. */
export async function invokeThroughHost(
  makeHost: HostFactory,
  modulePath: string,
  request: EnvelopeRequest,
  contribution: InvokedContribution,
  limits?: InvocationLimits,
): Promise<EnvelopeResponse> {
  const host = makeHost();
  try {
    const loaded = await host.load(modulePath, "invoke");
    const { response } = await host.invoke(loaded, request, contribution, limits);
    return response;
  } finally {
    await host.close?.();
  }
}
