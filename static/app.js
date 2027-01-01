// Ergane client glue. Loaded on every page (CSP: same-origin scripts only, no inline code).

// Send the browser's time zone with the login link; the server uses it once, when it creates
// the account.
document.addEventListener("DOMContentLoaded", () => {
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (_) {}
  if (!tz) return;
  for (const a of document.querySelectorAll("a[data-login]")) {
    a.href = "/auth/google?tz=" + encodeURIComponent(tz);
  }
});

// Settings: "Detect" fills the time zone select with the browser's zone (adding it if missing).
document.addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-detect-tz]");
  if (!btn) return;
  const select = document.getElementById(btn.dataset.detectTz);
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (_) {}
  if (!select || !tz) return;
  if (![...select.options].some((o) => o.value === tz)) {
    select.add(new Option(tz, tz), 0);
  }
  select.value = tz;
});

// Report filters: editing a date switches the range to Custom. Capture phase, so the select is
// set before htmx (listening on the form) reads the values.
document.addEventListener(
  "change",
  (ev) => {
    const input = ev.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "date") return;
    const form = input.closest("form[data-range-filter]");
    if (!form) return;
    const select = form.querySelector("select[name=range]");
    if (select) select.value = "custom";
  },
  true,
);

// Service worker (offline shell + push). Root scope via /sw.js. Registered from signed-in pages
// and /offline. A new version (every deploy) waits; the page offers to reload into it.
function offerUpdate(worker) {
  if (document.getElementById("update-banner")) return;
  const bar = document.createElement("div");
  bar.id = "update-banner";
  bar.className = "banner";
  bar.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = "Update available";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn primary sm";
  btn.textContent = "Reload";
  btn.addEventListener("click", () => {
    btn.disabled = true;
    worker.postMessage({ type: "SKIP_WAITING" });
  });
  bar.append(text, btn);
  document.body.append(bar);
}

// Refusals (a cap reached, too many changes at once) answer htmx with an empty error and the
// reason in X-Ergane-Error; htmx doesn't swap error responses, so show the reason here.
function showNotice(message) {
  let bar = document.getElementById("notice-banner");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "notice-banner";
    bar.className = "banner";
    bar.setAttribute("role", "alert");
    const text = document.createElement("span");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn sm";
    btn.textContent = "OK";
    btn.addEventListener("click", () => bar.remove());
    bar.append(text, btn);
    document.body.append(bar);
  }
  bar.querySelector("span").textContent = message;
}

document.addEventListener("htmx:responseError", (ev) => {
  const xhr = ev.detail && ev.detail.xhr;
  if (!xhr) return;
  const reason = xhr.getResponseHeader("X-Ergane-Error");
  if (reason) showNotice(reason);
  else if (xhr.status === 413) showNotice("That's too much to send at once.");
  else if (xhr.status === 429) showNotice("Too many changes in a short time. Wait a few seconds and try again.");
});

function watchForUpdates(reg) {
  if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
  reg.addEventListener("updatefound", () => {
    const w = reg.installing;
    if (!w) return;
    w.addEventListener("statechange", () => {
      // Installed while another version controls the page: an update, not the first install.
      if (w.state === "installed" && navigator.serviceWorker.controller) offerUpdate(w);
    });
  });
}

if ("serviceWorker" in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading || !document.getElementById("update-banner")) return;
    reloading = true;
    window.location.reload();
  });
  document.addEventListener("DOMContentLoaded", () => {
    const signedIn = document.body && document.body.hasAttribute("hx-headers");
    if (!signedIn && !document.querySelector("main.offline")) return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        watchForUpdates(reg);
        // Long-lived installed apps: look for a new version when they come back to the front.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}

function csrfToken() {
  try {
    return JSON.parse(document.body.getAttribute("hx-headers") || "{}")["X-CSRF-Token"] || "";
  } catch (_) {
    return "";
  }
}

function b64urlToBytes(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function postJson(url, body) {
  return fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken() },
    body: JSON.stringify(body),
  });
}

// A short beep and a buzz when a phase ends while the page is open.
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

