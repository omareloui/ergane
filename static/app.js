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

// Custom select: every <select> (not [multiple], not [data-native]) gets a button + a listbox
// popover that match the UI. The native select stays in the form (hidden) and keeps the value, so
// forms, htmx (hx-trigger=change, hx-include) and Alpine x-model work unchanged: a pick sets
// select.value and fires input + change. Search shows with [data-search] or over 8 options
// ([data-search=off] never). The popover sits in the nearest <dialog> (a modal makes everything
// else inert) or <body> (never inside a <label>, whose clicks would reach the button), in the top
// layer, positioned by CSSOM under its button. Options are rebuilt on open (Alpine x-for fills
// some late); the button label follows the select (change, mutations, form reset).
const erganeSelect = (() => {
  const SEARCH_MIN = 9;
  let seq = 0;
  const chevron = () => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "ic");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "/static/icons/sprite.svg#i-chevron-down");
    svg.append(use);
    return svg;
  };
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

  function enhance(select) {
    if (select._csel || select.multiple || select.hasAttribute("data-native") || select.closest("[data-native]")) return;
    const id = "csel-" + ++seq;
    const wrap = document.createElement("div");
    wrap.className = ("csel " + select.className).trim();
    select.className = "";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "csel-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", id);
    const label = document.createElement("span");
    label.className = "trunc grow";
    btn.append(label, chevron());
    const named = select.getAttribute("aria-label");
    if (named) btn.setAttribute("aria-label", named);
    select.replaceWith(wrap);
    wrap.append(btn, select);
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    select.classList.add("csel-native");

    const pop = document.createElement("div");
    pop.id = id;
    pop.className = "csel-pop";
    pop.popover = "auto";
    const q = document.createElement("input");
    q.type = "search";
    q.className = "csel-q";
    q.placeholder = "Search…";
    q.setAttribute("aria-label", "Search " + (named || "options"));
    q.autocomplete = "off";
    const list = document.createElement("div");
    list.className = "csel-list";
    list.setAttribute("role", "listbox");
    list.tabIndex = -1;
    if (named) list.setAttribute("aria-label", named);
    pop.append(q, list);
    (select.closest("dialog") || document.body).append(pop);

    const s = { select, wrap, btn, label, pop, q, list, items: [], active: -1 };
    select._csel = s;
    sync(s);
    // Script writes (Alpine x-model, the Detect button) fire no event: follow them too.
    for (const prop of ["value", "selectedIndex"]) {
      const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
      Object.defineProperty(select, prop, {
        configurable: true,
        get() {
          return d.get.call(this);
        },
        set(v) {
          d.set.call(this, v);
          sync(s);
        },
      });
    }

    // The button is the popover's invoker: it toggles it, and light dismiss leaves it alone.
    btn.popoverTargetElement = pop;
    pop.addEventListener("beforetoggle", (ev) => {
      if (ev.newState !== "open") return;
      if (select.disabled) return ev.preventDefault();
      build(s);
      place(s);
    });
    btn.addEventListener("keydown", (ev) => onButtonKey(s, ev));
    q.addEventListener("input", () => filter(s));
    pop.addEventListener("keydown", (ev) => onListKey(s, ev));
    list.addEventListener("click", (ev) => {
      const o = ev.target.closest("[role=option]");
      if (o && o.getAttribute("aria-disabled") !== "true") choose(s, Number(o.dataset.i), true);
    });
    list.addEventListener("pointermove", (ev) => {
      const o = ev.target.closest("[role=option]");
      if (o && !o.hidden) setActive(s, s.items.indexOf(o), false);
    });
    pop.addEventListener("toggle", (ev) => {
      const on = ev.newState === "open";
      btn.setAttribute("aria-expanded", on ? "true" : "false");
      wrap.classList.toggle("open", on);
      if (on) {
        place(s);
        setActive(s, select.selectedIndex, true);
        (q.hidden ? list : q).focus({ preventScroll: true });
        window.addEventListener("resize", s.place);
        window.addEventListener("scroll", s.onScroll, true);
      } else {
        window.removeEventListener("resize", s.place);
        window.removeEventListener("scroll", s.onScroll, true);
      }
    });
    s.place = () => place(s);
    s.onScroll = (ev) => {
      if (!pop.contains(ev.target)) place(s);
    };
    select.addEventListener("change", () => sync(s));
    const form = select.form;
    if (form) form.addEventListener("reset", () => setTimeout(() => sync(s)));
    new MutationObserver(() => sync(s)).observe(select, { childList: true, subtree: true, attributes: true, characterData: true });
  }

  // Button label + disabled state from the native select.
  function sync(s) {
    const o = s.select.selectedOptions[0];
    s.label.textContent = o ? o.textContent.trim() : "";
    s.btn.disabled = s.select.disabled;
    s.wrap.classList.toggle("empty", !o || o.value === "");
  }

  function build(s) {
    const opts = Array.from(s.select.options);
    s.items = opts.map((o, i) => {
      const el = document.createElement("div");
      el.setAttribute("role", "option");
      el.id = s.pop.id + "-" + i;
      el.className = "csel-opt";
      el.dataset.i = String(i);
      el.dataset.q = norm(o.textContent || "");
      el.textContent = o.textContent.trim() || " ";
      el.setAttribute("aria-selected", o.selected ? "true" : "false");
      if (o.disabled) el.setAttribute("aria-disabled", "true");
      if (o.value === "") el.classList.add("fg-2");
      return el;
    });
    s.list.replaceChildren(...s.items);
    const mode = s.select.dataset.search;
    s.q.hidden = mode === "off" || (mode === undefined && opts.length < SEARCH_MIN);
    s.q.value = "";
  }

  function open(s) {
    if (!s.pop.matches(":popover-open")) s.pop.showPopover();
  }

  // Under the button (above it when there's more room there), as wide as it, kept on screen.
  function place(s) {
    const r = s.btn.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = document.documentElement.clientWidth;
    const below = vh - r.bottom - 8;
    const above = r.top - 8;
    const up = below < 240 && above > below;
    const room = Math.max(120, Math.min(360, up ? above : below));
    const w = Math.min(Math.max(r.width, 200), vw - 16);
    const st = s.pop.style;
    st.setProperty("--csel-max", room - 4 + "px");
    st.width = w + "px";
    st.left = Math.max(8, Math.min(r.left, vw - w - 8)) + "px";
    if (up) {
      st.top = "auto";
      st.bottom = vh - r.top + 4 + "px";
    } else {
      st.bottom = "auto";
      st.top = r.bottom + 4 + "px";
    }
    s.pop.classList.toggle("up", up);
  }

  function visible(s) {
    return s.items.filter((el) => !el.hidden && el.getAttribute("aria-disabled") !== "true");
  }

  function setActive(s, i, scroll) {
    const prev = s.items[s.active];
    if (prev) prev.classList.remove("active");
    s.active = i;
    const el = s.items[i];
    if (!el) {
      s.list.removeAttribute("aria-activedescendant");
      s.q.removeAttribute("aria-activedescendant");
      return;
    }
    el.classList.add("active");
    s.list.setAttribute("aria-activedescendant", el.id);
    s.q.setAttribute("aria-activedescendant", el.id);
    if (scroll) el.scrollIntoView({ block: "nearest" });
  }

  function move(s, step) {
    const vis = visible(s);
    if (!vis.length) return;
    const at = vis.indexOf(s.items[s.active]);
    const next = at < 0 ? (step > 0 ? 0 : vis.length - 1) : Math.max(0, Math.min(vis.length - 1, at + step));
    setActive(s, s.items.indexOf(vis[next]), true);
  }

  function filter(s) {
    const q = norm(s.q.value.trim());
    for (const el of s.items) el.hidden = q !== "" && !el.dataset.q.includes(q);
    const cur = s.items[s.active];
    if (!cur || cur.hidden) {
      const first = visible(s)[0];
      setActive(s, first ? s.items.indexOf(first) : -1, true);
    }
  }

  function choose(s, i, close) {
    const sel = s.select;
    const o = sel.options[i];
    if (!o || o.disabled) return;
    const changed = sel.selectedIndex !== i;
    sel.selectedIndex = i;
    sync(s);
    if (close) {
      s.pop.hidePopover();
      s.btn.focus({ preventScroll: true });
    }
    if (changed) {
      sel.dispatchEvent(new Event("input", { bubbles: true }));
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  // Closed: arrows/Enter/Space open it; letters jump to the next match (like the native one).
  let typed = "";
  let typedAt = 0;
  function onButtonKey(s, ev) {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      open(s);
    } else if (ev.key.length === 1) {
      const now = Date.now();
      typed = now - typedAt > 700 ? ev.key : typed + ev.key;
      typedAt = now;
      const opts = Array.from(s.select.options);
      const start = typed.length === 1 ? s.select.selectedIndex + 1 : s.select.selectedIndex;
      const q = norm(typed);
      for (let k = 0; k < opts.length; k++) {
        const i = (start + k) % opts.length;
        if (!opts[i].disabled && norm(opts[i].textContent.trim()).startsWith(q)) {
          choose(s, i, false);
          break;
        }
      }
    }
  }

  function onListKey(s, ev) {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      move(s, ev.key === "ArrowDown" ? 1 : -1);
    } else if (ev.key === "Home" || ev.key === "End") {
      if (ev.target === s.q) return;
      ev.preventDefault();
      const vis = visible(s);
      const el = ev.key === "Home" ? vis[0] : vis[vis.length - 1];
      if (el) setActive(s, s.items.indexOf(el), true);
    } else if (ev.key === "PageDown" || ev.key === "PageUp") {
      ev.preventDefault();
      move(s, ev.key === "PageDown" ? 8 : -8);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (s.active >= 0 && !s.items[s.active].hidden) choose(s, s.active, true);
    } else if (ev.key === "Tab") {
      s.pop.hidePopover();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation(); // not the sheet's dialog too
      s.pop.hidePopover();
      s.btn.focus({ preventScroll: true });
    } else if (ev.target === s.list && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !s.q.hidden) {
      s.q.focus();
    }
  }

  function scan(scope) {
    if (!scope || !scope.querySelectorAll) return;
    if (scope.matches && scope.matches("select")) enhance(scope);
    for (const sel of scope.querySelectorAll("select")) enhance(sel);
  }
  // Popovers of selects that left the page (htmx swapped their form out) go too.
  function prune() {
    for (const pop of document.querySelectorAll(".csel-pop:not([data-menu])")) {
      const btn = document.querySelector('[aria-controls="' + pop.id + '"]');
      if (!btn) pop.remove();
    }
  }
  return { scan, prune, sync: (sel) => sel && sel._csel && sync(sel._csel) };
})();
document.addEventListener("DOMContentLoaded", () => erganeSelect.scan(document.body));
document.addEventListener("htmx:load", (ev) => erganeSelect.scan(ev.target));
document.addEventListener("htmx:afterSettle", () => erganeSelect.prune());

