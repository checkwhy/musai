# The Musai plugin

The Claude Code plugin shell: the conversational entry point into this
repository's own kernel, holding no logic of its own. Every skill is a
caller — it invokes an MCP tool or shells to a CLI verb with the JSON
flag, and renders what comes back. It never computes a status, a
verdict, or an answer.

## Installing it

From a checkout of this repository, add the plugin from its own path:

```
claude plugin marketplace add <this repository's path>
claude plugin install musai@<marketplace name>
```

Installing it starts the MCP server (`packages/distribution/dist/bin/cli.js mcp`) this
repository's own build already produces — build the workspace first
(`pnpm -r build`) so that entry point exists before a session starts.

## What ships today

- **The manifest and the MCP registration** (`.claude-plugin/plugin.json`, `.mcp.json`):
  installing the plugin is what starts the server the previous phases
  built.
- **`skills/musai-status`** — reads whether a claim holds, through the
  `claim_status` tool or the equivalent CLI verb.
- **Two hooks**, in `hooks/hooks.json`: a `SessionStart` hook reporting
  what this machine has and needs (`doctor --json`), and a `Stop` hook
  for a turn ending on "the tests pass" with no receipt minted since the
  person's last message (`lab hook stop`): where the turn ran a test,
  lint or build command at the repository's root and it succeeded, it
  checks the claim by that command; otherwise it blocks once with the
  `musai check` that would.

## What does not ship yet, and why

- **`agents/`** — parties that argue and a judge who rules are a
  workflow of agents, which is a harness's work, not musai's. A
  directory with nothing behind it is a scaffold that reads as a
  capability nobody built.
- **`commands/`** — no slash command reaches anything a skill does not
  already reach; nothing here needs one yet.
- **A marketplace file** — distribution is a later concern; this phase
  installs the plugin from the repository's own path.

Each of these is a decision, not an oversight.

## A note on hook commands

Claude Code's own hook configuration runs a `command` field as a single
shell command string — there is no argument-array form in the schema
the installed client actually validates against. Both hooks here are
written as one portable command line with no shell operators (no pipe,
no `&&`, no chaining, no interposed script file): `node`, an absolute
path built from `$CLAUDE_PLUGIN_ROOT`, and a fixed argument list. That
is the closest a single required shell-command string can come to exec
form — never a second `.sh` file, which this project's platform
constraint rules out regardless of the field's own type.