// Motion (Phase 10). Children of [data-stagger] enter one after another: --i from data-i, else
// their index (CSS caps the delay at 10). [data-vt] gets a per-item view-transition-name so a
// reorder morphs each item to its new slot. [data-flow-from] (a swapped-in number) rolls from
// the old value to its text. CSSOM writes only: CSP blocks style attributes, not this.
function motion(scope) {
  if (!scope || !scope.querySelectorAll) return;
  const all = (sel) => (scope.matches && scope.matches(sel) ? [scope] : []).concat(Array.from(scope.querySelectorAll(sel)));
  for (const list of all("[data-stagger]")) {
    Array.from(list.children).forEach((c, i) => c.style.setProperty("--i", String(Math.min(Number(c.dataset.i) || i, 10))));
  }
  for (const el of all("[data-vt]")) {
    el.style.viewTransitionName = "b-" + el.dataset.vt.replace(/[^A-Za-z0-9_-]/g, "");
  }
  if (window.erganeFlow) {
    for (const el of all("[data-flow-from]")) {
      window.erganeFlow.rollFrom(el, el.dataset.flowFrom);
      delete el.dataset.flowFrom;
    }
  }
}
document.addEventListener("DOMContentLoaded", () => motion(document.body));
document.addEventListener("htmx:load", (ev) => {
  if (ev.target !== document.body) motion(ev.target);
});

