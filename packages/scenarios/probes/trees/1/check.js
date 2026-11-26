const { readFileSync } = require("node:fs");
process.exit(readFileSync("src/app.py", "utf8").includes("hello") ? 0 : 1);
