import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

interface Request {
  readonly id?: string | number | null;
  readonly method?: unknown;
  readonly params?: { readonly protocolVersion?: unknown };
}

/** Answers the MCP handshake with the refusal as its instructions and every call's error, so a
 * client sees why musai is absent on an older Node rather than a server that died. */
export async function serveOldNodeRefusal(refusal: string, input: Readable, output: Writable): Promise<void> {
  const answer = (id: string | number | null, body: Record<string, unknown>): void => {
    output.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
  };
  for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
    let request: Request;
    try {
      request = JSON.parse(line) as Request;
    } catch {
      continue;
    }
    if (request.id === undefined) {
      continue;
    }
    const id = request.id;
    if (request.method === "initialize") {
      const asked = request.params?.protocolVersion;
      answer(id, {
        result: {
          protocolVersion: typeof asked === "string" ? asked : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "musai", version: "0" },
          instructions: `musai cannot start here: ${refusal}. Tell the person so; no musai tool is available until then.`,
        },
      });
    } else if (request.method === "tools/list") {
      answer(id, { result: { tools: [] } });
    } else if (request.method === "ping") {
      answer(id, { result: {} });
    } else {
      answer(id, { error: { code: -32601, message: refusal } });
    }
  }
}
