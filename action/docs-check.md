# Docs checks on every commit

The action, given `docs`, runs `musai docs` over a docs tree: every code example is run as its page
shows by a runner you write for your product, on each version you name. A break is an error annotation on the example's line and fails the job; an example the
runner cannot decide (it needs a dataset, a cluster, a placeholder filled in) reads open and stays
quiet; an example you know fails on purpose goes in a known file, one sentence a line, and stays
quiet too. Each run is a step kept in the workspace under the digest of the runner, the example and
the image, and the workspace is cached, so a commit runs only the examples whose page, runner or
version moved.

## The runner

One program, handed one example as a JSON argument after its own words:
`{"lang", "code", "shows", "before": [{"lang", "code", "shows"}]}`, where `shows` is the output block the
page prints right after the example and `before` the page's earlier examples, which a reader would
have run first. It exits 0 where the example runs as shown, 1 where it does not, and any other code
where it cannot tell; what it prints is the annotation's message.
`docs-sample/run-js.mjs` is a whole one for JavaScript, and `docs-sample/run-console.mjs` one for
shell transcripts: it replays a page's `console` blocks in a fresh home and holds each command's
output to the lines printed under it, a line of `...` standing for any run of lines.

## The workflow

```yaml
name: docs
on: [push, pull_request]
jobs:
  examples:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          repository: florinutz/musai-dev
          ref: dev
          path: .musai-src
          token: ${{ secrets.MUSAI_SOURCE_TOKEN }}
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: corepack enable && pnpm install --frozen-lockfile && pnpm build
        working-directory: .musai-src
      - uses: ./.musai-src/action
        with:
          package: ./.musai-src/packages/musai
          docs: '["docs"]'
          langs: '["sql", "psql"]'
          targets: '["5.10.16", "6.5.1"]'
          inputs: '["image:postgres:{target}"]'
          runner: '["python3", "ci/run_sql.py", "{target}"]'
          tools: '["docker", "python3"]'
          reads: '["ci/run_sql.py"]'
          known: ci/known-failures.txt
```

Pull each image the targets name before the action step (`docker pull postgres:17.2`), so the
version a step names is the one that ran. `.musai-src` and `.musai` belong in the repository's
`.gitignore`. While musai is unpublished, its source checkout needs a token that can read
`musai-dev`; once it is published, the second checkout and the build go and `package` takes its
default.