// Overflow menus ([data-menu] popovers, opened by their popovertarget button): under the button,
// right-aligned (above it near the bottom of the screen); a pick or a scroll closes them.
document.addEventListener(
  "beforetoggle",
  (ev) => {
    const pop = ev.target;
    if (ev.newState !== "open" || !pop.matches || !pop.matches("[data-menu]")) return;
    const btn = document.querySelector('[popovertarget="' + pop.id + '"]');
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = document.documentElement.clientWidth;
    const up = vh - r.bottom < 140 && r.top > vh - r.bottom;
    const st = pop.style;
    st.minWidth = "10rem";
    st.left = "auto";
    st.right = Math.max(8, vw - r.right) + "px";
    st.top = up ? "auto" : r.bottom + 4 + "px";
    st.bottom = up ? vh - r.top + 4 + "px" : "auto";
    pop.classList.toggle("up", up);
  },
  true,
);
document.addEventListener("click", (ev) => {
  const item = ev.target.closest && ev.target.closest("[data-menu] .csel-opt");
  if (item) item.closest("[data-menu]").hidePopover();
});
window.addEventListener(
  "scroll",
  () => {
    for (const m of document.querySelectorAll("[data-menu]:popover-open")) m.hidePopover();
  },
  { passive: true, capture: true },
);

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

