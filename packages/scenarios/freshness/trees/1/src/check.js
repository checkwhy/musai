const { readFileSync } = require("node:fs");
process.exit(readFileSync("src/answer.txt", "utf8").trim() === "42" ? 0 : 1);
