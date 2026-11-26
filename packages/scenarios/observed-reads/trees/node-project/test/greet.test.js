const assert = require("node:assert");
const test = require("node:test");
const greet = require("greet");

test("greets by name", () => assert.equal(greet("ana"), "hello, ana"));