// Settings: a theme pick applies at once (htmx saves it in the background, POST /settings/theme).
// Mirrors layout.blood: <html data-theme> plus the browser chrome color(s).
document.addEventListener("change", (ev) => {
  const input = ev.target;
  if (!(input instanceof HTMLInputElement) || input.name !== "theme" || !input.checked) return;
  const theme = input.value === "dark" || input.value === "light" ? input.value : "system";
  document.documentElement.dataset.theme = theme;
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.remove();
  const colors = theme === "system" ? [["#f6f6f8", "light"], ["#0b0b0f", "dark"]] : [[theme === "light" ? "#f6f6f8" : "#0b0b0f", ""]];
  for (const [content, scheme] of colors) {
    const m = document.createElement("meta");
    m.name = "theme-color";
    m.content = content;
    if (scheme) m.media = "(prefers-color-scheme: " + scheme + ")";
    document.head.append(m);
  }
});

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

// /today: every htmx request says when the page's timeline was laid out (#tl-at), so a write
// answers with the blocks that moved since, not only the ones it changed.
document.addEventListener("htmx:configRequest", (ev) => {
  const at = document.getElementById("tl-at");
  if (at && at.dataset.at && ev.detail && ev.detail.headers) ev.detail.headers["X-Ergane-Plan-At"] = at.dataset.at;
});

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
  // Fallback controls for pages without JS (a range's Show button).
  for (const el of all("[data-nojs]")) el.remove();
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
  // /today blocks: height from their length in minutes; a block just checked off gets
  // [data-done] once more after the refresh, so its strike and desaturate play on the new node.
  for (const el of all("[data-dur]")) el.style.setProperty("--dur", String(Number(el.dataset.dur) || 0));
  for (const el of all("[data-id]")) {
    if (justDone.delete(el.dataset.id)) el.dataset.done = "";
  }
  for (const el of all("details[data-open-key]")) {
    if (openBlocks.has(el.dataset.openKey)) el.open = true;
  }
  if (tilesOn && all(".tiles .card").length) {
    tileWatch();
    for (const el of all(".tiles .card")) tileObserver.observe(el);
  }
}
// Dashboard tiles where CSS can't drive them from scroll (no animation-timeline: view(), e.g.
// Firefox, older Safari): [data-tile] is "below" (hidden, reveals when scrolled to), "in", or
// "above" (stacked away). A tile already on screen at first sight starts "in" and never flashes.
// The observed area excludes what the sticky topbar and the fixed tab bar/dock cover, so the
// reveal plays where it can be seen; it's rebuilt when that changes (dock shown/hidden, resize).
const tilesOn =
  "IntersectionObserver" in window &&
  !(window.CSS && CSS.supports && CSS.supports("animation-timeline", "view()")) &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches;
