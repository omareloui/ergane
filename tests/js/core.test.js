// Offline core tests: `node --test tests/js/*.test.js`. The pomodoro vectors are the same file
// the Blood tests run (src/domain/pomodoro_vectors_tests.blood).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const C = require("../../static/offline-core.js");

const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/pomodoro_vectors.json"), "utf8"));
const M = 60000;
const T0 = 1774828800000; // 2026-03-30T00:00:00Z

test("pomodoro vectors shared with Blood", () => {
  for (const c of vectors.advance) {
    const got = c.kind === "pomodoro"
      ? C.advancePomodoro(c.config, c.state, c.now, c.end_by)
      : C.advanceCountdown(c.state, c.now);
    assert.deepEqual(got, c.expect, c.name);
  }
  for (const s of vectors.starts) {
    const got = s.kind === "pomodoro" ? C.pomodoroStart(s.config, s.now) : C.countdownStart(s.minutes, s.now);
    assert.deepEqual(got, s.expect, s.name);
  }
  for (const m of vectors.messages) {
    assert.equal(C.phaseMessage(m.kind, m.config, m.state, m.task)[0], m.title);
    assert.equal(C.phaseLabel(m.kind, m.state.phase), m.label);
  }
});

let n = 0;
const ids = () => `id${String(++n).padStart(30, "0")}`;
const op = (fields, ts) => C.makeOp(fields, ts, ids());

test("ids have the server's shape", () => {
  const id = C.newId((k) => new Uint8Array(k).fill(171));
  assert.equal(id, "ab".repeat(16));
});

test("start stops what runs; a later-started timer keeps running", () => {
  let e = [];
  e = C.applyOp(e, op({ kind: "start", entry_id: "a", task_id: "t1", started_at: T0 }, T0));
  e = C.applyOp(e, op({ kind: "start", entry_id: "b", task_id: "t2", started_at: T0 + 10 * M }, T0 + 10 * M));
  assert.equal(e.find((x) => x.id === "a").ended_at, T0 + 10 * M);
  assert.equal(e.find((x) => x.id === "b").ended_at, null);
  // An offline start older than the running one ends where that one began.
  e = C.applyOp(e, op({ kind: "start", entry_id: "c", task_id: "t1", started_at: T0 + 5 * M }, T0 + 20 * M));
  assert.equal(e.find((x) => x.id === "c").ended_at, T0 + 10 * M);
  assert.equal(e.filter((x) => x.ended_at == null).length, 1);
  // Replaying a start changes nothing.
  assert.deepEqual(C.applyOp(e, op({ kind: "start", entry_id: "b", task_id: "t9", started_at: T0 }, T0)), e);
});

test("the earliest stop wins; edits and deletes are last-write-wins", () => {
  let e = C.applyOp([], op({ kind: "start", entry_id: "a", task_id: "t1", started_at: T0 }, T0));
  e = C.applyOp(e, op({ kind: "stop", entry_id: "a", ended_at: T0 + 30 * M }, T0 + 30 * M));
  e = C.applyOp(e, op({ kind: "stop", entry_id: "a", ended_at: T0 + 40 * M }, T0 + 40 * M));
  assert.equal(e[0].ended_at, T0 + 30 * M);
  e = C.applyOp(e, op({ kind: "stop", entry_id: "a", ended_at: T0 + 20 * M }, T0 + 41 * M));
  assert.equal(e[0].ended_at, T0 + 20 * M);
  // An older edit loses.
  e = C.applyOp(e, op({ kind: "update_entry", entry_id: "a", task_id: "t2", started_at: T0, ended_at: T0 + M, note: "old" }, T0 + M));
  assert.equal(e[0].task_id, "t1");
  e = C.applyOp(e, op({ kind: "update_entry", entry_id: "a", task_id: "t2", started_at: T0, ended_at: T0 + 15 * M, note: "new" }, T0 + 50 * M));
  assert.equal(e[0].task_id, "t2");
  assert.equal(e[0].note, "new");
  // An edit can't reopen a finished entry.
  e = C.applyOp(e, op({ kind: "update_entry", entry_id: "a", task_id: "t2", started_at: T0, ended_at: null }, T0 + 60 * M));
  assert.equal(e[0].ended_at, T0 + 15 * M);
  assert.equal(C.applyOp(e, op({ kind: "delete_entry", entry_id: "a" }, T0)).length, 1);
  assert.equal(C.applyOp(e, op({ kind: "delete_entry", entry_id: "a" }, T0 + 70 * M)).length, 0);
});

