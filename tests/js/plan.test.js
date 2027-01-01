// Offline day plan: the layout vectors shared with src/domain/plan_tests.blood, and the local
// reducer for `plan_*` ops (a mirror of src/store/tenant/plan_sync.blood).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const C = require("../../static/offline-core.js");

const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/plan_vectors.json"), "utf8"));
const M = 60000;
const T0 = 1774857600000; // 2026-03-30T08:00:00Z
const DAY = "2026-03-30";

test("plan layout vectors shared with Blood", () => {
  assert.ok(vectors.vectors.length >= 8);
  for (const c of vectors.vectors) {
    const got = C.layout(c.items, C.taskTimes(c.spans, c.now), c.running, c.now, c.bounds);
    assert.deepEqual(
      { ...got, unplanned: got.unplanned.map((t) => t.task_id) },
      c.expect,
      c.name,
    );
  }
});

test("day bounds follow the zone, midnight end is the next day", () => {
  const b = C.dayBounds("Africa/Cairo", DAY, 480, 1440);
  assert.equal(b.day_from, Date.UTC(2026, 2, 29, 22));
  assert.equal(b.day_to, Date.UTC(2026, 2, 30, 22));
  assert.equal(b.start, Date.UTC(2026, 2, 30, 6));
  assert.equal(b.end, b.day_to);
  assert.equal(C.prevDay("2026-03-01"), "2026-02-28");
});

let n = 0;
const opId = () => `0p${String(++n).padStart(30, "0")}`;
const op = (fields, ts) => C.makeOp(fields, ts, opId());
const tasks = () => [
  { id: "t1", title: "Design", project_id: "p", startable: 1, status: "open", estimate_min: 45 },
  { id: "t2", title: "Build", project_id: "p", startable: 1, status: "open", estimate_min: null },
  { id: "t3", title: "Old", project_id: "p", startable: 0, status: "archived", estimate_min: null },
];
const ids = (st, day = DAY) => C.planDay(st.plan, day).map((i) => i.id);

test("ops carry the plan fields, null when unused", () => {
  const o = op({ kind: "start", entry_id: "e", task_id: "t1", started_at: T0 }, T0);
  for (const k of ["item_id", "day", "position", "after_id", "estimate_min", "done", "item_ids", "task_ids"]) {
    assert.ok(k in o && o[k] === null, k);
  }
  const c = op({ kind: "plan_check", item_id: "i", done: false }, T0);
  assert.equal(c.done, false);
});

test("add, move, estimate, check, remove on the device", () => {
  let st = { plan: [], tasks: tasks() };
  st = C.applyPlanOps(st, [
    op({ kind: "plan_add", item_id: "a", day: DAY, task_id: "t1", estimate_min: 5000 }, T0),
    op({ kind: "plan_add", item_id: "b", day: DAY, task_id: "t2" }, T0 + 1),
    // Archived task: not planned.
    op({ kind: "plan_add", item_id: "c", day: DAY, task_id: "t3" }, T0 + 2),
  ]);
  assert.deepEqual(ids(st), ["a", "b"]);
  assert.equal(st.plan.find((i) => i.id === "a").estimate_min, 1440);
  // Move b to the top, then a after b; a missing `after` goes to the end.
  st = C.applyPlanOp(st, op({ kind: "plan_move", item_id: "b" }, T0 + 3));
  assert.deepEqual(ids(st), ["b", "a"]);
  st = C.applyPlanOp(st, op({ kind: "plan_move", item_id: "b", after_id: "zz" }, T0 + 4));
  assert.deepEqual(ids(st), ["a", "b"]);
  // Re-adding a planned task moves that item instead (the server answers merged_into).
  st = C.applyPlanOp(st, op({ kind: "plan_add", item_id: "d", day: DAY, task_id: "t1", estimate_min: 20 }, T0 + 5));
  assert.deepEqual(ids(st), ["b", "a"]);
  assert.equal(st.plan.find((i) => i.id === "a").estimate_min, 20);
  // Estimates: null clears; an older write loses.
  st = C.applyPlanOp(st, op({ kind: "plan_estimate", item_id: "a", estimate_min: null }, T0 + 6));
  assert.equal(st.plan.find((i) => i.id === "a").estimate_min, null);
  const before = st;
  st = C.applyPlanOp(st, op({ kind: "plan_estimate", item_id: "a", estimate_min: 90 }, T0));
  assert.equal(st, before);
  // Check: the task follows (done ↔ open).
  st = C.applyPlanOp(st, op({ kind: "plan_check", item_id: "a", done: true }, T0 + 7));
  assert.equal(st.plan.find((i) => i.id === "a").done_at, T0 + 7);
  assert.equal(st.tasks.find((t) => t.id === "t1").status, "done");
  assert.equal(st.tasks.find((t) => t.id === "t1").startable, 0);
  st = C.applyPlanOp(st, op({ kind: "plan_check", item_id: "a", done: false }, T0 + 8));
  assert.equal(st.tasks.find((t) => t.id === "t1").status, "open");
  // Remove, then an older op leaves it removed and a later one brings it back.
  st = C.applyPlanOp(st, op({ kind: "plan_remove", item_id: "b" }, T0 + 9));
  assert.deepEqual(ids(st), ["a"]);
  st = C.applyPlanOp(st, op({ kind: "plan_check", item_id: "b", done: true }, T0 + 9));
  assert.deepEqual(ids(st), ["a"]);
  st = C.applyPlanOp(st, op({ kind: "plan_check", item_id: "b", done: true }, T0 + 10));
  assert.deepEqual(ids(st).sort(), ["a", "b"]);
  // Timer ops don't touch the plan; plan ops don't touch entries.
  assert.equal(C.applyPlanOp(st, op({ kind: "start", entry_id: "e", task_id: "t1", started_at: T0 }, T0)), st);
  assert.deepEqual(C.applyOp([], op({ kind: "plan_remove", item_id: "a" }, T0)), []);
});