let tileObserver = null;
let tileMargin = "";
function tileInsets() {
  let top = 0;
  const bar = document.querySelector(".topbar");
  if (bar && getComputedStyle(bar).position === "sticky") top = Math.max(0, bar.getBoundingClientRect().bottom);
  let edge = window.innerHeight;
  for (const el of document.querySelectorAll(".tabbar, .dock")) {
    const r = el.getBoundingClientRect();
    if (r.height && getComputedStyle(el).position === "fixed") edge = Math.min(edge, r.top);
  }
  return `-${Math.round(top)}px 0px -${Math.round(window.innerHeight - edge)}px 0px`;
}
function tileWatch() {
  const m = tileInsets();
  if (tileObserver && m === tileMargin) return;
  const old = tileObserver;
  tileMargin = m;
  tileObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.target.isConnected) {
          tileObserver.unobserve(e.target);
          continue;
        }
        const root = e.rootBounds;
        const above = root ? e.boundingClientRect.top < root.top : e.boundingClientRect.top < 0;
        e.target.dataset.tile = e.isIntersecting ? "in" : above ? "above" : "below";
      }
    },
    { rootMargin: m, threshold: 0.1 },
  );
  if (old) {
    old.disconnect();
    for (const el of document.querySelectorAll(".tiles .card")) tileObserver.observe(el);
  }
}
if (tilesOn) {
  let t = 0;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => document.querySelector(".tiles") && tileWatch(), 150);
  });
}
const justDone = new Set();
const openBlocks = new Set();
document.addEventListener("DOMContentLoaded", () => motion(document.body));
document.addEventListener("htmx:load", (ev) => {
  if (ev.target === document.body) return;
  // The timeline re-renders on every change: only the first paint staggers in.
  for (const el of ev.target.querySelectorAll ? ev.target.querySelectorAll("[data-stagger]") : []) {
    if (el.closest("#timeline")) el.removeAttribute("data-stagger");
  }
  motion(ev.target);
});
// Keep expanded blocks open across refreshes.
document.addEventListener("htmx:beforeSwap", (ev) => {
  if (!ev.detail.target || ev.detail.target.id !== "timeline") return;
  openBlocks.clear();
  for (const d of ev.detail.target.querySelectorAll("details[data-open-key][open]")) openBlocks.add(d.dataset.openKey);
});

