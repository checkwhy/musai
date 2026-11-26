const { execFile } = require("node:child_process");
const { join } = require("node:path");
const vscode = require("vscode");
const { findingsOf, worldOf } = require("./findings.cjs");

const SEVERITY = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
};

function settings() {
  const read = vscode.workspace.getConfiguration("musai.canon");
  return { command: read.get("command"), sources: read.get("sources"), world: read.get("world") };
}

async function worldIn(folder, sources) {
  for (const source of sources) {
    const pattern = new vscode.RelativePattern(folder, source.endsWith(".canon") ? source : source + "/**/*.canon");
    for (const uri of await vscode.workspace.findFiles(pattern, null, 20)) {
      const named = worldOf(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
      if (named !== null) {
        return named;
      }
    }
  }
  return null;
}

async function build(folder, diagnostics, output) {
  const { command, sources, world } = settings();
  const named = world || (await worldIn(folder, sources));
  if (named === null) {
    output.appendLine("no world line found in the canon under " + sources.join(", "));
    return;
  }
  const args = ["musai.world", "build", "--world", named, "--sources", ...sources];
  execFile(command, args, { cwd: folder.uri.fsPath, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    const found = findingsOf(stdout);
    if (error !== null && found.length === 0) {
      output.appendLine([command, ...args].join(" ") + " failed:\n" + (stderr || error.message));
      output.show(true);
      return;
    }
    const byFile = new Map();
    for (const finding of found) {
      const uri = vscode.Uri.file(join(folder.uri.fsPath, finding.path));
      const range = new vscode.Range(finding.line - 1, 0, finding.line - 1, Number.MAX_SAFE_INTEGER);
      const message = [finding.message, ...finding.detail].join("\n");
      const diagnostic = new vscode.Diagnostic(range, message, SEVERITY[finding.severity]);
      diagnostic.source = "musai";
      byFile.set(uri.toString(), [...(byFile.get(uri.toString()) ?? []), diagnostic]);
    }
    diagnostics.clear();
    for (const [uri, list] of byFile) {
      diagnostics.set(vscode.Uri.parse(uri), list);
    }
  });
}

function activate(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection("musai canon");
  const output = vscode.window.createOutputChannel("musai canon");
  const run = (document) => {
    const folder =
      document === undefined
        ? vscode.workspace.workspaceFolders?.[0]
        : vscode.workspace.getWorkspaceFolder(document.uri);
    if (folder !== undefined && (document === undefined || /\.(canon|md)$/.test(document.fileName))) {
      build(folder, diagnostics, output);
    }
  };
  context.subscriptions.push(
    diagnostics,
    output,
    vscode.workspace.onDidSaveTextDocument(run),
    vscode.commands.registerCommand("musai.canon.build", () => run(undefined)),
  );
  run(undefined);
}

module.exports = { activate };
