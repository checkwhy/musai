# musai canon for VS Code

Underlines what `musai.world build` finds in a declared world, at its line, each time a `.canon`
file or a Markdown note is saved: unread lines and law breaks and contradictions as errors, holes
and plot as warnings, a character's dispute as information. The lines `build` prints under a
finding (the steps of a law's proof, each statement of a dispute) are the diagnostic's message.

It runs `musai` and reads its text, so it needs a workspace where `musai.world` is built:

```
musai init .
musai lab module build <musai-dev>/packages/world-module --source-git-dir <musai-dev>/.git
```

## Install, without a marketplace

```
cp -R editors/vscode ~/.vscode/extensions/musai-canon-0.0.1
```

Then run **Developer: Reload Window**. Open the folder that holds `canon/`; the squiggles appear on
the first save, or at once with the command **musai: build canon**.

## Settings

- `musai.canon.command`: the `musai` command. VS Code started from the Dock does not read the
  shell's PATH, so give the full path there (`which musai` prints it).
- `musai.canon.sources`: the files or folders `build` reads, `["canon"]` by default.
- `musai.canon.world`: the world; empty reads the first canon file's `world` line.

Failures to run go to the **musai canon** output channel.
