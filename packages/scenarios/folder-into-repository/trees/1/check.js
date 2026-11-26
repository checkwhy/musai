const { greeting } = require("./greeting.json");
process.exit(greeting === "hello" ? 0 : 1);
