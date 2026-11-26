import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { expect } from "vitest";

/** A tool as the MCP server lists it: as declared, taking the directory a call stands in. */
export function listedTool(tool: Tool): Tool {
  const properties = { ...tool.inputSchema.properties, directory: expect.objectContaining({ type: "string" }) };
  return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
}
