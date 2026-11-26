import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The notes files this machine bound footnotes into, by the repository each was bound in: a
 * memory folder a harness keeps outside the repository is found again only through this list. */
const BOUND_NOTES_FILE = "bound-notes.jsonl";

interface BoundNote {
  readonly file: string;
  readonly repository: string;
}

async function boundNotes(localDir: string): Promise<BoundNote[]> {
  const text = await readFile(join(localDir, BOUND_NOTES_FILE), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as BoundNote);
}

/** Remembers that `file`, an absolute path, holds footnotes bound in the repository at
 * `repository`. */
export async function rememberBoundNote(localDir: string, file: string, repository: string): Promise<void> {
  if ((await boundNotes(localDir)).some((note) => note.file === file && note.repository === repository)) {
    return;
  }
  await mkdir(localDir, { recursive: true, mode: 0o700 });
  await appendFile(join(localDir, BOUND_NOTES_FILE), `${JSON.stringify({ file, repository })}\n`, { mode: 0o600 });
}

/** The absolute paths of the notes files bound in the repository at `repository`. */
export async function notesBoundIn(localDir: string, repository: string): Promise<string[]> {
  return (await boundNotes(localDir)).filter((note) => note.repository === repository).map(({ file }) => file);
}
