import {
  type JsonSchema,
  lookupOperation,
  type OperationContext,
  type OperationDescriptor,
  principalNameFromEnvironment,
  runHandler,
} from "@musai/api-core";
import { type CallToolResult, elicitGateAnswer, type Server, type Tool, titledSingleSelect } from "@musai/mcp";
import {
  PRIVATE_DECLARE_OUTPUT_SCHEMA,
  type PrivateDeclareInput,
  type PrivateDeclareOutput,
  privateDeclare,
} from "../ops/private.js";
import { validatedResult } from "./result.js";

/** `private.declare`'s own projected name, so no session offers a model a removal it can answer. */
export const PRIVATE_CONFIRMATION_TOOL_NAME = "private_declare";

/** Why nothing was taken off: the person's answer, a failed question, or no one to ask. */
const CONFIRMATIONS = ["keep", "decline", "cancel", "expired", "failed", "unasked"] as const;

type Confirmation = (typeof CONFIRMATIONS)[number];

const PRIVATE_CONFIRMATION_OUTPUT_SCHEMA: JsonSchema = {
  ...PRIVATE_DECLARE_OUTPUT_SCHEMA,
  properties: {
    ...PRIVATE_DECLARE_OUTPUT_SCHEMA.properties,
    confirmation: { enum: [...CONFIRMATIONS] },
  },
};

export const PRIVATE_CONFIRMATION_TOOL: Tool = {
  name: PRIVATE_CONFIRMATION_TOOL_NAME,
  description: `${privateDeclare.documentation} With remove, a client that can ask its person shows them the paths and takes off only what they confirm; where none can be asked, nothing is taken off.`,
  inputSchema: privateDeclare.input as Tool["inputSchema"],
  outputSchema: PRIVATE_CONFIRMATION_OUTPUT_SCHEMA as Tool["outputSchema"],
};

const KEPT: Readonly<Record<Confirmation, string>> = {
  keep: "the person kept them private",
  decline: "the person declined to take them off",
  cancel: "the client cancelled the question to its person, so nothing was taken off",
  expired: "the person did not answer in time, so nothing was taken off",
  failed: "the client could not put the question to its person, which counts as a decline",
  unasked:
    "this client declares no way to ask its person, and only the person takes a private path off, on the prompt a client that can ask shows them",
};

function result(output: PrivateDeclareOutput & { readonly confirmation?: Confirmation }): CallToolResult {
  const text = privateDeclare.renderText(output);
  return validatedResult(
    PRIVATE_CONFIRMATION_TOOL_NAME,
    PRIVATE_CONFIRMATION_OUTPUT_SCHEMA,
    output,
    output.confirmation === undefined ? text : `${text}\n${KEPT[output.confirmation]}`,
  );
}

async function askedPerson(
  server: Pick<Server, "elicitInput">,
  removed: readonly string[],
): Promise<Confirmation | "remove"> {
  const outcome = await elicitGateAnswer(server, {
    message: `Take ${removed.join(", ")} off the private paths? A check may then read ${removed.length === 1 ? "it" : "them"}, and a script carry ${removed.length === 1 ? "it" : "them"} to whoever runs it.`,
    field: titledSingleSelect("Take off?", [
      { const: "remove", title: "Take them off: they may be read and carried" },
      { const: "keep", title: "Keep them private" },
    ]),
  }).catch(() => ({ answered: false, action: "failed" }) as const);
  if (!outcome.answered) {
    return outcome.action;
  }
  return outcome.value === "remove" ? "remove" : "keep";
}

/** Adds as the model asks; takes paths off only on the person's answer to the client's prompt,
 * the one channel a model cannot answer for them. */
export async function declarePrivateWithConfirmation(
  registry: ReadonlyMap<string, OperationDescriptor>,
  server: Pick<Server, "elicitInput" | "getClientCapabilities">,
  context: OperationContext,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const input = args as unknown as PrivateDeclareInput;
  const descriptor = lookupOperation(registry, privateDeclare.id, privateDeclare.version) as OperationDescriptor<
    PrivateDeclareInput,
    PrivateDeclareOutput
  >;
  const asked = { ...context, ...principalNameFromEnvironment() };
  if (input.remove !== true) {
    return result(await runHandler(descriptor, input, { ...asked, via: "model" }));
  }
  const confirmed: OperationContext = { ...asked, via: "elicitation" };
  const shown = await runHandler(descriptor, input, { ...confirmed, mode: "plan" });
  if (shown.removed.length === 0) {
    return result(shown);
  }
  const kept = { paths: [...shown.paths, ...shown.removed].sort(), added: [], removed: [] };
  if (server.getClientCapabilities()?.elicitation === undefined) {
    return result({ ...kept, confirmation: "unasked" });
  }
  const answer = await askedPerson(server, shown.removed);
  if (answer !== "remove") {
    return result({ ...kept, confirmation: answer });
  }
  return result(await runHandler(descriptor, input, confirmed));
}
