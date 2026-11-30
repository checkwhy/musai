import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { hexOfRecordId, rawId } from "@musai/records";

/** Past this many files a program's closure is digested as far as it was read, never refused. */
const CLOSURE_LIMIT = 10_000;

const MODULE_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const MODULE_SPECIFIER =
  /\b(?:import|export)\s*(?:[\w*{}\s,$]*?\s*from\s*)?["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
const ABSOLUTE_PATH = /(?:^|[\s"'=:])(\/[^\s"'`;|&<>()$]+)/g;

async function regularFile(path: string): Promise<string | null> {
  const found = await realpath(path).catch(() => null);
  return found !== null && (await stat(found).catch(() => null))?.isFile() ? found : null;
}

function isModule(path: string, text: string): boolean {
  return MODULE_EXTENSIONS.has(extname(path)) || /^#![^\n]*\bnode\b/.test(text);
}

function resolvedPackage(require: NodeJS.Require, specifier: string): string | null {
  try {
    return require.resolve(specifier);
  } catch {
    return null;
  }
}

/** The files a module names by a static or literal import, resolved as node resolves them. */
async function modulesNamed(path: string, text: string): Promise<string[]> {
  const require = createRequire(path);
  const named: string[] = [];
  for (const match of text.matchAll(MODULE_SPECIFIER)) {
    const specifier = match[1] ?? match[2]!;
    if (isBuiltin(specifier)) {
      continue;
    }
    const local = specifier.startsWith(".") || isAbsolute(specifier);
    const found = local ? resolve(dirname(path), specifier) : resolvedPackage(require, specifier);
    const file = found === null ? null : await regularFile(found);
    if (file !== null) {
      named.push(file);
    }
  }
  return named;
}

/** The existing files a script names by absolute path, as a launcher names what it execs. */
async function filesNamed(text: string): Promise<string[]> {
  const named: string[] = [];
  for (const match of text.matchAll(ABSOLUTE_PATH)) {
    const file = await regularFile(match[1]!);
    if (file !== null) {
      named.push(file);
    }
  }
  return named;
}

/** A program's digest: its own bytes, and for a script or a module also every file it names, so
 * a launcher or an entry module reads changed when what it runs is rebuilt. */
export async function programDigest(path: string): Promise<string> {
  const bytes = await readFile(path);
  const text = bytes.subarray(0, 2).toString("latin1") === "#!" || MODULE_EXTENSIONS.has(extname(path));
  if (!text) {
    return hexOfRecordId(rawId(bytes));
  }
  const root = (await regularFile(path)) ?? path;
  const order = [root];
  const seen = new Set(order);
  const digests: string[] = [];
  for (let index = 0; index < order.length && index < CLOSURE_LIMIT; index++) {
    const file = order[index]!;
    const content = index === 0 ? bytes : await readFile(file).catch(() => null);
    if (content === null) {
      continue;
    }
    digests.push(hexOfRecordId(rawId(content)));
    const source = content.toString("utf8");
    const named = isModule(file, source) ? await modulesNamed(file, source) : await filesNamed(source);
    for (const next of named) {
      if (!seen.has(next)) {
        seen.add(next);
        order.push(next);
      }
    }
  }
  return digests.length === 1 ? digests[0]! : hexOfRecordId(rawId(Buffer.from(digests.join("\n"))));
}
