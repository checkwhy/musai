const { readFileSync } = require("node:fs");
process.exit(readFileSync("docs/README.md", "utf8").includes("answer") ? 0 : 1);