// Alpine components (CSP build: no inline expressions beyond property access and method names).
document.addEventListener("alpine:init", () => {
  // x-flow="prop": the element shows prop through erganeFlow (digits roll); x-flow.text="prop"
  // crossfades labels. Replaces x-text on clocks.
  window.Alpine.directive("flow", (el, { expression, modifiers }, { evaluateLater, effect }) => {
    const get = evaluateLater(expression);
    const words = modifiers.includes("text");
    effect(() =>
      get((v) => {
        if (!window.erganeFlow) el.textContent = v;
        else if (words) window.erganeFlow.text(el, v);
        else window.erganeFlow.set(el, v);
      }),
    );
  });

  // Typing a rate different from the saved one reveals "apply to which entries" (retro rates).
  const rateTracking = {
    rateBefore: "",
    rateDirty: false,
    rateInput(ev) {
      this.rateDirty = ev.target.value.trim() !== this.rateBefore.trim();
    },
  };

  // Project form: show the rate or the price field for the chosen billing.
  window.Alpine.data("projectForm", () => ({
    ...rateTracking,
    billing: "hourly",
    init() {
      this.billing = this.$el.dataset.billing === "fixed" ? "fixed" : "hourly";
      this.rateBefore = this.$el.dataset.rate || "";
    },
    get hourly() {
      return this.billing === "hourly";
    },
    get fixed() {
      return this.billing === "fixed";
    },
    get rateChanged() {
      return this.rateDirty && this.hourly;
    },
    pick(ev) {
      this.billing = ev.target.value;
    },
  }));

  // Task edit: the rate override field.
  window.Alpine.data("rateChange", () => ({
    ...rateTracking,
    init() {
      this.rateBefore = this.$el.dataset.rate || "";
    },
    get rateChanged() {
      return this.rateDirty;
    },
  }));

  // Running timer. Elapsed time comes from the start timestamp, so it stays right after sleep or
  // a background tab; the server clock sent with the page corrects this device's clock.
  window.Alpine.data("timer", () => ({
    started: 0,
    cap: 0,
    skew: 0,
    now: Date.now(),
    handle: null,
    init() {
      const d = this.$el.dataset;
      this.started = Number(d.started) || 0;
      this.cap = Number(d.cap) || 0;
      const serverNow = Number(d.now) || Date.now();
      this.skew = serverNow - Date.now();
      this.tick();
      this.handle = setInterval(() => this.tick(), 1000);
    },
    destroy() {
      clearInterval(this.handle);
    },
    tick() {
      this.now = Date.now() + this.skew;
    },
    get ms() {
      return Math.max(0, this.now - this.started);
    },
    get over() {
      return this.cap > 0 && this.ms > this.cap;
    },
    get label() {
      const s = Math.floor(this.ms / 1000);
      if (this.over) return "Running " + Math.floor(s / 3600) + "h — forgot to stop?";
      const pad = (n) => String(n).padStart(2, "0");
      return Math.floor(s / 3600) + ":" + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60);
    },
    get cls() {
      return { warn: this.over };
    },
  }));

  // /track start form: the countdown length shows only for countdowns.
  window.Alpine.data("startMode", () => ({
    mode: "timer",
    pick(ev) {
      this.mode = ev.target.value;
    },
    get countdown() {
      return this.mode === "countdown";
    },
  }));

  // Pomodoro/countdown phase: time left. At zero it alerts in the page (sound, vibration and,
  // with permission, a notification tagged with the session so the push replaces it), then asks
  // the bar to refresh once the scheduler (5 s tick) has moved the session on.
  window.Alpine.data("countdown", () => ({
    ends: 0,
    skew: 0,
    now: Date.now(),
    handle: null,
    fired: false,
    init() {
      const d = this.$el.dataset;
      this.ends = Number(d.ends) || 0;
      const serverNow = Number(d.now) || Date.now();
      this.skew = serverNow - Date.now();
      // Already over when rendered: just wait for the scheduler, don't alert again.
      this.fired = this.ends <= serverNow;
      if (this.fired) this.refreshSoon(4000);
      this.tick();
      this.handle = setInterval(() => this.tick(), 1000);
    },
    destroy() {
      clearInterval(this.handle);
    },
    tick() {
      this.now = Date.now() + this.skew;
      if (!this.fired && this.now >= this.ends) {
        this.fired = true;
        this.alert();
        this.refreshSoon(6000);
      }
    },
    refreshSoon(ms) {
      setTimeout(() => {
        if (window.htmx) window.htmx.trigger(document.body, "timer-changed");
      }, ms);
    },
    alert() {
      chime();
      const d = this.$el.dataset;
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      const opts = { body: d.body || "", tag: d.session || "ergane", renotify: true, data: { url: "/track" } };
      if (navigator.serviceWorker) {
        navigator.serviceWorker.ready.then((reg) => reg.showNotification(d.title || "Ergane", opts)).catch(() => {});
      }
    },
    get label() {
      const s = Math.max(0, Math.ceil((this.ends - this.now) / 1000));
      const pad = (n) => String(n).padStart(2, "0");
      const h = Math.floor(s / 3600);
      const m = Math.floor(s / 60) % 60;
      return (h > 0 ? h + ":" + pad(m) : String(m)) + ":" + pad(s % 60);
    },
  }));

  // Settings: subscribe this device to push. Permission must be asked from a click.
  window.Alpine.data("pushSetup", () => ({
    status: "",
    supported: false,
    subscribed: false,
    permission: "default",
    async init() {
      this.supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!this.supported) {
        this.status = /iPhone|iPad/.test(navigator.userAgent)
          ? "Add Ergane to the Home Screen and open it from there to turn on notifications."
          : "This browser can't receive push notifications.";
        return;
      }
      this.permission = Notification.permission;
      try {
        const reg = await navigator.serviceWorker.ready;
        this.subscribed = !!(await reg.pushManager.getSubscription());
      } catch (_) {}
      this.describe();
    },
    describe() {
      if (this.permission === "denied") this.status = "Notifications are blocked for this site in the browser settings.";
      else if (this.subscribed) this.status = "This device gets notifications.";
      else this.status = "This device doesn't get notifications yet.";
    },
    get canEnable() {
      return this.supported && !this.subscribed && this.permission !== "denied";
    },
    async enable() {
      try {
        this.permission = await Notification.requestPermission();
        if (this.permission !== "granted") return this.describe();
        const keyRes = await fetch("/push/vapid-key", { credentials: "same-origin" });
        if (!keyRes.ok) throw new Error("no key");
        const { key } = await keyRes.json();
        const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) });
        }
        const res = await postJson("/push/subscribe", sub.toJSON());
        if (!res.ok) throw new Error("subscribe " + res.status);
        this.subscribed = true;
        this.describe();
        if (window.htmx) window.htmx.trigger(document.body, "push-changed");
      } catch (_) {
        this.status = "Couldn't turn on notifications. Try again.";
      }
    },
    async disable() {
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await postJson("/push/unsubscribe", { endpoint: sub.endpoint });
          await sub.unsubscribe();
        }
        this.subscribed = false;
        this.describe();
        if (window.htmx) window.htmx.trigger(document.body, "push-changed");
      } catch (_) {
        this.status = "Couldn't turn off notifications. Try again.";
      }
    },
  }));

  // Undo toast: goes away after a while.
  window.Alpine.data("toast", () => ({
    init() {
      setTimeout(() => this.$el.remove(), 10000);
    },
  }));
});
