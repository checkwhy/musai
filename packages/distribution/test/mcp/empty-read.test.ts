import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type CallToolResult, createMcpServer } from "@musai/mcp";
import { fixedClock } from "@musai/test-support";
import { expect, onTestFinished, test } from "vitest";
import { MUSAI_MCP } from "../../src/mcp/extension.js";

test("a read of claims where no workspace stands answers that there are none yet, and makes nothing", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "musai-empty-read-"));
  onTestFinished(() => rm(workspace, { recursive: true, force: true }));
  const server = createMcpServer(
    MUSAI_MCP,
    { workspace, scope: "default", now: fixedClock("2026-10-01T00:00:00.000Z") },
    { lab: false },
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  onTestFinished(() => client.close());

  for (const [name, args] of [
    ["claim_status", { claim: "bug 003 is still present" }],
    ["claim_why", { claim: "bug 003 is still present" }],
    ["render_markdown", {}],
  ] as const) {
    const read = (await client.callTool({ name, arguments: args })) as CallToolResult;
    expect(read.isError, name).not.toBe(true);
    expect((read.content[0] as { text: string }).text).toMatch(/^there are no claims here yet: .*check_run/);
  }
  expect(await readdir(workspace)).toEqual([]);
});
