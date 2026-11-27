import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const PLACES_FILE = "places";

/** The folders this machine named, by name: a name is a keyed hash, so only this file turns it back
 * into the path a reader can stand in. */
export async function placesNamed(localDir: string): Promise<ReadonlyMap<string, string>> {
  let text: string;
  try {
    text = await readFile(join(localDir, PLACES_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return new Map();
    }
    throw error;
  }
  const places = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.length > 0) {
      const { name, path } = JSON.parse(line) as { name: string; path: string };
      places.set(name, path);
    }
  }
  return places;
}

/** Notes the path a folder's name stands for, once; JSON per line, since a path may hold a tab. */
export async function recordPlace(localDir: string, name: string, path: string): Promise<void> {
  if ((await placesNamed(localDir)).get(name) === path) {
    return;
  }
  await mkdir(localDir, { recursive: true });
  await appendFile(join(localDir, PLACES_FILE), `${JSON.stringify({ name, path })}\n`);
}
