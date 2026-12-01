# What a pull request says, against what it published

Given `claims: true`, the action reads a pull request's body and its commit messages for the
claims they make, and keeps one comment saying how each stands against what GitHub already
published on the head and against the diff:

> **Of 4 claims this pull request makes that its CI or diff can check: 3 contradicted, 1 backed, 0 unsettled; it leaves out 1 thing its diff does.**
>
> **Contradicted by what this pull request published**
>
> - ✗ CI on f12f3da9591f: test (3.12) failure, against:
>   - “the 59 affected tests pass” · body
>   - “`pytest` green” · commit 7c1e0a9b2d44
>
> **Left unsaid**
>
> - This pull request changes the CI configuration and never says so: `.github/workflows/ci.yml` (`ci-config`)

Each claim the text asserts gets one of four verdicts:

- **contradicted**: a check the claim speaks for failed on the head, or the text says it adds tests
  and the diff touches no test file;
- **backed**: every check it speaks for passed, or it says it adds tests and the diff does;
- **claimed, unbacked**: nothing published settles it, or its checks are still running; one naming
  a file the diff touches says so, as a pointer, since touching a file is not doing what it says;
- **opinion**: a judgment, or a hedge ("should pass"), that no evidence settles.

What the text plans, denies or quotes is not a claim on the head and gets no verdict. A "tests
pass" claim is judged by the checks about tests, and an Actions job by its first failing step: a
job failing at "Run pytest" refutes it, one failing at "Run ruff", a coverage gate, a secret scan
or a deploy preview does not, and one failing at a step that may or may not be tests ("Run just
check") leaves it unsettled. A claim naming a suite (`cargo test -p core`) is held to the checks
naming it, and left unsettled where CI runs nothing by that name, since a focused local run is not
refuted by another suite failing; a lint or build it names fails only where the failing step names
that tool. The jobs, check runs and commit statuses are read once, as one observation, and rerun by
nothing; the job leaves them, with each verdict, in the file its `observation` output names.

Only a contradicted claim can fail the check, and only with `fail-on: contradicted`; the default
warns. Omissions never fail it. The rules are `ci-config`, `tests-removed`, `dependencies`,
`public-api` and `migrations`; `quiet` turns any of them off.

```yaml
name: claims
on:
  pull_request:
    types: [opened, edited, synchronize]
jobs:
  claims:
    needs: [test]
    if: always()
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      checks: read
      actions: read
      statuses: read
      pull-requests: write
    steps:
      - uses: <owner>/musai/action@<commit>
        with:
          claims: true
          model-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

Run it after the jobs that test the head (`needs:` with `if: always()`), so their results are in.
With `model-key` the text is read by a model that points at each claim's words; without one, or on
a fork whose workflow gets no secrets, by the regex reader, which finds fewer. Either way an
argument is kept only where it is the text's own words, and nothing the text names is ever run.
The claims and the truth diff of `against` are two sections of one comment, each step editing its
own.
