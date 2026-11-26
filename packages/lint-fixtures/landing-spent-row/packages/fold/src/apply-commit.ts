interface Commit {
  committedAt: string;
}

export function applyCommit(commit: Commit): string {
  return `INSERT INTO commits (sha, seq, committed_at) VALUES (?, ?, ${commit.committedAt})`;
}
