const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sandbox = { window: {} };
const sourcePath = path.join(__dirname, "..", "trivia.js");
vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), sandbox);
const questions = sandbox.window.BUILTIN_TRIVIA;
const dockerfile = fs.readFileSync(path.join(__dirname, "..", "Dockerfile"), "utf8");

test("curated trivia has unique ids and sourced, unambiguous answers", () => {
  assert.match(dockerfile, /COPY .*trivia\.js/);
  assert.equal(questions.length, 34);
  assert.equal(new Set(questions.map((question) => question.id)).size, questions.length);
  assert.equal(new Set(questions.map((question) => question.question)).size, questions.length);

  for (const question of questions) {
    assert.ok(question.id);
    assert.ok(question.question);
    assert.equal(question.categoryId, 9);
    assert.equal(question.options.length, 4, question.id);
    assert.equal(new Set(question.options).size, 4, question.id);
    assert.equal(question.options.filter((option) => option === question.correctAnswer).length, 1, question.id);

    const source = new URL(question.sourceUrl);
    assert.equal(source.protocol, "https:");
    assert.ok(
      ["science.nasa.gov", "oceanservice.noaa.gov"].includes(source.hostname),
      `${question.id} has an unexpected source: ${question.sourceUrl}`
    );
  }
});
