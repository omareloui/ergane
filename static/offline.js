// Ergane offline: the device's copy of the timer and recent entries (IndexedDB), the queue of
// changes made without a connection, and the sync loop that sends them to /api/sync.
//
// IndexedDB `ergane`: `meta` (account, csrf, settings, session, skew, errors), `projects`,
// `tasks`, `entries` (the server's snapshot with queued ops applied on top), `ops` (the queue,
// in order). Every signed-in page keeps it fresh; /offline renders from it. Pure logic lives in
// offline-core.js (ErganeCore).
//
// Sync runs when the connection comes back, when the app regains focus, after each change while
// online, and every 60 s while a page is open (Background Sync isn't available on iOS).
(function () {
  "use strict";
  const C = window.ErganeCore;
  if (!C || !("indexedDB" in window)) return;

  const DB = "ergane";
  const STORES = ["meta", "projects", "tasks", "entries", "ops"];
  const SYNC_EVERY_MS = 60000;
  const REFRESH_AFTER_MS = 60000;
  // Ops per /api/sync batch (the server takes up to 500 and 256 KB); the rest follow at once.
  const SYNC_BATCH = 200;
  // How long after a stop the dock offers to resume it (the server's RESUME_WINDOW_MS).
  const RESUME_MS = 12 * 3600 * 1000;

  // --- IndexedDB, as small promises --------------------------------------------------------

  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("meta", { keyPath: "k" });
        db.createObjectStore("projects", { keyPath: "id" });
        db.createObjectStore("tasks", { keyPath: "id" });
        db.createObjectStore("entries", { keyPath: "id" });
        db.createObjectStore("ops", { keyPath: "seq", autoIncrement: true });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("blocked"));
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
    return dbPromise;
  }

  const done = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  /** Runs `fn(stores)` in one transaction; resolves with its result once committed. */
  async function tx(names, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(names, mode);
      const stores = {};
      for (const n of names) stores[n] = t.objectStore(n);
      let out;
      Promise.resolve(fn(stores)).then((v) => {
        out = v;
      }, (e) => {
        try {
          t.abort();
        } catch (_) {}
        reject(e);
      });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("aborted"));
    });
  }

  const getAll = (store) => done(store.getAll());

  async function meta(k) {
    return tx(["meta"], "readonly", async (s) => {
      const row = await done(s.meta.get(k));
      return row ? row.v : undefined;
    });
  }

  function putMeta(store, k, v) {
    return done(store.put({ k, v }));
  }

  /** Everything the pages render from, in one read. */
  async function snapshot() {
    return tx(STORES, "readonly", async (s) => {
      const rows = await getAll(s.meta);
      const m = {};
      for (const r of rows) m[r.k] = r.v;
      return {
        meta: m,
        projects: await getAll(s.projects),
        tasks: await getAll(s.tasks),
        entries: await getAll(s.entries),
        ops: await getAll(s.ops),
      };
    });
  }

  // --- State shared with the Alpine components ---------------------------------------------

  const listeners = new Set();
  let state = { meta: {}, projects: [], tasks: [], entries: [], ops: [] };
  const net = { online: navigator.onLine, signedOut: false, syncing: false, loaded: false };

  async function reload() {
    try {
      state = await snapshot();
    } catch (_) {}
    if (isOfflinePage()) C.applyTheme(document, state.meta.settings);
    net.loaded = true;
    for (const fn of listeners) {
      try {
        fn();
      } catch (_) {}
    }
  }

  /** The device clock corrected by the server's (from the last snapshot). */
  function now() {
    return Date.now() + (Number(state.meta.skew) || 0);
  }

  // --- Snapshot from the server ------------------------------------------------------------

  /** Stores a server snapshot and re-applies the ops still queued on top of it. */
  async function storeSnapshot(data, keepOps) {
    await tx(STORES, "readwrite", async (s) => {
      const acct = await done(s.meta.get("account"));
      const otherAccount = acct && acct.v && acct.v !== data.account;
      if (otherAccount) {
        // Another account signed in on this browser: nothing of the old one may leak into it.
        for (const n of STORES) s[n].clear();
      }
      let ops = otherAccount ? [] : await getAll(s.ops);
      if (keepOps) ops = ops.filter((o) => keepOps(o));
      for (const n of ["projects", "tasks", "entries", "ops"]) s[n].clear();
      for (const p of data.projects || []) s.projects.put(p);
      for (const t of data.tasks || []) s.tasks.put(t);
      const merged = C.applyOps(data.entries || [], ops);
      for (const e of merged) s.entries.put(e);
      for (const o of ops) s.ops.put(o);
      await putMeta(s.meta, "account", data.account);
      await putMeta(s.meta, "csrf", data.csrf);
      await putMeta(s.meta, "settings", data.settings);
      await putMeta(s.meta, "session", data.session || null);
      await putMeta(s.meta, "skew", Number(data.now) - Date.now());
      await putMeta(s.meta, "fetched_at", Date.now());
      if (otherAccount) {
        await putMeta(s.meta, "errors", []);
        await putMeta(s.meta, "local_session", null);
      }
    });
  }

  async function fetchJson(url, init) {
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
    // The service worker's last good copy, served because the network is down.
    if (res.headers.get("X-Ergane-Cached")) throw new Error("offline");
    let body = null;
    try {
      body = await res.json();
    } catch (_) {}
    return { status: res.status, body };
  }

  /** Fetches /api/offline-data into IndexedDB. False when offline or signed out. */
  async function refresh() {
    try {
      const r = await fetchJson("/api/offline-data");
      // Any answer from the server means the connection works.
      net.online = true;
      if (r.status === 401) {
        net.signedOut = true;
        return false;
      }
      if (r.status !== 200 || !r.body) return false;
      net.signedOut = false;
      await storeSnapshot(r.body);
      return true;
    } catch (_) {
      net.online = false;
      return false;
    } finally {
      await reload();
    }
  }

  // --- The queue ----------------------------------------------------------------------------

  function describe(op) {
    const task = state.tasks.find((t) => t.id === op.task_id);
    const what = {
      start: "Start", stop: "Stop", create_entry: "New entry", update_entry: "Edit", delete_entry: "Delete",
    }[op.kind] || op.kind;
    const tz = (state.meta.settings && state.meta.settings.tz) || "UTC";
    const at = op.started_at || op.ended_at || op.client_ts;
    return `${what}${task ? " · " + task.title : ""} (${C.localDate(tz, at)} ${C.localClock(tz, at)})`;
  }

  /** Queues ops (op fields from the core) and applies them to the device's entries at once. */
  async function queue(fieldsList, extraMeta) {
    const ts = now();
    const ops = fieldsList.map((f) => C.makeOp(f, ts, C.newId()));
    await tx(["entries", "ops", "meta"], "readwrite", async (s) => {
      const entries = C.applyOps(await getAll(s.entries), ops);
      s.entries.clear();
      for (const e of entries) s.entries.put(e);
      for (const o of ops) s.ops.add(o);
      if (extraMeta) {
        for (const k of Object.keys(extraMeta)) await putMeta(s.meta, k, extraMeta[k]);
      }
    });
    await reload();
    if (ops.length && net.online) scheduleSync(300);
  }

  let syncTimer = null;
  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      sync();
    }, ms);
  }

  /**
   * Sends the queue to /api/sync. Applied, duplicate and superseded ops leave the queue;
   * rejected ones go to the error list for the user to look at. Then the server's snapshot
   * replaces the device's copy. Returns true when the queue was sent (or empty).
   */
  async function sync() {
    if (net.syncing) return false;
    net.syncing = true;
    try {
      const snap = await snapshot();
      const queued = snap.ops.slice().sort((a, b) => a.seq - b.seq);
      const ops = queued.slice(0, SYNC_BATCH);
      if (ops.length === 0) {
        const stale = Date.now() - (Number(snap.meta.fetched_at) || 0) > REFRESH_AFTER_MS;
        // The offline page always asks: it's how it learns the connection is back.
        if (stale || !snap.meta.account || isOfflinePage()) {
          net.syncing = false;
          return await refresh();
        }
        return true;
      }
      if (!snap.meta.account) {
        // Ops without a snapshot can't happen through the UI; refresh first.
        net.syncing = false;
        await refresh();
        return false;
      }
      const sent = ops.map(({ seq, ...o }) => o);
      const send = (csrf) => fetchJson("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf || "" },
        body: JSON.stringify({ account: snap.meta.account, ops: sent }),
      });
      let r = await send(snap.meta.csrf);
      if (r.status === 403) {
        // The session changed (signed in again): a fresh snapshot carries the new token.
        const fresh = await fetchJson("/api/offline-data");
        if (fresh.status === 200 && fresh.body && fresh.body.account === snap.meta.account) {
          r = await send(fresh.body.csrf);
        } else if (fresh.status === 401) {
          r = fresh;
        }
      }
      net.online = true;
      if (r.status === 401) {
        net.signedOut = true;
        return false;
      }
      net.signedOut = false;
      const sentIds = new Set(sent.map((o) => o.op_id));
      if (r.status === 429) {
        // Rate limited: try again after the server's hint.
        scheduleSync(5000);
        return false;
      }
      if (r.status === 409 || r.status === 400) {
        // Queued under another account, or a batch the server can't read: never retry blindly.
        const reason = r.status === 409 ? "queued while someone else was signed in" : "the server couldn't read it";
        await rejectAll(ops, reason);
        return false;
      }
      if (r.status !== 200 || !r.body) return false;
      const rejected = r.body.results.filter((x) => x.status === "rejected");
      if (rejected.length) {
        const errors = (snap.meta.errors || []).slice();
        for (const x of rejected) {
          const op = ops.find((o) => o.op_id === x.op_id);
          errors.push({ op_id: x.op_id || C.newId(), label: op ? describe(op) : "A change", reason: x.reason || "refused" });
        }
        await tx(["meta"], "readwrite", (s) => putMeta(s.meta, "errors", errors.slice(-50)));
      }
      await storeSnapshot(r.body.data, (o) => !sentIds.has(o.op_id));
      if (queued.length > ops.length) scheduleSync(0);
      return true;
    } catch (_) {
      net.online = false;
      return false;
    } finally {
      net.syncing = false;
      await reload();
    }
  }

  async function rejectAll(ops, reason) {
    const errors = (state.meta.errors || []).slice();
    for (const o of ops) errors.push({ op_id: o.op_id, label: describe(o), reason });
    await tx(["ops", "meta"], "readwrite", async (s) => {
      for (const o of ops) s.ops.delete(o.seq);
      await putMeta(s.meta, "errors", errors.slice(-50));
    });
    await reload();
  }

  async function discardError(opId) {
    const errors = (state.meta.errors || []).filter((e) => e.op_id !== opId);
    await tx(["meta"], "readwrite", (s) => putMeta(s.meta, "errors", errors));
    await reload();
  }

  /** Forgets everything on this device: IndexedDB and the service worker's caches. */
  async function clearAll() {
    try {
      if (dbPromise) (await dbPromise).close();
    } catch (_) {}
    dbPromise = null;
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(DB);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    try {
      if (window.caches) {
        for (const k of await caches.keys()) {
          if (k.startsWith("ergane-")) await caches.delete(k);
        }
      }
    } catch (_) {}
  }

  window.ErganeOffline = { sync, refresh, clearAll, queue, now };

  // --- Triggers -------------------------------------------------------------------------------

  const signedIn = () => document.body && document.body.hasAttribute("hx-headers");
  const isOfflinePage = () => !!document.querySelector("main.offline");

  // /offline is cached and data-free, so the server renders it with the device theme: apply the
  // saved one now, before Alpine starts (this script runs first), and again after each refresh.
  function applySavedTheme() {
    if (!isOfflinePage()) return Promise.resolve();
    return meta("settings").then((s) => C.applyTheme(document, s)).catch(() => {});
  }
  applySavedTheme();

  window.addEventListener("online", () => {
    net.online = true;
    sync();
  });
  window.addEventListener("offline", () => {
    net.online = false;
    reload();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
  });
  window.addEventListener("focus", () => sync());

  document.addEventListener("DOMContentLoaded", async () => {
    if (!signedIn() && !isOfflinePage()) return;
    // The offline page is shown because a request failed: offline until the server answers.
    if (isOfflinePage()) net.online = false;
    await reload();
    setInterval(() => sync(), SYNC_EVERY_MS);
    const hadOps = state.ops.length > 0;
    const ok = await sync();
    // Changes made offline just landed: let the server-rendered parts show them.
    if (hadOps && ok && signedIn() && window.htmx) window.htmx.trigger(document.body, "timer-changed");
  });

  // An online change (htmx) makes the snapshot stale: refresh it shortly after.
  document.addEventListener("timer-changed", () => {
    if (!signedIn()) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refresh(), 1000);
  });
  let refreshTimer = null;

  // An htmx request that couldn't reach the server: carry on offline.
  document.addEventListener("htmx:sendError", () => {
    net.online = false;
    if (state.meta.account) window.location.assign("/offline");
  });

  // Signing out (or deleting the account) forgets this device's copy first.
  document.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.dataset.cleared) return;
    const action = form.getAttribute("action") || "";
    const deleting = action === "/settings/account/delete";
    if (action !== "/auth/logout" && !deleting) return;
    if (deleting) {
      const confirm = form.querySelector("[name=confirm]");
      if (!confirm || confirm.value.trim() !== "delete") return;
    }
    ev.preventDefault();
    form.dataset.cleared = "1";
    clearAll().finally(() => form.submit());
  }, true);

  // --- Views over the state ------------------------------------------------------------------

  function tz() {
    return (state.meta.settings && state.meta.settings.tz) || "UTC";
  }

  function capMs() {
    const m = state.meta.settings ? Number(state.meta.settings.max_timer_min) : 600;
    return Math.min(Math.max(m || 600, 1), 7 * 24 * 60) * C.MS_PER_MIN;
  }

  function pomoConfig() {
    const s = state.meta.settings || {};
    return C.clamped({
      work_min: s.pomo_work_min, short_break_min: s.pomo_short_break_min,
      long_break_min: s.pomo_long_break_min, cycles_before_long: s.pomo_cycles_before_long,
    });
  }

  function taskInfo(id) {
    const t = state.tasks.find((x) => x.id === id);
    const p = t ? state.projects.find((x) => x.id === t.project_id) : null;
    return { title: t ? t.title : "A task", project: p ? p.name : "" };
  }

  function taskChoices(includeId) {
    const out = [];
    for (const t of state.tasks) {
      if (!t.startable && t.id !== includeId) continue;
      const p = state.projects.find((x) => x.id === t.project_id);
      if (!p) continue;
      out.push({ id: t.id, label: `${p.name} · ${t.title}` });
    }
    out.sort((a, b) => a.label.localeCompare(b.label));
    return out;
  }

  /** The session shown: one started on this device, else the server's (if still current). */
  function currentSession() {
    if (state.meta.local_session) return state.meta.local_session;
    const s = state.meta.session;
    if (!s) return null;
    // A stop or start queued since the snapshot ended it.
    if (state.ops.some((o) => o.kind === "start" || o.kind === "stop")) return null;
    return {
      local: false, id: s.id, kind: s.kind, task_id: s.task_id,
      config: C.clamped({ work_min: s.work_min, short_break_min: s.short_break_min, long_break_min: s.long_break_min, cycles_before_long: s.cycles_before_long }),
      state: { phase: s.phase, cycle: s.cycle, started_at: s.phase_started_at, ends_at: s.phase_ends_at },
      created_at: s.created_at,
    };
  }

  /** Where a server session is now (display only: the server moves it on itself). */
  function shownSessionState(sess, t) {
    if (sess.local) return sess.state;
    const a = sess.kind === "pomodoro"
      ? C.advancePomodoro(sess.config, sess.state, t, sess.created_at + capMs())
      : C.advanceCountdown(sess.state, t);
    return a.state;
  }

  // --- Alerts ---------------------------------------------------------------------------------

  function chime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.2, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.6);
      }
    } catch (_) {}
    try {
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    } catch (_) {}
  }

  function notify(title, body, tag) {
    chime();
    if (!("Notification" in window) || Notification.permission !== "granted" || !navigator.serviceWorker) return;
    navigator.serviceWorker.ready
      .then((reg) => reg.showNotification(title, { body, tag: tag || "ergane", renotify: true, data: { url: "/today" } }))
      .catch(() => {});
  }

  /** Moves the local session on (queues its ops, alerts on a fresh phase change). */
  let stepping = false;
  async function stepLocalSession() {
    const sess = state.meta.local_session;
    if (!sess || stepping) return;
    stepping = true;
    try {
      const r = C.stepSession(sess, now(), capMs(), C.newId);
      if (r.ops.length === 0 && r.session === sess) return;
      await queue(r.ops, { local_session: r.session });
      if (r.alert) notify(r.alert[0], r.alert[1], sess.id);
    } finally {
      stepping = false;
    }
  }

  // --- Alpine components ---------------------------------------------------------------------

  document.addEventListener("alpine:init", () => {
    // Every signed-in page: offline badge, changes waiting, refused changes.
    window.Alpine.data("syncStatus", () => ({
      tick: 0,
      init() {
        const bump = () => {
          this.tick += 1;
        };
        listeners.add(bump);
        this._bump = bump;
      },
      destroy() {
        listeners.delete(this._bump);
      },
      get pending() {
        return this.tick >= 0 ? state.ops.length : 0;
      },
      get errorCount() {
        return this.tick >= 0 ? (state.meta.errors || []).length : 0;
      },
      get offline() {
        return this.tick >= 0 && !net.online;
      },
      get hasErrors() {
        return this.errorCount > 0;
      },
      get visible() {
        return this.offline || this.pending > 0 || this.hasErrors;
      },
      get label() {
        const parts = [];
        if (this.pending) parts.push(`${this.pending} change${this.pending === 1 ? "" : "s"} waiting to sync`);
        if (this.hasErrors) parts.push(`${this.errorCount} refused`);
        return parts.join(" · ");
      },
    }));

    // /offline: the timer, today's entries and the entry form, all from IndexedDB.
    window.Alpine.data("offline", () => ({
      tick: 0,
      clockNow: Date.now(),
      startTask: "",
      mode: "timer",
      minutes: 30,
      formOpen: false,
      editing: null,
      fTask: "",
      fDate: "",
      fStart: "",
      fEnd: "",
      fNote: "",
      fError: "",
      handle: null,
      init() {
        const bump = () => {
          this.tick += 1;
          if (!this.startTask || !this.startable.some((t) => t.id === this.startTask)) {
            this.startTask = (this.startable[0] && this.startable[0].id) || "";
          }
        };
        listeners.add(bump);
        this._bump = bump;
        this.handle = setInterval(() => {
          this.clockNow = Date.now();
          stepLocalSession();
        }, 1000);
        if (net.loaded) bump();
      },
      destroy() {
        listeners.delete(this._bump);
        clearInterval(this.handle);
      },
      get t() {
        return this.clockNow + (Number(state.meta.skew) || 0) + this.tick * 0;
      },
      // Status
      get online() {
        return this.tick >= 0 && net.online;
      },
      get netLabel() {
        if (net.syncing) return "Syncing…";
        return this.online ? "Online" : "Offline";
      },
      get netClass() {
        return { on: this.online };
      },
      get signedOut() {
        return this.tick >= 0 && net.signedOut;
      },
      get noData() {
        return this.tick >= 0 && net.loaded && !state.meta.account && !net.signedOut;
      },
      get ready() {
        return this.tick >= 0 && !!state.meta.account;
      },
      get hasPending() {
        return this.tick >= 0 && state.ops.length > 0;
      },
      get pendingLabel() {
        const n = state.ops.length + this.tick * 0;
        return `${n} change${n === 1 ? "" : "s"} waiting to sync`;
      },
      get backOnline() {
        return this.online && !this.hasPending && !net.signedOut;
      },
      get errors() {
        return this.tick >= 0 ? state.meta.errors || [] : [];
      },
      get hasErrors() {
        return this.errors.length > 0;
      },
      syncNow() {
        window.ErganeOffline.sync();
      },
      discard(ev) {
        discardError(ev.currentTarget.dataset.op);
      },
      // Running timer / session
      get running() {
        return this.tick >= 0 ? state.entries.find((e) => e.ended_at == null) || null : null;
      },
      get session() {
        return this.tick >= 0 ? currentSession() : null;
      },
      get hasRunning() {
        return !!(this.running || this.session);
      },
      get runningTask() {
        const s = this.session;
        const r = this.running;
        return taskInfo(s ? s.task_id : r ? r.task_id : "");
      },
      get runningTitle() {
        return this.runningTask.title;
      },
      get runningProject() {
        return this.runningTask.project;
      },
      get sessionState() {
        const s = this.session;
        return s ? shownSessionState(s, this.t) : null;
      },
      get runningCaption() {
        const s = this.session;
        const r = this.resumable;
        if (r) {
          const zone = tz();
          const day = C.localDate(zone, this.t);
          let ms = 0;
          for (const e of state.entries) {
            if (e.task_id === r.task_id && C.localDate(zone, e.started_at) === day) ms += Math.max(0, e.ended_at - e.started_at);
          }
          return `${taskInfo(r.task_id).project} · today ${C.formatDuration(ms)}`;
        }
        if (!s) return this.runningProject;
        const st = this.sessionState;
        const label = C.phaseLabel(s.kind, st.phase);
        return s.kind === "pomodoro" && st.phase === "work" ? `${label} · cycle ${st.cycle}` : label;
      },
      get clock() {
        const s = this.session;
        if (s) return C.formatLeft(this.sessionState.ends_at - this.t);
        const r = this.running;
        return r ? C.formatElapsed(this.t - r.started_at) : "";
      },
      get clockClass() {
        const r = this.running;
        return { warn: !this.session && !!r && this.t - r.started_at > capMs() };
      },
      get canPause() {
        return !!this.running && !this.session;
      },
      /** The entry stopped last today (≤ 12 h ago) while nothing runs: the dock's Resume row. */
      get resumable() {
        if (this.tick < 0 || this.hasRunning) return null;
        const zone = tz();
        const t = this.t;
        const day = C.localDate(zone, t);
        let last = null;
        for (const e of state.entries) {
          if (e.ended_at == null || e.ended_at < t - RESUME_MS || C.localDate(zone, e.started_at) !== day) continue;
          if (!last || e.ended_at > last.ended_at) last = e;
        }
        return last && state.tasks.some((x) => x.id === last.task_id && x.startable) ? last : null;
      },
      get hasResume() {
        return !!this.resumable;
      },
      get hasDock() {
        return this.hasRunning || this.hasResume;
      },
      get dockTitle() {
        const r = this.resumable;
        return r ? taskInfo(r.task_id).title : this.runningTitle;
      },
      async resume() {
        const r = this.resumable;
        if (!r) return;
        await queue([{ kind: "start", entry_id: C.newId(), task_id: r.task_id, started_at: now(), source: "timer" }], { local_session: null, session: null });
      },
      get canSkip() {
        const s = this.session;
        return !!s && s.local && (s.state.phase === "short_break" || s.state.phase === "long_break");
      },
      async stop() {
        const t = now();
        const s = this.session;
        const r = this.running;
        const fields = { kind: "stop", ended_at: t };
        // A session from the server ends whatever runs; otherwise stop the running entry.
        if (r && !(s && !s.local)) fields.entry_id = r.id;
        await queue([fields], { local_session: null, session: null });
      },
      async skipBreak() {
        const r = C.skipBreak(state.meta.local_session, now(), C.newId);
        await queue(r.ops, { local_session: r.session });
      },
      // Starting
      get startable() {
        return this.tick >= 0 ? taskChoices(null) : [];
      },
      get hasTasks() {
        return this.startable.length > 0;
      },
      get noTasks() {
        return this.ready && !this.hasTasks;
      },
      get isCountdown() {
        return this.mode === "countdown";
      },
      async start() {
        const task = this.startTask;
        if (!state.tasks.some((x) => x.id === task)) return;
        const t = now();
        if (this.mode === "timer") {
          await queue([{ kind: "start", entry_id: C.newId(), task_id: task, started_at: t, source: "timer" }], { local_session: null, session: null });
          return;
        }
        const sess = C.startSession(this.mode, task, pomoConfig(), Number(this.minutes) || 30, t, C.newId);
        sess.task_title = taskInfo(task).title;
        await queue([{ kind: "start", entry_id: sess.entry_id, task_id: task, started_at: t, source: this.mode }], { local_session: sess, session: null });
        if ("Notification" in window && Notification.permission === "default") {
          Notification.requestPermission().catch(() => {});
        }
      },
      // Today
      get today() {
        const zone = tz();
        const day = C.localDate(zone, this.t);
        const pendingIds = new Set(state.ops.map((o) => o.entry_id).filter(Boolean));
        return state.entries
          .filter((e) => C.localDate(zone, e.started_at) === day)
          .sort((a, b) => b.started_at - a.started_at)
          .map((e) => {
            const info = taskInfo(e.task_id);
            const end = e.ended_at == null ? this.t : e.ended_at;
            return {
              id: e.id,
              title: info.title,
              project: info.project,
              span: `${C.localClock(zone, e.started_at)}–${e.ended_at == null ? "now" : C.localClock(zone, e.ended_at)}`,
              duration: C.formatDuration(end - e.started_at),
              running: e.ended_at == null,
              pending: pendingIds.has(e.id),
              note: e.note || "",
            };
          });
      },
      get noToday() {
        return this.today.length === 0;
      },
      get hasToday() {
        return this.today.length > 0;
      },
      get todayTotal() {
        const zone = tz();
        const day = C.localDate(zone, this.t);
        let ms = 0;
        for (const e of state.entries) {
          if (C.localDate(zone, e.started_at) !== day) continue;
          ms += Math.max(0, (e.ended_at == null ? this.t : e.ended_at) - e.started_at);
        }
        return C.formatDuration(ms);
      },
      // Entry form
      get formTitle() {
        return this.editing ? "Edit entry" : "Add entry";
      },
      get formTasks() {
        return this.tick >= 0 ? taskChoices(this.fTask) : [];
      },
      get endLabel() {
        const e = this.editing && state.entries.find((x) => x.id === this.editing);
        return e && e.ended_at == null ? "End (blank keeps it running)" : "End";
      },
      openAdd() {
        this.editing = null;
        this.fTask = this.startTask || (this.startable[0] && this.startable[0].id) || "";
        this.fDate = C.localDate(tz(), now());
        this.fStart = "";
        this.fEnd = "";
        this.fNote = "";
        this.fError = "";
        this.formOpen = true;
      },
      openEdit(ev) {
        const e = state.entries.find((x) => x.id === ev.currentTarget.dataset.id);
        if (!e) return;
        const zone = tz();
        this.editing = e.id;
        this.fTask = e.task_id;
        this.fDate = C.localDate(zone, e.started_at);
        this.fStart = C.localClock(zone, e.started_at);
        this.fEnd = e.ended_at == null ? "" : C.localClock(zone, e.ended_at);
        this.fNote = e.note || "";
        this.fError = "";
        this.formOpen = true;
      },
      closeForm() {
        this.formOpen = false;
        this.editing = null;
      },
      async save() {
        if (!state.tasks.some((x) => x.id === this.fTask)) {
          this.fError = "Pick a task.";
          return;
        }
        const existing = this.editing && state.entries.find((x) => x.id === this.editing);
        const running = !!existing && existing.ended_at == null;
        const times = C.formTimes(tz(), this.fDate, this.fStart, this.fEnd, running, now());
        if (times.error) {
          this.fError = times.error;
          return;
        }
        if (this.fNote.length > 4000) {
          this.fError = "That note is too long.";
          return;
        }
        const fields = {
          kind: existing ? "update_entry" : "create_entry",
          entry_id: existing ? existing.id : C.newId(),
          task_id: this.fTask,
          started_at: times.started_at,
          ended_at: times.ended_at,
          note: this.fNote.trim(),
          source: existing ? null : "manual",
        };
        await queue([fields]);
        this.closeForm();
      },
      async remove(ev) {
        const id = ev.currentTarget.dataset.id;
        if (!state.entries.some((x) => x.id === id)) return;
        const r = this.running;
        const extra = r && r.id === id ? { local_session: null } : undefined;
        await queue([{ kind: "delete_entry", entry_id: id }], extra);
      },
    }));
  });
})();
