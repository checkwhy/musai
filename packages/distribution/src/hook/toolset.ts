import { open } from "node:fs/promises";
import { basename, delimiter, join } from "node:path";
import { isToolName } from "@musai/run";

/** Programs a runner reaches for by name: a Node package manager is Node code, and every one of
 * them runs a package's script through `sh` found on `PATH`. */
const RUNNER_TOOLS: ReadonlyMap<string, readonly string[]> = new Map([
  ["npm", ["node", "sh"]],
  ["pnpm", ["node", "sh"]],
  ["yarn", ["node", "sh"]],
  ["npx", ["node"]],
  ["bun", ["sh"]],
]);

const SHEBANG = /^#!\s*(\S+)((?:[ \t]+\S+)*)/;

async function firstLine(path: string): Promise<string | undefined> {
  try {
    await using file = await open(path);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(256), 0, 256, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0];
  } catch {
    return undefined;
  }
}

/** Only `env` finds its interpreter on `PATH`; an absolute one is run by the kernel as named. */
function interpreterOf(line: string): string | undefined {
  const match = SHEBANG.exec(line);
  if (match === null || basename(match[1]!) !== "env") {
    return undefined;
  }
  const program = match[2]!
    .trim()
    .split(/[ \t]+/)
    .find((word) => !word.startsWith("-") && !word.includes("="));
  return program !== undefined && isToolName(program) ? program : undefined;
}

async function shebangTool(program: string): Promise<string | undefined> {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter).filter((entry) => entry !== "")) {
    const line = await firstLine(join(dir, program));
    if (line !== undefined) {
      return interpreterOf(line);
    }
  }
  return undefined;
}

/** The tools a command reaches for beyond its own program, sorted, so a re-run finds them. */
export async function toolsetOf(words: readonly string[]): Promise<string[]> {
  const program = words[0]!;
  const tools = new Set(RUNNER_TOOLS.get(program) ?? []);
  const interpreter = await shebangTool(program);
  if (interpreter !== undefined) {
    tools.add(interpreter);
  }
  tools.delete(program);
  return [...tools].sort();
}
