# The truth diff on a pull request

Given `against`, the action checks a pull request twice, on its base's tip and on its merge
commit, and keeps one comment on the pull request saying what the change did to the truth:

> **This change makes 1 sentence false and leaves 1 claim open.**
>
> - ✗ **fails** · fare doubles — holds on the base
> - ◌ **open (stale)** · a crossing costs 20 marks — holds on the base

Each claim it moved is named with the command that explains it, or, for a docs example, what the
example printed and the command that runs it again. A claim that already failed on the base is
listed apart and never counted against the change; one the change adds unheld, or drops, is named
too. The job exits 7 where the change made a claim worse or added one that does not hold, and each
push edits the one comment instead of posting another.

The claims are the committed workspace's, as `musai status` answers them, or, given `docs`, every
example of a docs tree, as the docs mode checks them. Both sides are checked out in turn in the one
folder, so the merge reruns only the checks whose files the change moved, and the runs are cached
between pull requests, so a base nothing moved since the last diff runs nothing. A program a check
runs is digested with every file it imports or names, so a rebuilt tool, a launcher script's
target included, reruns what it checked.

```yaml
name: truth
on: pull_request
jobs:
  diff:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: <owner>/musai/action@<commit>
        with:
          against: ${{ github.event.pull_request.base.sha }}
          setup: npm ci
```

`setup` runs in the tree after each side is checked out, so each is checked as built.
`musai-cli` names a path to the CLI inside the tree, for a repository that builds musai itself:
each side is then checked by its own build. A pull request from a fork gets a token that cannot
comment; the diff then goes to the job summary alone, with a warning saying so.
