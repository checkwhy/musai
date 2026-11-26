import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RecordId } from "@musai/records";

const MINTED_RUNS_FILE = "minted-runs";

/** The run records this machine minted: nothing signs a run, so only one made here is reused. */
export async function mintedRuns(localDir: string): Promise<ReadonlySet<RecordId>> {
  try {
    const lines = (await readFile(join(localDir, MINTED_RUNS_FILE), "utf8")).split("\n");
    return new Set(lines.filter((line) => line.length > 0) as RecordId[]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return new Set();
    }
    throw error;
  }
}

/** Appended once the runs land, so a crash between the two costs a re-run, never a forged reuse. */
export async function recordMintedRuns(localDir: string, ids: readonly RecordId[]): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await mkdir(localDir, { recursive: true });
  await appendFile(join(localDir, MINTED_RUNS_FILE), ids.map((id) => `${id}\n`).join(""));
}