test("carry adds yesterday's undone open items once, with their estimates", () => {
  const y = "2026-03-29";
  let st = { plan: [], tasks: tasks() };
  st = C.applyPlanOps(st, [
    op({ kind: "plan_add", item_id: "a", day: y, task_id: "t1", estimate_min: 15 }, T0),
    op({ kind: "plan_add", item_id: "b", day: y, task_id: "t2" }, T0),
  ]);
  const cands = C.carryCandidates(st.plan, st.tasks, y, DAY);
  assert.deepEqual(cands.map((i) => i.task_id), ["t1", "t2"]);
  st = C.applyPlanOp(st, op({ kind: "plan_carry", day: DAY, item_ids: ["c1", "c2"], task_ids: ["t1", "t2"] }, T0 + 1));
  assert.deepEqual(ids(st), ["c1", "c2"]);
  assert.equal(st.plan.find((i) => i.id === "c1").estimate_min, 15);
  assert.equal(C.carryCandidates(st.plan, st.tasks, y, DAY).length, 0);
  const again = C.applyPlanOp(st, op({ kind: "plan_carry", day: DAY, item_ids: ["c3"], task_ids: ["t1"] }, T0 + 2));
  assert.equal(again, st);
});

test("optimistic apply, then the server's snapshot with the still-queued ops on top", () => {
  // Offline: add two items, reorder, check one.
  const queued = [
    op({ kind: "plan_add", item_id: "a", day: DAY, task_id: "t1" }, T0),
    op({ kind: "plan_add", item_id: "b", day: DAY, task_id: "t2" }, T0 + 1),
    op({ kind: "plan_move", item_id: "b" }, T0 + 2),
    op({ kind: "plan_check", item_id: "a", done: true }, T0 + 3),
  ];
  const local = C.applyPlanOps({ plan: [], tasks: tasks() }, queued);
  assert.deepEqual(ids(local), ["b", "a"]);
  // The first two landed; the server's snapshot has them (its own positions), the rest re-apply.
  const server = {
    plan: [
      { id: "a", day: DAY, task_id: "t1", position: 1024, estimate_min: null, done_at: null, updated_at: T0 },
      { id: "b", day: DAY, task_id: "t2", position: 2048, estimate_min: null, done_at: null, updated_at: T0 + 1 },
    ],
    tasks: tasks(),
  };
  const merged = C.applyPlanOps(server, queued.slice(2));
  assert.deepEqual(ids(merged), ids(local));
  assert.equal(merged.plan.find((i) => i.id === "a").done_at, T0 + 3);
  // Once everything landed the snapshot alone is the truth.
  const done = { ...server, plan: merged.plan.map(({ pending, ...i }) => i) };
  assert.deepEqual(ids(C.applyPlanOps(done, [])), ["b", "a"]);
});

test("laid out from the device's data: the running task is active, the rest packed after now", () => {
  const st = C.applyPlanOps({ plan: [], tasks: tasks() }, [
    op({ kind: "plan_add", item_id: "a", day: DAY, task_id: "t1", estimate_min: 60 }, T0),
    op({ kind: "plan_add", item_id: "b", day: DAY, task_id: "t2" }, T0),
  ]);
  const b = C.dayBounds("UTC", DAY, 480, 1320);
  const now = T0 + 30 * M;
  const items = C.planDay(st.plan, DAY).map((i) => ({ item_id: i.id, task_id: i.task_id, estimate_min: i.estimate_min, done: !!i.done_at }));
  const out = C.layout(items, C.taskTimes([{ task_id: "t1", start: T0, end: null }], now), { task_id: "t1", started_at: T0 }, now, b);
  assert.deepEqual(out.blocks.map((x) => [x.item_id, x.state, x.start, x.end]), [
    ["a", "active", T0, T0 + 60 * M],
    ["b", "upcoming", T0 + 60 * M, T0 + 90 * M],
  ]);
  assert.equal(out.blocks[1].estimated, false);
});
