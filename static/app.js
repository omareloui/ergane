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

// Alpine components (CSP build: no inline expressions beyond property access and method names).
document.addEventListener("alpine:init", () => {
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

  // Undo toast: goes away after a while.
  window.Alpine.data("toast", () => ({
    init() {
      setTimeout(() => this.$el.remove(), 10000);
    },
  }));
});
