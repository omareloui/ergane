// flow.js diff tests: `node --test tests/js/*.test.js`. Only the pure part (no DOM in node).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../../static/flow.js");

const kinds = (a, b) => F.plan(a, b).map((o) => o.op).join(" ");

test("same length: only changed digits roll", () => {
  assert.deepEqual(F.plan("0:00:09", "0:00:10"), [
    { op: "keep", to: "0" },
    { op: "keep", to: ":" },
    { op: "keep", to: "0" },
    { op: "keep", to: "0" },
    { op: "keep", to: ":" },
    { op: "roll", from: "0", to: "1" },
    { op: "roll", from: "9", to: "0" },
  ]);
  assert.equal(kinds("12:04:09", "12:04:09"), "keep keep keep keep keep keep keep keep");
});

test("growth aligns from the right: 9:59 → 10:00", () => {
  assert.deepEqual(F.plan("9:59", "10:00"), [
    { op: "add", to: "1" },
    { op: "roll", from: "9", to: "0" },
    { op: "keep", to: ":" },
    { op: "roll", from: "5", to: "0" },
    { op: "roll", from: "9", to: "0" },
  ]);
  assert.equal(kinds("9:59:59", "10:00:00"), "add roll keep roll roll keep roll roll");
});

test("shrink drops chars on the left", () => {
  assert.deepEqual(F.plan("10:00", "9:59"), [
    { op: "del", from: "1" },
    { op: "roll", from: "0", to: "9" },
    { op: "keep", to: ":" },
    { op: "roll", from: "0", to: "5" },
    { op: "roll", from: "0", to: "9" },
  ]);
  assert.equal(kinds("1:00:00", "59:59"), "del del roll roll keep roll roll");
});

test("non-digit changes swap", () => {
  assert.equal(kinds("1.5h", "1.5m"), "keep keep keep swap");
  assert.deepEqual(F.plan("9%", "9h"), [{ op: "keep", to: "9" }, { op: "swap", from: "%", to: "h" }]);
  assert.deepEqual(F.plan("1:0", "1.0"), [{ op: "keep", to: "1" }, { op: "swap", from: ":", to: "." }, { op: "keep", to: "0" }]);
});

test("empty strings", () => {
  assert.deepEqual(F.plan("", ""), []);
  assert.equal(kinds("", "12"), "add add");
  assert.equal(kinds("12", ""), "del del");
  assert.deepEqual(F.plan(null, undefined), []);
});

test("direction compares the numbers, up by default", () => {
  assert.equal(F.direction("9:59", "10:00"), 1);
  assert.equal(F.direction("25:00", "24:59"), -1);
  assert.equal(F.direction("1:00:00", "59:59"), -1);
  assert.equal(F.direction("1,234.50", "1,234.50"), 0);
  assert.equal(F.direction("", "5"), 1);
  assert.equal(F.direction("Focus", "Short break"), 1);
});

test("words crossfade instead of rolling", () => {
  assert.equal(F.textLike("0:59:59", "Running 3h — forgot to stop?"), true);
  assert.equal(F.textLike("Focus", "Short break"), true);
  assert.equal(F.textLike("9:59", "10:00"), false);
  assert.equal(F.textLike("6.25 USD", "6.26 USD"), false);
  assert.equal(F.textLike("1h 5m", "1h 6m"), false);
  assert.equal(F.textLike("59:59", "1:00:00"), false);
});

test("arrival: an id already on the page is an upsert (no animation) unless it is leaving", () => {
  assert.equal(F.arrival(true, false, true), "replace");
  assert.equal(F.arrival(true, false, false), "replace");
  assert.equal(F.arrival(false, false, true), "enter");
  assert.equal(F.arrival(true, true, true), "enter"); // undo while the row still collapses
  assert.equal(F.arrival(false, false, false), "plain");
  assert.equal(F.arrival(true, true, false), "plain");
});

test("sizeFrames: grow goes from nothing to the measured box, collapse the reverse", () => {
  const b = { h: 48.5, pt: 8, pb: 8, bt: 1, bb: 0, gap: 0, side: "", m: 0 };
  const [from, to] = F.sizeFrames(b, true);
  assert.deepEqual(from, {
    height: "0px", minHeight: "0px", paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px",
    opacity: 0, transform: "translateY(8px)", overflow: "clip",
  });
  assert.deepEqual(to, {
    height: "48.5px", minHeight: "0px", paddingTop: "8px", paddingBottom: "8px", borderTopWidth: "1px", borderBottomWidth: "0px",
    opacity: 1, transform: "none", overflow: "clip",
  });
  const [a, z] = F.sizeFrames(b, false);
  assert.deepEqual(a, to);
  assert.equal(z.height, "0px");
  assert.equal(z.opacity, 0);
  assert.equal(z.transform, "none"); // collapses in place, no rise
  assert.ok(!("marginBottom" in a) && !("marginTop" in a));
});

test("sizeFrames: in a gapped list the margin eats the gap, so neighbours glide", () => {
  const next = F.sizeFrames({ h: 100, pt: 4, pb: 4, bt: 1, bb: 1, gap: 12, side: "Bottom", m: 0 }, true);
  assert.equal(next[0].marginBottom, "-12px");
  assert.equal(next[1].marginBottom, "0px");
  const last = F.sizeFrames({ h: 100, pt: 4, pb: 4, bt: 1, bb: 1, gap: 12, side: "Top", m: 2 }, false);
  assert.equal(last[0].marginTop, "2px");
  assert.equal(last[1].marginTop, "-10px");
  const alone = F.sizeFrames({ h: 100, pt: 0, pb: 0, bt: 0, bb: 0, gap: 12, side: "", m: 0 }, true);
  assert.ok(!("marginTop" in alone[0]) && !("marginBottom" in alone[0]));
});