// Out-of-band inserts are upserts: an element already on the page with the id of one being
// inserted (a row or day card the server sent again) goes first, so it never doubles, and the
// new one takes its place without animating. A new [data-enter] element grows in (flow.js);
// a replaced [data-roll] number rolls from its old value (data-flow-from, see motion()). A
// `delete:` (the server's wrapper carries data-delete) of a [data-leave] element collapses it
// first. Reduced motion or a hidden tab: plain swaps.
document.addEventListener("htmx:oobBeforeSwap", (ev) => {
  const d = ev.detail;
  const F = window.erganeFlow;
  if (!d || !d.fragment || !d.target) return;
  if (d.fragment.hasAttribute && d.fragment.hasAttribute("data-delete")) {
    if (F && d.target.hasAttribute("data-leave") && F.collapse(d.target)) d.shouldSwap = false;
    return;
  }
  if (!d.fragment.children) return;
  // A list that staggered in on first paint (the timeline) mustn't replay it for one new row.
  const stagger = d.target.closest && d.target.closest("[data-stagger]");
  if (stagger) stagger.removeAttribute("data-stagger");
  for (const el of [...d.fragment.children]) {
    const old = el.id ? document.getElementById(el.id) : null;
    const how = F ? F.arrival(!!old, !!(old && old._leaving), el.hasAttribute("data-enter")) : "plain";
    if (how === "replace" && el.hasAttribute("data-roll")) {
      const from = F.current(old);
      if (from !== (el.textContent || "").trim()) el.dataset.flowFrom = from;
    }
    // A replaced block keeps its expanded actions open.
    if (old && how === "replace") {
      for (const det of old.querySelectorAll("details[data-open-key][open]")) {
        for (const n of el.querySelectorAll("details[data-open-key]")) if (n.dataset.openKey === det.dataset.openKey) n.open = true;
      }
    }
    if (old && old !== d.target && !old.contains(d.target)) old.remove();
    if (how === "enter") queueMicrotask(() => F.grow(el));
  }
});

// Reports (Phase 15): when #report is swapped (range control, a neighbour period), every
// [data-roll] number rolls from its old value to the new one.
const rollFrom = new Map();
document.addEventListener("htmx:beforeSwap", (ev) => {
  const t = ev.detail.target;
  if (!t || t.id !== "report") return;
  rollFrom.clear();
  const F = window.erganeFlow;
  for (const el of t.querySelectorAll("[data-roll]")) rollFrom.set(el.dataset.roll, F ? F.current(el) : (el.textContent || "").trim());
});
document.addEventListener("htmx:afterSettle", () => {
  if (!rollFrom.size || !window.erganeFlow) return;
  for (const el of document.querySelectorAll("#report [data-roll]")) {
    const old = rollFrom.get(el.dataset.roll);
    if (old !== undefined && old !== (el.textContent || "").trim()) window.erganeFlow.rollFrom(el, old);
  }
  rollFrom.clear();
});
// Dashboard hero: a horizontal swipe moves to the previous/next period (the dimmed numbers).
(() => {
  let x0 = null;
  let y0 = 0;
  document.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0];
    x0 = ev.target.closest && ev.target.closest("[data-swipe]") && t ? t.clientX : null;
    y0 = t ? t.clientY : 0;
  }, { passive: true });
  document.addEventListener("touchend", (ev) => {
    const t = ev.changedTouches[0];
    if (x0 === null || !t) return;
    const dx = t.clientX - x0;
    const hero = ev.target.closest && ev.target.closest("[data-swipe]");
    x0 = null;
    if (!hero || Math.abs(dx) < 50 || Math.abs(t.clientY - y0) > Math.abs(dx)) return;
    const link = hero.querySelector(dx > 0 ? "[data-nb=prev]" : "[data-nb=next]");
    if (link) link.click();
  });
})();
// Entry day groups: collapsed days are remembered on this device.
const DAYS_CLOSED = "ergane.days.closed";
function closedDays() {
  try {
    const v = JSON.parse(localStorage.getItem(DAYS_CLOSED) || "[]");
    return Array.isArray(v) ? v : [];
  } catch (_) {
    return [];
  }
}
document.addEventListener(
  "toggle",
  (ev) => {
    const d = ev.target;
    if (!(d instanceof HTMLDetailsElement) || !d.dataset.day) return;
    const keep = closedDays().filter((k) => k !== d.dataset.day);
    if (!d.open) keep.unshift(d.dataset.day);
    try {
      localStorage.setItem(DAYS_CLOSED, JSON.stringify(keep.slice(0, 200)));
    } catch (_) {}
  },
  true,
);
function restoreDays(scope) {
  if (!scope || !scope.querySelectorAll) return;
  const closed = new Set(closedDays());
  if (!closed.size) return;
  for (const d of scope.querySelectorAll("details[data-day]")) if (closed.has(d.dataset.day)) d.open = false;
}
document.addEventListener("DOMContentLoaded", () => restoreDays(document.body));
document.addEventListener("htmx:load", (ev) => restoreDays(ev.target.parentNode || ev.target));

