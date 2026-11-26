import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  type ClientCapabilities,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { OperationContext, OperationDescriptor } from "@musai/api-core";
import { type CallToolResult, createMcpServer, type McpDistribution, toolNameFor } from "@musai/mcp";
import { initWorkspace } from "@musai/store";
import { fixedClock, installEmptyModule, placeWorkspaceKey } from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { REGISTRY } from "../../src/index.js";
import { MUSAI_MCP } from "../../src/mcp/extension.js";

const now = fixedClock("2026-01-01T00:00:00.000Z");

describe("musai's MCP server, built from MUSAI_MCP", () => {
  let workspace: string;
  const scope = "default";
  let context: OperationContext;
  let server: Server;
  let client: Client;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-mcp-extension-"));
    await placeWorkspaceKey((await initWorkspace(workspace, { now })).gitDir, now);
    context = { workspace, scope, now };
  });

  afterEach(async () => {
    await client.close();
    await server.close();
    await rm(workspace, { recursive: true, force: true });
  });

  /** A client with `capabilities`, connected in memory to a fresh server over `distribution`. */
  async function connect(
    distribution: McpDistribution = MUSAI_MCP,
    capabilities: ClientCapabilities = {},
    lab = true,
  ): Promise<void> {
    server = createMcpServer(distribution, context, { lab, json: true });
    client = new Client({ name: "musai-extension-client", version: "1.0.0" }, { capabilities });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  }

  test("declares the tools and resources capabilities", async () => {
    await connect();

    expect(client.getServerCapabilities()).toEqual({
      tools: { listChanged: true },
      resources: { listChanged: true },
    });
  });

  test("lists no fixed resource, and the claim template", async () => {
    await connect();

    const { resources } = await client.listResources();
    const { resourceTemplates } = await client.listResourceTemplates();

    expect(resources).toEqual([]);
    expect(resourceTemplates).toEqual([{ uriTemplate: "claim://{slot}", name: "claim", mimeType: "application/json" }]);
  });

  test("outside lab, refuses a call by the name of each operation it does not list, and reaches each it lists", async () => {
    await connect(MUSAI_MCP, {}, false);

    const listed = (await client.listTools()).tools.map((tool) => tool.name);
    const reasons = new Map<string, unknown>();
    for (const name of [...REGISTRY.values()].map(toolNameFor)) {
      const result = (await client.callTool({ name, arguments: {} })) as CallToolResult;
      const text = (result.content[0] as { text: string }).text;
      reasons.set(name, result.isError === true ? (JSON.parse(text) as { reason: string }).reason : "answered");
    }

    expect(listed.length).toBeGreaterThan(0);
    for (const [name, reason] of reasons) {
      expect([name, reason === "unknown-operation"]).toEqual([name, !listed.includes(name)]);
    }
    expect(reasons.get("scope_drop")).toBe("unknown-operation");
  });

  test("after an install, sends the tools and resources list-changed notifications", async () => {
    await installEmptyModule(workspace, scope, "musai-extension-fixture", now);
    await connect();
    const received: string[] = [];
    client.setNotificationHandler(ToolListChangedNotificationSchema, (notification) => {
      received.push(notification.method);
    });
    client.setNotificationHandler(ResourceListChangedNotificationSchema, (notification) => {
      received.push(notification.method);
    });

    await client.listTools();
    await client.ping();

    expect(received).toEqual(["notifications/tools/list_changed", "notifications/resources/list_changed"]);
  });

  /** `MUSAI_MCP` with the registry entry `key` replaced, so its registry and musai's differ. */
  function replacingOne(key: string, descriptor: OperationDescriptor): McpDistribution {
    return { ...MUSAI_MCP, registry: new Map(REGISTRY).set(key, descriptor) };
  }

  test("reads claim:// through the registry of the distribution the server was built from", async () => {
    const asked: unknown[] = [];
    const status = REGISTRY.get("claim.status@4")!;
    const answer = {
      label: "open",
      reason: "no-evidence",
      decidedBy: null,
      exitCode: null,
      comparison: { via: "none", winner: "none", rival: null, corroborated: [] },
    };
    await connect(
      replacingOne("claim.status@4", {
        ...status,
        handler: async (input) => {
          asked.push(input);
          return answer;
        },
      }),
    );

    const { contents } = await client.readResource({ uri: "claim://a-slot" });

    const [content] = contents;
    if (content === undefined || !("text" in content)) {
      throw new Error("a read of claim:// answered with no text content");
    }
    expect(JSON.parse(content.text)).toEqual(answer);
    expect(asked).toEqual([{ claim: "a-slot" }]);
  });
});
