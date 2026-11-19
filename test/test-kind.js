const assert = require("assert");
const { classifyQuestionKind, isExperienceMultiSelect } = require("../server/human-questions.js");

console.log("▶ kind classification");
assert.strictEqual(classifyQuestionKind("Скільки років досвіду з PHP?"), "factual");
assert.strictEqual(classifyQuestionKind("Розкажіть про випадок, коли ви помилились"), "behavioral");
assert.strictEqual(classifyQuestionKind("Why us?"), "motivational");
assert.strictEqual(classifyQuestionKind("Are you authorized to work in the EU?"), "authorization");
assert.strictEqual(classifyQuestionKind("Gender"), "eeo");
assert.strictEqual(isExperienceMultiSelect({ type: "checkbox-group", options: ["I have used AI tools daily", "I am familiar with prompt engineering", "No experience"] }), true);
assert.strictEqual(isExperienceMultiSelect({ type: "checkbox-group", options: ["Email me updates", "SMS me updates"] }), false);
assert.strictEqual(isExperienceMultiSelect({ type: "select", options: ["I have experience", "None"] }), false);
console.log("✔ kind tests passed");