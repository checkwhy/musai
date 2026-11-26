import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { OperationError } from "@musai/api-core";
import { canonicalBytes, isKernelError, type KernelError, type Reason } from "@musai/records";
import { printable } from "@musai/run";
import { toolNameFor } from "./project.js";

/** Runs a list or read as one request of the session, refusing a dropped scope; hands it the tools
 * that make a workspace where none stands, or `undefined` where one does. */
export type ReadGuard = <T>(read: (makers: readonly string[] | undefined) => Promise<T>) => Promise<T>;

export function noWorkspaceRefusal(
  reason: Reason,
  name: string,
  workspace: string,
  makers: readonly string[],
): OperationError {
  const remedy = makers.length === 0 ? "this server offers no tool that makes one" : `${makers.join(" or ")} makes one`;
  return new OperationError({
    reason,
    about: [name],
    detail: `no workspace stands at ${workspace} yet to answer ${name}: ${remedy}`,
  });
}

/** The calls a refusal names next, as the tools a client calls and their arguments. */
function nextTools(
  error: KernelError,
): { readonly tool: string; readonly arguments: Readonly<Record<string, unknown>> }[] {
  return error.next.map(({ operation, input }) => ({ tool: toolNameFor({ id: operation }), arguments: input }));
}

/** What a refusal says on the wire, whether in a tool result's text or a JSON-RPC error's data. */
function refusalBody(error: KernelError): Record<string, unknown> {
  const next = nextTools(error);
  return { reason: error.reason, about: error.about, detail: error.detail, ...(next.length === 0 ? {} : { next }) };
}

/** As the CLI prints it, what was refused, why and what to do next, then the reason code and the
 * ids a model passes on; canonical JSON for a client that launched the server with `--json`. */
export function refusalText(error: KernelError, json: boolean): string {
  if (json) {
    return new TextDecoder().decode(canonicalBytes(refusalBody(error)));
  }
  const names = error.about.length === 0 ? "" : `; it names ${error.about.map((id) => printable(id)).join(", ")}`;
  const next = nextTools(error).map(({ tool, arguments: args }) => `\nnext: ${tool} ${JSON.stringify(args)}`);
  return `${error.detail}${next.join("")}\n(refused as ${error.reason}${names})`;
}

/** MCP gives a list, a read and a prompt no error result, so a refusal crosses as a JSON-RPC error
 * in the tool refusal's sentence, its body in `data` under `--json` alone. */
export async function refusalCrossingAsRpcError<T>(json: boolean, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isKernelError(error)) {
      throw error;
    }
    const crossing = new Error(refusalText(error, false));
    throw Object.assign(crossing, { code: ErrorCode.InternalError }, json ? { data: refusalBody(error) } : {});
  }
}