// Sheets (<dialog class="sheet">): [data-sheet="id"] opens one (it may be a link: without JS it
// navigates instead). Native modal dialogs trap focus and close on Escape; a tap on the backdrop
// closes too. Opening fires "open" on the dialog (its picker loads on it). In a sheet with
// [data-autoclose], a successful htmx request closes it.
document.addEventListener("click", (ev) => {
  const opener = ev.target.closest("[data-sheet]");
  if (opener) {
    const d = document.getElementById(opener.dataset.sheet);
    if (d && d.showModal) {
      ev.preventDefault();
      if (!d.open) d.showModal();
      d.dispatchEvent(new Event("open"));
    }
    return;
  }
  if (ev.target instanceof HTMLDialogElement && ev.target.classList.contains("sheet")) {
    const r = ev.target.getBoundingClientRect();
    const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
    if (!inside) ev.target.close();
  }
  const pick = ev.target.closest("[data-pick] button[name=task_id]");
  if (pick) lastPick = pick;
  const check = ev.target.closest("[data-check][aria-pressed=false]");
  if (check) {
    const block = check.closest("[data-id]");
    if (block) {
      justDone.add(block.dataset.id);
      block.dataset.done = "";
    }
  }
});
let lastPick = null;
document.addEventListener("htmx:afterRequest", (ev) => {
  const d = ev.detail;
  if (!d || !d.successful || !d.elt || !d.elt.closest) return;
  // Add to plan: the picked row says so and stays; the sheet stays open for the next one.
  if (lastPick && d.elt.contains(lastPick)) {
    lastPick.disabled = true;
    const label = lastPick.querySelector(".ic");
    if (label) label.replaceWith(document.createTextNode("Added ✓"));
    lastPick = null;
  }
  const sheet = d.elt.closest("dialog[data-autoclose]");
  if (sheet && sheet.open) sheet.close();
});
// The picker's search: hide rows whose title/project doesn't match.
document.addEventListener("input", (ev) => {
  const input = ev.target.closest && ev.target.closest("input[data-filter]");
  if (!input) return;
  const q = input.value.trim().toLowerCase();
  const form = input.closest("form");
  for (const li of form ? form.querySelectorAll("li[data-q]") : []) li.hidden = q !== "" && !li.dataset.q.includes(q);
});

