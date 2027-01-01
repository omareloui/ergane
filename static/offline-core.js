// Ergane offline core: the pure logic behind the offline page. No DOM, no IndexedDB, so node
// runs it too (`node --test tests/js/*.test.js`).
//
// - Pomodoro/countdown phase math: a port of src/domain/pomodoro.blood. Both sides run the same
//   vectors (tests/fixtures/pomodoro_vectors.json); change them together.
// - The local op reducer: what an op does to the device's copy of the entries, mirroring the
//   server's sync rules (src/store/tenant/sync.blood) closely enough to show the right thing
//   until the next sync replaces it with the server's answer.
// - Local session stepping: an offline pomodoro turns into ordinary start/stop/create ops.
// - Time zone math for the entry form and "today" (Intl, the user's saved zone).
// - Live earnings for the timer dock: a port of `billable_ms` / `entry_earnings` / `format_money`
//   (tests/fixtures/earnings_vectors.json runs on both sides).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ErganeCore = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MS_PER_MIN = 60000;
  const MS_PER_HOUR = 3600000;
  const MS_PER_DAY = 86400000;
  const MAX_COUNTDOWN_MIN = 600;
  const MAX_STEPS = 10000;

  const int = (x, fallback) => {
    const n = Math.trunc(Number(x));
    return Number.isFinite(n) ? n : fallback;
  };
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  // --- Pomodoro (port of src/domain/pomodoro.blood) ---------------------------------------

  /** Every length in its settings range; missing ones take the defaults (25/5/15/4). */
  function clamped(c) {
    c = c || {};
    return {
      work_min: clamp(int(c.work_min, 25), 1, 180),
      short_break_min: clamp(int(c.short_break_min, 5), 1, 60),
      long_break_min: clamp(int(c.long_break_min, 15), 1, 60),
      cycles_before_long: clamp(int(c.cycles_before_long, 4), 1, 12),
    };
  }

  function phaseMs(c, phase) {
    const k = clamped(c);
    if (phase === "work") return k.work_min * MS_PER_MIN;
    if (phase === "short_break") return k.short_break_min * MS_PER_MIN;
    if (phase === "long_break") return k.long_break_min * MS_PER_MIN;
    return 0;
  }

  function pomodoroStart(c, now) {
    return { phase: "work", cycle: 1, started_at: now, ends_at: now + phaseMs(c, "work") };
  }

  function countdownStart(minutes, now) {
    const m = clamp(int(minutes, 1), 1, MAX_COUNTDOWN_MIN);
    return { phase: "work", cycle: 1, started_at: now, ends_at: now + m * MS_PER_MIN };
  }

  function nextPhase(c, s) {
    const k = clamped(c);
    const start = s.ends_at;
    let phase;
    let cycle;
    if (s.phase === "work") {
      phase = s.cycle % k.cycles_before_long === 0 ? "long_break" : "short_break";
      cycle = s.cycle;
    } else if (s.phase === "short_break" || s.phase === "long_break") {
      phase = "work";
      cycle = s.cycle + 1;
    } else {
      return s;
    }
    return { phase, cycle, started_at: start, ends_at: start + phaseMs(k, phase) };
  }

  function done(s) {
    return { phase: "done", cycle: s.cycle, started_at: s.ends_at, ends_at: s.ends_at };
  }

  function advancePomodoro(c, s, now, endBy) {
    let state = { ...s };
    const work = [];
    let steps = 0;
    while (state.phase !== "done" && state.ends_at <= now && steps < MAX_STEPS) {
      if (state.phase === "work") work.push({ started_at: state.started_at, ended_at: state.ends_at });
      steps += 1;
      state = state.ends_at >= endBy ? done(state) : nextPhase(c, state);
    }
    return { state, work, steps };
  }

  function advanceCountdown(s, now) {
    if (s.phase === "done" || s.ends_at > now) return { state: s, work: [], steps: 0 };
    const work = s.phase === "work" ? [{ started_at: s.started_at, ended_at: s.ends_at }] : [];
    return { state: done(s), work, steps: 1 };
  }

  function phaseMessage(kind, c, s, taskTitle) {
    const k = clamped(c);
    let title;
    if (kind === "countdown") title = "Time's up";
    else if (s.phase === "short_break") title = `Work done — take a ${k.short_break_min} min break`;
    else if (s.phase === "long_break") title = `Work done — take a ${k.long_break_min} min long break`;
    else if (s.phase === "work") title = `Break over — back to work (cycle ${s.cycle})`;
    else title = "Pomodoro finished";
    return [title, String(taskTitle || "")];
  }

  function phaseLabel(kind, phase) {
    if (kind === "countdown") return "Countdown";
    if (phase === "work") return "Focus";
    if (phase === "short_break") return "Short break";
    if (phase === "long_break") return "Long break";
    return "Done";
  }

  // --- Ids and ops ----------------------------------------------------------------------

  /** 32 lowercase hex chars: the server's id shape (`ergane.store.valid_id`). */
  function newId(randomBytes) {
    const b = randomBytes ? randomBytes(16) : crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  /** A full op as the server expects it: every field present, null when unused. */
  function makeOp(fields, clientTs, opId) {
    return {
      op_id: opId,
      kind: fields.kind,
      client_ts: clientTs,
      entry_id: fields.entry_id || null,
      task_id: fields.task_id || null,
      started_at: fields.started_at == null ? null : fields.started_at,
      ended_at: fields.ended_at == null ? null : fields.ended_at,
      note: fields.note == null || fields.note === "" ? null : String(fields.note),
      source: fields.source || null,
    };
  }

  const isRunning = (e) => e.ended_at == null;

  /**
   * The device's entries after `op` (a new array; entries are not mutated). `pending` marks
   * entries a queued op touched. Mirrors the server: a start stops what runs at the new start
   * (or ends where a later-started one began), the earliest stop wins, edits and deletes are
   * last-write-wins by `client_ts`.
   */
  function applyOp(entries, op) {
    const list = entries.map((e) => ({ ...e }));
    const find = (id) => list.find((e) => e.id === id);
    const ts = op.client_ts;
    switch (op.kind) {
      case "start": {
        if (find(op.entry_id)) return list;
        const at = op.started_at;
        const later = list.filter((e) => isRunning(e) && e.started_at > at).map((e) => e.started_at);
        const end = later.length ? Math.min(...later) : null;
        if (end == null) {
          for (const e of list) {
            if (isRunning(e) && e.started_at <= at) {
              e.ended_at = at;
              e.pending = true;
            }
          }
        }
        list.unshift({
          id: op.entry_id, task_id: op.task_id, started_at: at, ended_at: end,
          source: op.source || "timer", note: null, flagged: 0, updated_at: ts, pending: true,
        });
        return list;
      }
      case "stop": {
        const at = op.ended_at;
        const target = op.entry_id ? find(op.entry_id) : list.find((e) => isRunning(e) && e.started_at <= at);
        if (!target || at < target.started_at) return list;
        if (target.ended_at != null && target.ended_at <= at) return list;
        target.ended_at = at;
        target.updated_at = ts;
        target.pending = true;
        return list;
      }
      case "create_entry": {
        if (find(op.entry_id)) return list;
        list.push({
          id: op.entry_id, task_id: op.task_id, started_at: op.started_at, ended_at: op.ended_at,
          source: op.source || "manual", note: op.note, flagged: 0, updated_at: ts, pending: true,
        });
        list.sort((a, b) => b.started_at - a.started_at);
        return list;
      }
      case "update_entry": {
        const e = find(op.entry_id);
        if (!e || ts < (e.updated_at || 0)) return list;
        if (op.ended_at == null && e.ended_at != null) return list;
        Object.assign(e, {
          task_id: op.task_id, started_at: op.started_at, ended_at: op.ended_at, note: op.note,
          flagged: 0, updated_at: ts, pending: true,
        });
        list.sort((a, b) => b.started_at - a.started_at);
        return list;
      }
      case "delete_entry": {
        const e = find(op.entry_id);
        if (!e || ts < (e.updated_at || 0)) return list;
        return list.filter((x) => x.id !== op.entry_id);
      }
      default:
        return list;
    }
  }

  function applyOps(entries, ops) {
    return ops.reduce((acc, op) => applyOp(acc, op), entries);
  }

  // --- Local sessions -------------------------------------------------------------------

  /**
   * A pomodoro or countdown started on this device. `entry_id` is the running entry of the
   * current work phase (null on a break).
   */
  function startSession(kind, taskId, config, minutes, now, id) {
    const c = clamped(config);
    const state = kind === "pomodoro" ? pomodoroStart(c, now) : countdownStart(minutes, now);
    return { local: true, id: id(), kind, task_id: taskId, config: c, state, created_at: now, entry_id: id() };
  }

  /**
   * Moves a local session to `now`. Returns the session (null once done), the ops that record
   * what happened (op fields, without ids/timestamps) and, when a phase ended within the last
   * minute, the alert to show.
   */
  function stepSession(sess, now, capMs, id) {
    const a = sess.kind === "pomodoro"
      ? advancePomodoro(sess.config, sess.state, now, sess.created_at + capMs)
      : advanceCountdown(sess.state, now);
    if (a.steps === 0) return { session: sess, ops: [], alert: null };
    const ops = [];
    for (const w of a.work) {
      const current = sess.state.phase === "work" && sess.entry_id && w.started_at === sess.state.started_at;
      if (current) ops.push({ kind: "stop", entry_id: sess.entry_id, ended_at: w.ended_at });
      else ops.push({ kind: "create_entry", entry_id: id(), task_id: sess.task_id, started_at: w.started_at, ended_at: w.ended_at, source: sess.kind });
    }
    let entryId = null;
    if (a.state.phase === "work") {
      entryId = id();
      ops.push({ kind: "start", entry_id: entryId, task_id: sess.task_id, started_at: a.state.started_at, source: sess.kind });
    }
    const fresh = now - a.state.started_at < MS_PER_MIN;
    const alert = fresh ? phaseMessage(sess.kind, sess.config, a.state, sess.task_title) : null;
    const next = a.state.phase === "done" ? null : { ...sess, state: a.state, entry_id: entryId };
    return { session: next, ops, alert };
  }

  /** Ends a local break early: the next work phase starts now. */
  function skipBreak(sess, now, id) {
    if (!sess || sess.kind !== "pomodoro" || (sess.state.phase !== "short_break" && sess.state.phase !== "long_break")) {
      return { session: sess, ops: [] };
    }
    const state = { phase: "work", cycle: sess.state.cycle + 1, started_at: now, ends_at: now + phaseMs(sess.config, "work") };
    const entryId = id();
    return {
      session: { ...sess, state, entry_id: entryId },
      ops: [{ kind: "start", entry_id: entryId, task_id: sess.task_id, started_at: now, source: sess.kind }],
    };
  }

  // --- Time zones -----------------------------------------------------------------------

  const formatters = new Map();
  function partsIn(tz, ms) {
    let f = formatters.get(tz);
    if (!f) {
      try {
        f = new Intl.DateTimeFormat("en-US", {
          timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", second: "2-digit",
        });
      } catch (_) {
        f = new Intl.DateTimeFormat("en-US", {
          timeZone: "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", second: "2-digit",
        });
      }
      formatters.set(tz, f);
    }
    const p = {};
    for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
    return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
  }

  /** The zone's offset from UTC at `ms`, in ms. */
  function offsetAt(tz, ms) {
    const p = partsIn(tz, ms);
    const wall = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
    return wall - Math.floor(ms / 1000) * 1000;
  }

  const pad = (n) => String(n).padStart(2, "0");

  /** `YYYY-MM-DD` of `ms` in `tz`. */
  function localDate(tz, ms) {
    const p = partsIn(tz, ms);
    return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
  }

  /** `HH:MM` of `ms` in `tz`. */
  function localClock(tz, ms) {
    const p = partsIn(tz, ms);
    return `${pad(p.h)}:${pad(p.mi)}`;
  }

  /**
   * UTC ms of wall time `date` (`YYYY-MM-DD`) + `clock` (`HH:MM`) in `tz`, or null when either
   * is malformed. A wall time skipped by a DST jump lands just after it.
   */
  function wallToUtc(tz, date, clock) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
    const cm = /^(\d{1,2}):(\d{2})$/.exec(String(clock || ""));
    if (!dm || !cm) return null;
    const [y, mo, d, h, mi] = [+dm[1], +dm[2], +dm[3], +cm[1], +cm[2]];
    if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    let t = guess - offsetAt(tz, guess);
    t = guess - offsetAt(tz, t);
    return t;
  }

  /** The next calendar day of `YYYY-MM-DD`. */
  function addDay(date) {
    const [y, mo, d] = date.split("-").map(Number);
    const t = new Date(Date.UTC(y, mo - 1, d + 1));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }

  /**
   * Entry times from the form: `{started_at, ended_at}` or `{error}`. An end before the start
   * is the next day (like the server's form); no end keeps a running entry running.
   */
  function formTimes(tz, date, start, end, allowRunning, now) {
    const s = wallToUtc(tz, date, start);
    if (s == null) return { error: "Enter a date and a start time." };
    if (!end) {
      if (allowRunning) return { started_at: s, ended_at: null };
      return { error: "Enter an end time." };
    }
    let e = wallToUtc(tz, date, end);
    if (e == null) return { error: "Enter the end as HH:MM." };
    if (e < s) e = wallToUtc(tz, addDay(date), end);
    if (e == null || e < s) return { error: "The end is before the start." };
    if (e - s > 7 * MS_PER_DAY) return { error: "An entry can be 7 days at most." };
    if (e > now + 5 * MS_PER_MIN) return { error: "That ends in the future." };
    return { started_at: s, ended_at: e };
  }

  /** `1:05:09` while counting, like the server's clock. */
  function formatElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  }

  /** `25:00` (or `1:05:00`) left in a phase. */
  function formatLeft(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor(s / 60) % 60;
    return (h > 0 ? `${h}:${pad(m)}` : String(m)) + `:${pad(s % 60)}`;
  }

  /** `2h 05m` / `45m` for totals. */
  function formatDuration(ms) {
    const mins = Math.max(0, Math.floor(ms / MS_PER_MIN));
    const h = Math.floor(mins / 60);
    return h > 0 ? `${h}h ${pad(mins % 60)}m` : `${mins}m`;
  }

  // --- Earnings (the dock's live ticker) -------------------------------------------------------

  /** Raw ms rounded up to `roundingMin` minutes (src/domain/entries.blood `billable_ms`). */
  function billableMs(rawMs, roundingMin) {
    if (rawMs <= 0) return 0;
    if (roundingMin <= 0) return rawMs;
    const step = roundingMin * MS_PER_MIN;
    const rem = rawMs % step;
    return rem === 0 ? rawMs : rawMs + step - rem;
  }

  /**
   * Minor units earned by `billable` ms at `rate` minor units per hour, rounded half-up
   * (`entry_earnings`). Split by whole hours so every product stays below 2^53 for rates up to
   * 10^9; the shared vectors check it against Blood.
   */
  function earnings(rate, billable) {
    if (rate < 0 || billable < 0) return null;
    const whole = Math.floor(billable / MS_PER_HOUR);
    const rest = billable % MS_PER_HOUR;
    return rate * whole + Math.floor((rate * rest + MS_PER_HOUR / 2) / MS_PER_HOUR);
  }

  /** `1,500.00 USD`, exactly as the server's `format_money` writes it (integers only, no float). */
  function formatMoney(minor, exponent, code) {
    const e = Math.min(Math.max(exponent | 0, 0), 3);
    const scale = 10 ** e;
    const mag = Math.abs(minor);
    const whole = new Intl.NumberFormat("en-US").format(Math.floor(mag / scale));
    const frac = e > 0 ? "." + String(mag % scale).padStart(e, "0") : "";
    return (minor < 0 ? "-" : "") + whole + frac + " " + code;
  }

  // --- Theme ------------------------------------------------------------------------------------

  /** The saved theme (`settings.theme` from the snapshot): `dark`, `light`, else `system`. */
  function themeOf(settings) {
    const t = settings && settings.theme;
    return t === "dark" || t === "light" ? t : "system";
  }

  /** Sets `<html data-theme>` from the saved settings (what the server does on its own pages). */
  function applyTheme(doc, settings) {
    const theme = themeOf(settings);
    if (doc && doc.documentElement) doc.documentElement.dataset.theme = theme;
    return theme;
  }

  return {
    MS_PER_MIN, MS_PER_HOUR, MS_PER_DAY,
    clamped, phaseMs, pomodoroStart, countdownStart, nextPhase, advancePomodoro, advanceCountdown,
    phaseMessage, phaseLabel,
    newId, makeOp, applyOp, applyOps,
    startSession, stepSession, skipBreak,
    offsetAt, localDate, localClock, wallToUtc, addDay, formTimes,
    formatElapsed, formatLeft, formatDuration,
    billableMs, earnings, formatMoney,
    themeOf, applyTheme,
  };
});
