---
name: musai-status
description: This skill should be used when the user asks "is this still true", "check a claim's status", "does this claim hold", or names a Musai claim or the sentence it checks and asks whether it currently holds, fails, or is still open.
---

Read where a claim stands by calling the tool that already computes the
answer, never by working it out from the records directly.

## Reading one claim's own status

Call the `claim_status` tool with the claim's sentence, its slot or its
record id. Its answer is the claim's computed status — holds, fails, or
open with a reason from the closed reason vocabulary — exactly as the
kernel's own evaluator derived it. Present that status and its reason;
never infer a different one from the claim's rendering or its evidence.

Where no MCP tool is reachable: `musai status <claim> --json`.

## What this skill never does

It never computes a status or a verdict itself — every word in its
answer comes from the tool call's own output. A claim this skill cannot
resolve is reported as the tool reported it, including a refusal's own
reason, not guessed at or smoothed over.
