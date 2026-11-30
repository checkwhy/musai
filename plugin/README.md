# The Musai plugin

The Claude Code plugin shell: the conversational entry point into this
repository's own kernel, holding no logic of its own. Every skill is a
caller — it invokes an MCP tool or shells to a CLI verb with the JSON
flag, and renders what comes back. It never computes a status, a
verdict, or an answer.

## Installing it

```
claude plugin marketplace add checkwhy/musai
claude plugin install musai@checkwhy
```

The plugin holds no musai of its own. `bin/musai.mjs` runs the one this machine has: the CLI
`MUSAI_CLI` names, else the clone the plugin sits in once built, else `musai` on `PATH`
(`npm install -g checkwhy`). With none, a session starts with one line saying so and the hooks
check nothing. `musai init --hooks --user` installs the same hooks without the plugin.

## What ships today

- **The manifest and the MCP registration** (`.claude-plugin/plugin.json`, `.mcp.json`).
- **`skills/musai-status`**, which reads whether a claim holds through `claim_status`.
- **The hooks**, in `hooks/hooks.json`: at `SessionStart`, `doctor --json` and which claims here
  no longer hold; after a Bash call or an edit, the claims it touches; at `Stop`, every sentence of
  the turn's report musai can back (tests pass, merged, pushed, a pull request opened, CI green)
  checked as its own claim, holding the turn back once where one does not hold.

## What does not ship yet, and why

- **`agents/`** — parties that argue and a judge who rules are a
  workflow of agents, which is a harness's work, not musai's. A
  directory with nothing behind it is a scaffold that reads as a
  capability nobody built.
- **`commands/`** — no slash command reaches anything a skill does not
  already reach; nothing here needs one yet.

Each of these is a decision, not an oversight.

## A note on hook commands

Claude Code's own hook configuration runs a `command` field as a single
shell command string — there is no argument-array form in the schema
the installed client actually validates against. Every hook here is
written as one portable command line with no shell operators (no pipe,
no `&&`, no chaining): `node`, the launcher by an absolute
path built from `$CLAUDE_PLUGIN_ROOT`, and a fixed argument list. That
is the closest a single required shell-command string can come to exec
form — never a second `.sh` file, which this project's platform
constraint rules out regardless of the field's own type.
