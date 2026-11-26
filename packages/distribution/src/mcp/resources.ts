import {
  lookupOperation,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  runHandler,
} from "@musai/api-core";
import type { McpResources, ReadResourceResult } from "@musai/mcp";
import { canonicalBytes, versionString } from "@musai/records";

/** Everything after the prefix is the slot, unparsed, so a URI-shaped slot stays one slot. */
const CLAIM_URI_PREFIX = "claim://";
const CLAIM_URI_TEMPLATE = `${CLAIM_URI_PREFIX}{slot}`;

function textContents(uri: string, mimeType: string, text: string): ReadResourceResult["contents"][number] {
  return { uri, mimeType, text };
}

async function readClaimResource(
  uri: string,
  slot: string,
  registry: ReadonlyMap<string, OperationDescriptor>,
  context: OperationContext,
): Promise<ReadResourceResult> {
  const claimStatus = lookupOperation(registry, "claim.status", versionString("4"));
  const output = await runHandler(claimStatus, { claim: slot }, context);
  return { contents: [textContents(uri, "application/json", new TextDecoder().decode(canonicalBytes(output)))] };
}

/** Resolves a resource URI to its content; one naming nothing real is refused, never an empty
 * document, since an absent claim and an empty answer are different facts. */
async function readResource(
  registry: ReadonlyMap<string, OperationDescriptor>,
  context: OperationContext,
  uri: string,
): Promise<ReadResourceResult> {
  if (uri.startsWith(CLAIM_URI_PREFIX)) {
    return readClaimResource(uri, uri.slice(CLAIM_URI_PREFIX.length), registry, context);
  }
  throw new OperationError({ reason: "no-such-record", about: [uri], detail: `no resource named ${uri}` });
}

export const MUSAI_RESOURCES: McpResources = {
  resources: [],
  templates: [{ uriTemplate: CLAIM_URI_TEMPLATE, name: "claim", mimeType: "application/json" }],
  read: (session, uri) => readResource(session.distribution.registry, session.context, uri),
};
