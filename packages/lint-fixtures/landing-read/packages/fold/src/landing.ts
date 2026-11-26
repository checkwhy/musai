// Bait for the landing check: two reads of landing order in a file no allowlist row names, one in a
// function an allowlist row names in another file; this comment names commits.seq and reads nothing.
interface Db {
  prepare(sql: string): { get(...values: unknown[]): unknown };
}

export function latestReceipt(db: Db, recipe: string): unknown {
  return db.prepare("SELECT id FROM receipts JOIN commits ON commits.sha = receipts.sha ORDER BY commits.seq DESC").get(recipe);
}

export function refusalFor(db: Db, id: string): unknown {
  return db.prepare("SELECT reason FROM refusals ORDER BY records.position ASC").get(id);
}

export function aliased(db: Db): unknown {
  return db.prepare("SELECT r.id FROM records r JOIN commits c ON c.sha = r.commit_sha ORDER BY c.seq").get();
}

export function bareColumns(db: Db): unknown {
  return db.prepare("SELECT id FROM records ORDER BY rowid DESC").get();
}

export function landedAt(commit: { committedAt: string }): string {
  return commit.committedAt;
}

export const described = "an id order";