test("pause freezes the entry, resume continues the same entry without the pause", () => {
  let e = C.applyOp([], op({ kind: "start", entry_id: "a", task_id: "t1", started_at: T0 }, T0));
  e = C.applyOp(e, op({ kind: "pause", entry_id: "a", at: T0 + 10 * M }, T0 + 10 * M));
  assert.equal(e.length, 1);
  assert.equal(e[0].ended_at, null);
  assert.equal(e[0].paused_at, T0 + 10 * M);
  assert.equal(C.entryMs(e[0], T0 + 50 * M), 10 * M);
  // A second pause is a no-op.
  assert.deepEqual(C.applyOp(e, op({ kind: "pause", entry_id: "a", at: T0 + 20 * M }, T0 + 20 * M)), e);
  e = C.applyOp(e, op({ kind: "resume", entry_id: "a", at: T0 + 30 * M }, T0 + 30 * M));
  assert.equal(e.length, 1);
  assert.equal(e[0].paused_at, null);
  assert.equal(e[0].paused_ms, 20 * M);
  assert.equal(C.entryMs(e[0], T0 + 40 * M), 20 * M);
  // Resuming again (nothing paused) is a no-op; so is a resume before the pause.
  assert.deepEqual(C.applyOp(e, op({ kind: "resume", entry_id: "a", at: T0 + 35 * M }, T0 + 35 * M)), e);
  let p = C.applyOp(e, op({ kind: "pause", entry_id: "a", at: T0 + 40 * M }, T0 + 40 * M));
  assert.deepEqual(C.applyOp(p, op({ kind: "resume", entry_id: "a", at: T0 + 39 * M }, T0 + 41 * M)), p);
  // A pause before the start is ignored.
  assert.deepEqual(C.applyOp(e, op({ kind: "pause", entry_id: "a", at: T0 - M }, T0 + 45 * M)), e);
});

test("stopping a paused entry ends it at the pause; so does starting another", () => {
  let e = C.applyOp([], op({ kind: "start", entry_id: "a", task_id: "t1", started_at: T0 }, T0));
  e = C.applyOp(e, op({ kind: "pause", entry_id: "a", at: T0 + 10 * M }, T0 + 10 * M));
  const stopped = C.applyOp(e, op({ kind: "stop", entry_id: "a", ended_at: T0 + 30 * M }, T0 + 30 * M));
  assert.equal(stopped[0].ended_at, T0 + 10 * M);
  assert.equal(stopped[0].paused_at, null);
  assert.equal(C.entryMs(stopped[0], T0 + 60 * M), 10 * M);
  const started = C.applyOp(e, op({ kind: "start", entry_id: "b", task_id: "t2", started_at: T0 + 30 * M }, T0 + 30 * M));
  const a = started.find((x) => x.id === "a");
  assert.equal(a.ended_at, T0 + 10 * M);
  assert.equal(a.paused_at, null);
  assert.equal(started.find((x) => x.id === "b").ended_at, null);
  // A stop earlier than the pause ends at the stop.
  const early = C.applyOp(e, op({ kind: "stop", entry_id: "a", ended_at: T0 + 5 * M }, T0 + 30 * M));
  assert.equal(early[0].ended_at, T0 + 5 * M);
  // Pausing a stopped entry does nothing.
  assert.deepEqual(C.applyOp(stopped, op({ kind: "pause", entry_id: "a", at: T0 + 40 * M }, T0 + 40 * M)), stopped);
});

test("ops carry every field the server decodes", () => {
  const o = C.makeOp({ kind: "stop", ended_at: T0 }, T0, "x");
  assert.deepEqual(Object.keys(o).sort(), [
    "after_id", "at", "client_ts", "day", "done", "ended_at", "entry_id", "estimate_min", "item_id", "item_ids", "kind",
    "note", "op_id", "position", "source", "started_at", "task_id", "task_ids",
  ]);
  assert.equal(o.entry_id, null);
  assert.equal(o.note, null);
});

test("an hour of offline pomodoros becomes start/stop/create ops", () => {
  const cfg = { work_min: 25, short_break_min: 5, long_break_min: 15, cycles_before_long: 4 };
  let s = C.startSession("pomodoro", "t1", cfg, 0, T0, ids);
  s.task_title = "Stitch";
  const firstEntry = s.entry_id;
  // Nothing due.
  assert.equal(C.stepSession(s, T0 + 10 * M, 600 * M, ids).ops.length, 0);
  // 60.5 minutes later: work 0–25 (running entry stopped), work 30–55 (created), work from 60.
  const r = C.stepSession(s, T0 + 60.5 * M, 600 * M, ids);
  assert.deepEqual(r.ops.map((o) => o.kind), ["stop", "create_entry", "start"]);
  assert.equal(r.ops[0].entry_id, firstEntry);
  assert.equal(r.ops[0].ended_at, T0 + 25 * M);
  assert.equal(r.ops[1].started_at, T0 + 30 * M);
  assert.equal(r.ops[1].source, "pomodoro");
  assert.equal(r.ops[2].started_at, T0 + 60 * M);
  assert.equal(r.session.state.cycle, 3);
  assert.deepEqual(r.alert, ["Break over — back to work (cycle 3)", "Stitch"]);
  // Replaying them on the entries gives two finished entries and one running.
  let e = C.applyOp([], C.makeOp({ kind: "start", entry_id: firstEntry, task_id: "t1", started_at: T0, source: "pomodoro" }, T0, "o1"));
  e = C.applyOps(e, r.ops.map((o, i) => C.makeOp(o, T0 + 61 * M, `o${i + 2}`)));
  assert.equal(e.length, 3);
  assert.equal(e.filter((x) => x.ended_at == null).length, 1);
});

