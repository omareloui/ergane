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
  // Project form: show the rate or the price field for the chosen billing.
  window.Alpine.data("projectForm", () => ({
    billing: "hourly",
    init() {
      this.billing = this.$el.dataset.billing === "fixed" ? "fixed" : "hourly";
    },
    get hourly() {
      return this.billing === "hourly";
    },
    get fixed() {
      return this.billing === "fixed";
    },
    pick(ev) {
      this.billing = ev.target.value;
    },
  }));
});
