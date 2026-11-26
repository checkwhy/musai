import { type JsonSchema, OperationError, validateAgainstSchema } from "@musai/api-core";
import type { CallToolResult } from "@musai/mcp";

/** `answer` as `tool`'s result once it meets the output schema the tool declares, `text` being
 * what the CLI prints for it; an answer that does not meet it is the tool's own defect. */
export function validatedResult(tool: string, schema: JsonSchema, answer: unknown, text: string): CallToolResult {
  const validation = validateAgainstSchema(schema, answer);
  if (!validation.ok) {
    throw new OperationError({ reason: "invalid-output", about: [tool], detail: validation.errors });
  }
  return { content: [{ type: "text", text }], structuredContent: answer as Record<string, unknown> };
}