test("a countdown ends once; the cap ends a pomodoro", () => {
  const s = C.startSession("countdown", "t1", {}, 30, T0, ids);
  const r = C.stepSession(s, T0 + 31 * M, 600 * M, ids);
  assert.equal(r.session, null);
  assert.deepEqual(r.ops.map((o) => o.kind), ["stop"]);
  const p = C.startSession("pomodoro", "t1", {}, 0, T0, ids);
  const capped = C.stepSession(p, T0 + 600 * M, 60 * M, ids);
  assert.equal(capped.session, null);
  assert.equal(capped.alert, null);
});

test("skip break starts the next work phase now", () => {
  const cfg = { work_min: 25, short_break_min: 5, long_break_min: 15, cycles_before_long: 4 };
  const s = C.stepSession(C.startSession("pomodoro", "t1", cfg, 0, T0, ids), T0 + 26 * M, 600 * M, ids).session;
  assert.equal(s.state.phase, "short_break");
  const r = C.skipBreak(s, T0 + 27 * M, ids);
  assert.equal(r.session.state.phase, "work");
  assert.equal(r.session.state.cycle, 2);
  assert.deepEqual(r.ops.map((o) => o.kind), ["start"]);
});

test("wall times in a zone, across DST and midnight", () => {
  assert.equal(C.wallToUtc("UTC", "2026-03-30", "09:15"), T0 + 9 * 60 * M + 15 * M);
  // Berlin: CEST (UTC+2) from 2026-03-29, CET (UTC+1) before.
  assert.equal(C.wallToUtc("Europe/Berlin", "2026-03-30", "09:00"), T0 + 7 * 60 * M);
  assert.equal(C.wallToUtc("Europe/Berlin", "2026-03-28", "09:00"), T0 - 2 * 24 * 60 * M + 8 * 60 * M);
  assert.equal(C.localDate("America/New_York", T0 + 2 * 60 * M), "2026-03-29");
  assert.equal(C.localClock("Europe/Berlin", T0), "02:00");
  const t = C.formTimes("UTC", "2026-03-30", "23:00", "01:00", false, T0 + 3 * 24 * 60 * M);
  assert.equal(t.ended_at - t.started_at, 2 * 60 * M);
  assert.ok(C.formTimes("UTC", "2026-03-30", "", "01:00", false, T0).error);
  assert.ok(C.formTimes("UTC", "2026-03-30", "09:00", "", false, T0).error);
  assert.equal(C.formTimes("UTC", "2026-03-30", "09:00", "", true, T0 + 10 * 60 * M).ended_at, null);
  assert.ok(C.formTimes("UTC", "2099-03-30", "09:00", "10:00", false, T0).error);
  assert.equal(C.wallToUtc("UTC", "not a date", "09:00"), null);
});

test("formats", () => {
  assert.equal(C.formatElapsed(3723000), "1:02:03");
  assert.equal(C.formatLeft(25 * M), "25:00");
  assert.equal(C.formatLeft(65 * M), "1:05:00");
  assert.equal(C.formatDuration(125 * M), "2h 05m");
  assert.equal(C.formatDuration(45 * M), "45m");
});

test("the offline page applies the saved theme; anything unknown follows the device", () => {
  const doc = { documentElement: { dataset: { theme: "system" } } };
  assert.equal(C.applyTheme(doc, { tz: "UTC", theme: "light" }), "light");
  assert.equal(doc.documentElement.dataset.theme, "light");
  C.applyTheme(doc, { theme: "dark" });
  assert.equal(doc.documentElement.dataset.theme, "dark");
  for (const s of [undefined, null, {}, { theme: "neon" }, { theme: "Dark" }, { theme: 1 }]) {
    C.applyTheme(doc, s);
    assert.equal(doc.documentElement.dataset.theme, "system");
  }
});

test("offline.js applies the saved theme before Alpine starts", () => {
  // Script order in src/views/layout.blood: offline-core, offline, then Alpine. offline.js reads
  // the settings and calls applyTheme at load time and after every reload of the snapshot.
  const src = fs.readFileSync(path.join(__dirname, "../../static/offline.js"), "utf8");
  assert.match(src, /\n  applySavedTheme\(\);\n/);
  assert.match(src, /if \(isOfflinePage\(\)\) C\.applyTheme\(document, state\.meta\.settings\);/);
  const layout = fs.readFileSync(path.join(__dirname, "../../src/views/layout.blood"), "utf8");
  assert.ok(layout.indexOf("/static/offline.js") < layout.indexOf("/static/vendor/alpine-csp"));
});
