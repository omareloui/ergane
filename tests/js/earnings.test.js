// Dock earnings ticker: the same vectors as src/domain/earnings_vectors_tests.blood.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const C = require("../../static/offline-core.js");

const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/earnings_vectors.json"), "utf8"));

test("earnings vectors shared with Blood", () => {
  assert.ok(vectors.earnings.length >= 15);
  for (const c of vectors.earnings) {
    const b = C.billableMs(c.raw_ms, c.rounding_min);
    assert.equal(b, c.billable_ms, c.name);
    assert.equal(C.earnings(c.rate, b), c.minor, c.name);
  }
});

test("money text matches the server's format_money", () => {
  for (const f of vectors.formats) {
    assert.equal(C.formatMoney(f.minor, f.exponent, f.currency), f.text, f.text);
  }
});

test("earnings refuses negative input", () => {
  assert.equal(C.earnings(-1, 10), null);
  assert.equal(C.earnings(10, -1), null);
});
