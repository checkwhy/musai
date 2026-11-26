import { PassThrough } from "node:stream";
import { describe, expect, test } from "vitest";
import { serveOldNodeRefusal } from "../src/old-node-mcp.js";

const REFUSAL = "musai needs Node 24 or later, and this is Node 20.20.2: install a newer Node and run it again";

async function exchange(requests: readonly unknown[]): Promise<Record<string, unknown>[]> {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk));
  const served = serveOldNodeRefusal(REFUSAL, input, output);
  input.end(requests.map((request) => `${typeof request === "string" ? request : JSON.stringify(request)}\n`).join(""));
  await served;
  return Buffer.concat(chunks)
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("the MCP server on a Node below the floor", () => {
  test("completes the handshake with the refusal in its instructions and lists no tool", async () => {
    const [initialized, listed] = await exchange([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);

    expect(initialized).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-06-18", serverInfo: { name: "musai" } },
    });
    expect((initialized as { result: { instructions: string } }).result.instructions).toContain(REFUSAL);
    expect(listed).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
  });

  test("answers any other request with the refusal as its error, passing over a line that is no JSON", async () => {
    const answers = await exchange(["{", { jsonrpc: "2.0", id: "call", method: "tools/call", params: { name: "x" } }]);

    expect(answers).toEqual([{ jsonrpc: "2.0", id: "call", error: { code: -32601, message: REFUSAL } }]);
  });
});
