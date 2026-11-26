import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { type CallToolResult, createMcpServer } from "@musai/mcp";
import { fixedClock } from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MUSAI_MCP } from "../../src/mcp/extension.js";

describe("what a model reads from the MCP server", () => {
  let root: string;
  let folder: string;
  let session: { readonly server: Server; readonly client: Client } | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "musai-mcp-model-text-"));
    folder = join(root, "folder");
    await mkdir(folder);
    await writeFile(join(folder, "ok.js"), "process.exit(0);\n");
  });

  afterEach(async () => {
    await session?.client.close();
    await session?.server.close();
    await rm(root, { recursive: true, force: true });
  });

  async function connect(json: boolean): Promise<Client> {
    const context = { workspace: join(root, "home"), scope: "default", now: fixedClock("2026-11-12T00:00:00.000Z") };
    const server = createMcpServer(MUSAI_MCP, context, { lab: false, json });
    const client = new Client({ name: "a model's client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    session = { server, client };
    return client;
  }

  const checkOk = (client: Client) =>
    client.callTool({
      name: "check_run",
      arguments: { statement: "ok.js exits cleanly", command: ["node", "ok.js"], directory: folder },
    }) as Promise<CallToolResult>;

  test("is the sentences the CLI prints, with no JSON a client would show in their place", async () => {
    const client = await connect(false);
    const { tools } = await client.listTools();
    expect(tools.filter((tool) => tool.outputSchema !== undefined).map(({ name }) => name)).toEqual([]);
    const result = await checkOk(client);
    expect(result.structuredContent).toBeUndefined();
    const text = result.content.map((item) => (item.type === "text" ? item.text : "")).join("\n");
    expect(text).toMatch(/✓ holds · [0-9a-f]{12}/);
    expect(text).not.toContain('"label"');
  });

  test("loads the three tools a model reaches for first up front, and gives every tool words to be found by", async () => {
    const client = await connect(false);
    const { tools } = await client.listTools();

    expect(tools.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true).map(({ name }) => name)).toEqual([
      "check_run",
      "claim_status",
      "render_markdown",
    ]);
    expect(tools.filter((tool) => typeof tool._meta?.["anthropic/searchHint"] !== "string")).toEqual([]);
  });

  test("carries the JSON as structured content for a client that launched the server with --json", async () => {
    const client = await connect(true);
    const result = await checkOk(client);
    expect(result.structuredContent).toMatchObject({ label: "holds", files: 1 });
  });

  const textOf = (result: CallToolResult) =>
    result.content.map((item) => (item.type === "text" ? item.text : "")).join("\n");

  test("names the call to make next where a refusal offers a near claim", async () => {
    const client = await connect(false);
    const short = /holds · ([0-9a-f]{12})/.exec(textOf(await checkOk(client)))![1]!;

    const refused = (await client.callTool({
      name: "claim_status",
      arguments: { claim: "Is it still true that ok.js exits cleanly?", plan: true, directory: folder },
    })) as CallToolResult;

    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(`next: claim_status {"claim":"${short}"}`);
  });
});
