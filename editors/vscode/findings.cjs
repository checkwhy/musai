const LOCATED = /^(\S+\.(?:canon|md)):(\d+): (.*)$/;

const SEVERITY = {
  "unread lines": "error",
  laws: "error",
  contradictions: "error",
  holes: "warning",
  plot: "warning",
  lint: "warning",
  "kept although gone": "warning",
  "disputes, where a character says otherwise": "information",
};

/** Each located finding `build` prints, with the lines indented under it as its detail. */
function findingsOf(text) {
  const found = [];
  let section = null;
  let last = null;
  for (const line of text.split("\n")) {
    const located = LOCATED.exec(line);
    if (located !== null) {
      const severity = SEVERITY[section ?? ""];
      last =
        severity === undefined
          ? null
          : { path: located[1], line: Number(located[2]), message: located[3], severity, detail: [] };
      if (last !== null) {
        found.push(last);
      }
    } else if (/^\s/.test(line)) {
      last?.detail.push(line.trim());
    } else if (line.endsWith(":")) {
      section = line.slice(0, -1);
      last = null;
    } else {
      last = null;
    }
  }
  return found;
}

/** The world a canon file names on its `world` line, if it has one. */
function worldOf(text) {
  for (const line of text.split("\n")) {
    const named = /^\s*world\s+(\S+)\s*(?:#.*)?$/.exec(line);
    if (named !== null) {
      return named[1];
    }
  }
  return null;
}

module.exports = { findingsOf, worldOf };
