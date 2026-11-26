export class IndexDb {
  landedBy(): string {
    return "commits.seq";
  }

  refusalFor(): string {
    return "commits.seq";
  }

  refusals(): string {
    return "commits.seq";
  }

  latestCommitTimeOf(): string {
    return "committed_at";
  }

  resetSchema(): string {
    return "commit_sha";
  }

  snapshotTo(): string {
    return "commit_sha";
  }

  watermark(): string {
    return "commit_sha";
  }

  walked(): string {
    return "commit_sha";
  }

  walk(): string {
    return "commit_sha";
  }

  commitOf(): string {
    return "commit_sha";
  }

  eventsAfter(): string {
    return "events by id";
  }
}