// Timeline reorder (progressive: the Move up/down buttons always work). Press and hold a
// block's pill, drag, drop: the block moves after the one above it (or to the top). Pointer
// events; a quick move before the hold is a scroll, not a drag.
(() => {
  const HOLD_MS = 350;
  let drag = null;
  const clear = () => {
    if (!drag) return;
    clearTimeout(drag.timer);
    if (drag.on) {
      drag.block.style.translate = "";
      drag.block.style.zIndex = "";
    }
    drag = null;
  };
  document.addEventListener("pointerdown", (ev) => {
    const grip = ev.target.closest && ev.target.closest("#timeline [data-grip]");
    if (!grip || ev.button !== 0) return;
    const block = grip.closest("[data-id]");
    drag = { block, grip, y0: ev.clientY, dy: 0, on: false, id: ev.pointerId };
    drag.timer = setTimeout(() => {
      if (!drag) return;
      drag.on = true;
      drag.block.style.zIndex = "2";
      try {
        grip.setPointerCapture(drag.id);
      } catch (_) {}
      if (navigator.vibrate) navigator.vibrate(10);
    }, HOLD_MS);
  });
  document.addEventListener("pointermove", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    drag.dy = ev.clientY - drag.y0;
    if (!drag.on) {
      if (Math.abs(drag.dy) > 8) clear();
      return;
    }
    ev.preventDefault();
    drag.block.style.translate = "0 " + drag.dy + "px";
  });
  const drop = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const d = drag;
    if (!d.on) return clear();
    const mid = d.block.getBoundingClientRect().top + d.block.offsetHeight / 2;
    const others = Array.from(d.block.parentElement.querySelectorAll(":scope > [data-id]")).filter((b) => b !== d.block);
    let after = null;
    for (const b of others) {
      const r = b.getBoundingClientRect();
      if (r.top + r.height / 2 < mid) after = b;
    }
    const before = d.block.previousElementSibling;
    const same = after ? before === after : !(before && before.dataset.id);
    clear();
    if (same) return;
    const values = after ? { after: after.dataset.id } : { to: "top" };
    const url = "/plan/items/" + encodeURIComponent(d.block.dataset.id) + "/move";
    // htmx (CSRF + HX-Current-URL from the page): the answer moves the blocks out of band, inside
    // a view transition so each glides to its new slot. Errors show through htmx:responseError.
    if (window.htmx) {
      window.htmx.ajax("POST", url, { source: d.block, values, swap: "none transition:true" }).catch(() => showNotice("Couldn't move it. Try again."));
      return;
    }
    fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-CSRF-Token": csrfToken(), "HX-Request": "true" },
      body: new URLSearchParams(values),
    })
      .then((r) => {
        if (!r.ok) showNotice(r.headers.get("X-Ergane-Error") || "Couldn't move it. Try again.");
        location.reload();
      })
      .catch(() => showNotice("Couldn't move it. Try again."));
  };
  document.addEventListener("pointerup", drop);
  document.addEventListener("pointercancel", clear);
})();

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

  // A clock from a start timestamp (data-started), corrected by the server clock sent with the
  // page (data-now), so it stays right after sleep or in a background tab. Paused time
  // (data-paused-ms) doesn't count; a paused clock (data-paused-at) is frozen and doesn't tick.
  const clock = {
    started: 0,
    cap: 0,
    skew: 0,
    pausedMs: 0,
    pausedAt: null,
    now: Date.now(),
    handle: null,
    startClock() {
      const d = this.$el.dataset;
      this.started = Number(d.started) || 0;
      this.cap = Number(d.cap) || 0;
      this.skew = (Number(d.now) || Date.now()) - Date.now();
      this.pausedMs = Number(d.pausedMs) || 0;
      this.pausedAt = d.pausedAt ? Number(d.pausedAt) : null;
      this.tick();
      if (this.pausedAt == null) this.handle = setInterval(() => this.tick(), 1000);
    },
    destroy() {
      clearInterval(this.handle);
    },
    tick() {
      this.now = Date.now() + this.skew;
    },
    // Working time: up to the pause (or now), minus earlier pauses. A method, not a getter:
    // object spread would copy a getter's value once.
    worked() {
      const end = this.pausedAt == null ? this.now : this.pausedAt;
      return Math.max(0, end - this.started - this.pausedMs);
    },
  };

  // Running timer: elapsed time, a warning past the cap.
  window.Alpine.data("timer", () => ({
    ...clock,
    init() {
      this.startClock();
    },
    get ms() {
      return this.worked();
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

  // Dock earnings (hourly): billable = elapsed rounded up, times the entry's rate, integer math
  // shared with the server (ErganeCore.earnings). The next dock refresh brings the server's value.
  window.Alpine.data("earn", () => ({
    ...clock,
    rate: 0,
    round: 0,
    minor: 2,
    currency: "",
    init() {
      const d = this.$el.dataset;
      this.rate = Number(d.rate) || 0;
      this.round = Number(d.round) || 0;
      this.minor = Number(d.minor) || 0;
      this.currency = d.currency || "";
      this.startClock();
    },
    get label() {
      const C = window.ErganeCore;
      if (!C) return this.$el.textContent;
      const m = C.earnings(this.rate, C.billableMs(this.worked(), this.round));
      return m == null ? "" : C.formatMoney(m, this.minor, this.currency);
    },
  }));

  // The timer dock: expand/collapse the recent tasks (tap the body or the handle, swipe up/down,
  // outside tap or Escape closes; remembered per device), the estimate bar (--p) and the session
  // ring's lit ticks. Content padding comes from CSS (body:has(.dock)).
  const DOCK_OPEN = "ergane.dock.open";
  window.Alpine.data("dock", () => ({
    open: false,
    skew: 0,
    handle: null,
    init() {
      try {
        this.open = localStorage.getItem(DOCK_OPEN) === "1";
      } catch (_) {}
      const root = this.$el;
      const n = root.querySelector("[data-now]");
      if (n) this.skew = Number(n.dataset.now) - Date.now() || 0;
      let y0 = null;
      root.addEventListener("touchstart", (e) => (y0 = e.touches[0].clientY), { passive: true });
      root.addEventListener("touchend", (e) => {
        if (y0 == null) return;
        const dy = e.changedTouches[0].clientY - y0;
        y0 = null;
        if (dy < -30) this.set(true);
        else if (dy > 30) this.set(false);
      }, { passive: true });
      this.paint();
      const est = root.querySelector(".est");
      const frozen = est && est.dataset.pausedAt && !root.querySelector("[data-ring-start]");
      if (!frozen && root.querySelector(".est, [data-ring-start]")) this.handle = setInterval(() => this.paint(), 1000);
    },
    destroy() {
      clearInterval(this.handle);
    },
    set(v) {
      if (!this.$root.querySelector(".expand")) v = false;
      this.open = v;
      try {
        localStorage.setItem(DOCK_OPEN, v ? "1" : "0");
      } catch (_) {}
    },
    toggle() {
      this.set(!this.open);
    },
    close() {
      if (this.open) this.set(false);
    },
    get expanded() {
      return this.open ? "true" : "false";
    },
    get openCls() {
      return { open: this.open };
    },
    paint() {
      const root = this.$root;
      const now = Date.now() + this.skew;
      const est = root.querySelector(".est");
      if (est) {
        const d = est.dataset;
        // Paused: frozen at the pause; earlier pauses don't count.
        const end = d.pausedAt ? Number(d.pausedAt) : now;
        const p = (Number(d.spent) + end - Number(d.started) - (Number(d.pausedMs) || 0)) / Number(d.est);
        est.style.setProperty("--p", String(Math.max(0, Math.min(1, p || 0))));
      }
      const ring = root.querySelector("[data-ring-start]");
      if (ring) {
        const start = Number(ring.dataset.ringStart);
        const span = Number(ring.dataset.ringEnds) - start;
        const ticks = ring.querySelectorAll(".tk");
        const lit = span > 0 ? Math.floor(Math.max(0, Math.min(1, (now - start) / span)) * ticks.length) : 0;
        ticks.forEach((t, i) => t.classList.toggle("on", i < lit));
      }
    },
  }));

  // /today: the now-line glides once a minute (--now = the passed share of its block, label in
  // the user's zone via data-off), the running block's sliver grows (--p = tracked / estimate),
  // the end-of-day countdown rolls. Crossing the end of the block it sits on refreshes the
  // timeline once (the next block takes it). No polling otherwise.
  window.Alpine.data("nowLine", () => ({
    skew: 0,
    rendered: 0,
    crossed: null,
    handle: null,
    onSwap: null,
    init() {
      const d = this.$el.dataset;
      this.rendered = Number(d.now) || Date.now();
      this.skew = this.rendered - Date.now();
      this.tick();
      const wait = 60000 - ((Date.now() + this.skew) % 60000);
      this.handle = setTimeout(() => {
        this.tick();
        this.handle = setInterval(() => this.tick(), 60000);
      }, wait);
      // Writes resend single blocks out of band: draw their sliver and now-line at once.
      this.onSwap = () => queueMicrotask(() => this.tick());
      document.addEventListener("htmx:oobAfterSwap", this.onSwap);
    },
    destroy() {
      clearTimeout(this.handle);
      clearInterval(this.handle);
      document.removeEventListener("htmx:oobAfterSwap", this.onSwap);
    },
    tick() {
      const root = this.$el;
      const now = Date.now() + this.skew;
      const pad = (n) => String(n).padStart(2, "0");
      const line = root.querySelector(".now");
      if (line) {
        const from = Number(line.dataset.from);
        const to = Number(line.dataset.to);
        const f = to > from ? (now - from) / (to - from) : 0;
        line.style.setProperty("--now", String(Math.max(0, Math.min(1, f))));
        const local = new Date(now + (Number(root.dataset.off) || 0));
        const label = line.querySelector("b");
        if (label) label.textContent = pad(local.getUTCHours()) + ":" + pad(local.getUTCMinutes());
        // Each block carries when it was drawn (data-now): a write may have resent it since.
        const drawn = Number(line.dataset.now) || this.rendered;
        if (now >= to && drawn < to && this.crossed !== to && window.htmx) {
          this.crossed = to;
          window.htmx.trigger(document.body, "plan-changed");
        }
      }
      for (const s of root.querySelectorAll(".bar i[data-est]")) {
        const d = s.dataset;
        const drawn = Number(d.now) || this.rendered;
        const act = Number(d.act) + (d.run === "1" ? Math.max(0, now - drawn) : 0);
        s.style.setProperty("--p", String(Math.max(0, Math.min(1, act / Number(d.est) || 0))));
      }
      const eod = root.querySelector("[data-eod]");
      if (eod) {
        const mins = Math.max(0, Math.floor((Number(root.dataset.end) - now) / 60000));
        const text = mins >= 60 ? Math.floor(mins / 60) + "h " + pad(mins % 60) + "m" : mins + "m";
        if (window.erganeFlow) window.erganeFlow.set(eod, text);
        else eod.textContent = text;
      }
    },
  }));

  // Quick start form (/today): the countdown length shows only for countdowns.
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
      const opts = { body: d.body || "", tag: d.session || "ergane", renotify: true, data: { url: "/today" } };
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
