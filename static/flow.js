// Ergane flow: digit roll and text morph for changing numbers and labels (Phase 10). No deps.
//
//   erganeFlow.mount(el)           el.flow, initial text from data-flow (else its text)
//   erganeFlow.set(el, "12:04:10") each changed digit rolls to the new value, width morphs
//   erganeFlow.text(el, "Break")   crossfade + rise (labels)
//   erganeFlow.grow(el)            a new row/card grows in (height, fade, rise); collapse(el) the reverse, then removes it
//
// Markup after mount: `<span class="sr">value</span><span aria-hidden="true">chars</span>`; screen
// readers get the value once from the .sr span, never the rolling columns. A digit is
// `<span class="fd"><span class="fd-s">0…9 0…9</span></span>`, the column translated by --v
// (0–9); the second run of digits lets a roll wrap (9 → 0 going up) without jumping back.
// Animations are WAAPI on transform/opacity (compositor); width is only measured and animated
// when the length changes. Reduced motion or a hidden tab: plain swaps.
// The pure part (`plan`, `direction`, `textLike`, `arrival`, `sizeFrames`) is what tests/js/flow.test.js runs in node.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.erganeFlow = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const isDigit = (c) => c >= "0" && c <= "9";

  /**
   * Aligns `a` and `b` from the right (numbers grow on the left) and returns one op per
   * position, left to right: keep (same char), roll (digit → digit), swap (any other change),
   * add (only in `b`), del (only in `a`).
   */
  function plan(a, b) {
    const x = Array.from(a || "");
    const y = Array.from(b || "");
    const ops = [];
    for (let i = 1; i <= Math.max(x.length, y.length); i++) {
      const from = x[x.length - i];
      const to = y[y.length - i];
      if (from === undefined) ops.push({ op: "add", to });
      else if (to === undefined) ops.push({ op: "del", from });
      else if (from === to) ops.push({ op: "keep", to });
      else if (isDigit(from) && isDigit(to)) ops.push({ op: "roll", from, to });
      else ops.push({ op: "swap", from, to });
    }
    return ops.reverse();
  }

  /** 1 when `b` is larger than `a` (roll up), -1 when smaller, 0 when equal; up unless both have digits. */
  function direction(a, b) {
    const da = String(a || "").replace(/\D/g, "");
    const db = String(b || "").replace(/\D/g, "");
    if (!da || !db) return 1;
    const na = Number(da);
    const nb = Number(db);
    return nb > na ? 1 : nb < na ? -1 : 0;
  }

  /** Words instead of a number (e.g. "Running 3h — forgot to stop?"): crossfade, don't roll. */
  function textLike(a, b) {
    const shape = (s) => String(s || "").replace(/\d+/g, "#");
    const words = /[A-Za-z]{2,}/;
    return shape(a) !== shape(b) && (words.test(a || "") || words.test(b || ""));
  }

  /**
   * What an out-of-band insert of an element does (app.js): "replace" when one with its id is on
   * the page (an upsert: no animation), "enter" when it's new (or the one there is leaving) and
   * marked [data-enter], else "plain".
   */
  function arrival(had, leaving, marked) {
    if (had && !leaving) return "replace";
    return marked ? "enter" : "plain";
  }

  /**
   * Keyframes that grow a box from nothing (`grow`) or collapse it to nothing. `b` = its measured
   * size in px: h (height, per its box-sizing), pt/pb (padding), bt/bb (border), and, in a flex or
   * grid parent, `gap` with `side` ("Bottom" when a sibling follows, "Top" when one only
   * precedes) and `m` (that margin): the margin eats the gap so neighbours glide, never snap.
   */
  function sizeFrames(b, grow) {
    const px = (v) => `${Math.round((Number(v) || 0) * 100) / 100}px`;
    // minHeight 0: a box with a CSS min-height (a /today block) would otherwise never shrink.
    const full = { height: px(b.h), minHeight: "0px", paddingTop: px(b.pt), paddingBottom: px(b.pb), borderTopWidth: px(b.bt), borderBottomWidth: px(b.bb), opacity: 1, transform: "none", overflow: "clip" };
    const none = { height: "0px", minHeight: "0px", paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px", opacity: 0, transform: grow ? "translateY(8px)" : "none", overflow: "clip" };
    if (b.gap && (b.side === "Bottom" || b.side === "Top")) {
      full["margin" + b.side] = px(b.m);
      none["margin" + b.side] = px((Number(b.m) || 0) - b.gap);
    }
    return grow ? [none, full] : [full, none];
  }

  // --- DOM ------------------------------------------------------------------------------------

  const LINE = 1.15; // em per column cell; matches .fd / .fd-s in app.css
  const COLUMN = "0\n1\n2\n3\n4\n5\n6\n7\n8\n9\n0\n1\n2\n3\n4\n5\n6\n7\n8\n9";
  let tokens = null;

  function timing() {
    if (tokens) return tokens;
    const cs = getComputedStyle(document.documentElement);
    const ms = (name, dflt) => parseFloat(cs.getPropertyValue(name)) || dflt;
    tokens = {
      roll: ms("--d-4", 520),
      fade: ms("--d-3", 320),
      out: cs.getPropertyValue("--ease-out").trim() || "ease-out",
    };
    return tokens;
  }

  function still() {
    if (typeof document === "undefined" || document.hidden) return true;
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (_) {
      return false;
    }
  }

  const shift = (v) => `translateY(${(-v * LINE).toFixed(4)}em)`;

  function charNode(c) {
    const span = document.createElement("span");
    if (isDigit(c)) {
      span.className = "fd";
      const col = document.createElement("span");
      col.className = "fd-s";
      col.textContent = COLUMN;
      col.style.setProperty("--v", c);
      span.append(col);
    } else {
      span.textContent = c;
    }
    return span;
  }

  function mount(el) {
    if (!el || el._flow) return el && el._flow;
    const initial = el.dataset.flow != null ? el.dataset.flow : (el.textContent || "").trim();
    const sr = document.createElement("span");
    sr.className = "sr";
    const wrap = document.createElement("span");
    wrap.setAttribute("aria-hidden", "true");
    el.classList.add("flow");
    el.replaceChildren(sr, wrap);
    el._flow = { sr, wrap, value: "", words: false };
    render(el, initial, false);
    return el._flow;
  }

  // Plain swap: rebuild the chars (or the label) without animating.
  function render(el, value, words) {
    const f = el._flow;
    for (const a of f.wrap.getAnimations ? f.wrap.getAnimations({ subtree: true }) : []) a.cancel();
    if (words) {
      const s = document.createElement("span");
      s.textContent = value;
      f.wrap.replaceChildren(s);
    } else {
      f.wrap.replaceChildren(...Array.from(value).map(charNode));
    }
    f.sr.textContent = value;
    f.value = value;
    f.words = words;
  }

  // Takes `nodes` out of the flow where they stand and fades them away.
  function leave(wrap, nodes, dy, t) {
    const at = nodes.map((n) => n.offsetLeft);
    nodes.forEach((n, i) => {
      n.classList.add("fd-out");
      n.style.left = at[i] + "px";
      const a = n.animate(
        [{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateY(${-dy * 0.6}em)` }],
        { duration: t.fade, easing: t.out },
      );
      a.onfinish = a.oncancel = () => n.remove();
    });
  }

  function enter(n, dy, t) {
    n.animate([{ opacity: 0, transform: `translateY(${dy * 0.6}em)` }, { opacity: 1, transform: "none" }], {
      duration: t.fade,
      easing: t.out,
    });
  }

  function morphWidth(wrap, before, t) {
    const after = wrap.getBoundingClientRect().width;
    if (Math.abs(after - before) < 0.5) return;
    wrap.animate([{ width: before + "px" }, { width: after + "px" }], { duration: t.roll, easing: t.out });
  }

  /** Crossfade + rise to a new label (`chars`: into digit columns, for set()). */
  function text(el, value, chars) {
    value = String(value == null ? "" : value);
    const words = !chars;
    const f = mount(el);
    if (f.value === value) return f.words === words ? undefined : render(el, value, words);
    if (still() || !el.animate) return render(el, value, words);
    const t = timing();
    const before = f.wrap.getBoundingClientRect().width;
    const old = Array.from(f.wrap.children).filter((n) => !n.classList.contains("fd-out"));
    leave(f.wrap, old, -0.4, t);
    let born = [];
    if (words) {
      born = [document.createElement("span")];
      born[0].textContent = value;
    } else {
      born = Array.from(value).map(charNode);
    }
    f.wrap.prepend(...born);
    for (const n of born) enter(n, 0.4, t);
    f.sr.textContent = value;
    f.value = value;
    f.words = words;
    morphWidth(f.wrap, before, t);
  }

  /** Rolls each changed digit to `value`. */
  function set(el, value) {
    value = String(value == null ? "" : value);
    const f = mount(el);
    if (f.value === value && !f.words) return;
    if (textLike(f.value, value)) return text(el, value, f.words);
    if (f.words) return text(el, value, true);
    if (still() || !el.animate) return render(el, value, false);
    const t = timing();
    const dir = direction(f.value, value) || 1;
    const ops = plan(f.value, value);
    const nodes = Array.from(f.wrap.children).filter((n) => !n.classList.contains("fd-out"));
    const resize = ops.some((o) => o.op !== "keep" && o.op !== "roll");
    const before = resize ? f.wrap.getBoundingClientRect().width : 0;
    const gone = [];
    const next = [];
    const born = [];
    let i = 0;
    for (const o of ops) {
      if (o.op === "add") {
        const n = charNode(o.to);
        next.push(n);
        born.push(n);
        continue;
      }
      const cur = nodes[i++];
      if (o.op === "del") {
        if (cur) gone.push(cur);
      } else if (o.op === "keep") next.push(cur || charNode(o.to));
      else if (o.op === "roll" && cur && cur.firstChild) {
        roll(cur.firstChild, Number(o.from), Number(o.to), dir, t);
        next.push(cur);
      } else {
        if (cur) gone.push(cur);
        const n = charNode(o.to);
        next.push(n);
        born.push(n);
      }
    }
    if (gone.length) leave(f.wrap, gone, dir, t);
    const keepOut = Array.from(f.wrap.children).filter((n) => n.classList.contains("fd-out"));
    f.wrap.replaceChildren(...next, ...keepOut);
    for (const n of born) enter(n, dir, t);
    f.sr.textContent = value;
    f.value = value;
    f.words = false;
    if (resize) morphWidth(f.wrap, before, t);
  }

  // Up: from `a` to `b`, or to b + 10 when it wraps (9 → 0). Down: from a, or a + 10, to b.
  // Ease-out with no overshoot: the digit glides into its cell and stops there. A roll that
  // interrupts another starts from where the column is right now, so it never jumps back.
  function roll(col, a, b, dir, t) {
    const running = col.getAnimations();
    let p = a;
    if (running.length) {
      const at = cellNow(col);
      if (at != null) p = ((at % 10) + 10) % 10;
      for (const anim of running) anim.cancel();
    }
    const up = dir > 0;
    const f = up ? p : p < b ? p + 10 : p;
    const to = up ? (b < f ? b + 10 : b) : b;
    col.style.setProperty("--v", String(b));
    if (Math.abs(to - f) < 0.01) return;
    col.animate([{ transform: shift(f) }, { transform: shift(to) }], { duration: t.roll, easing: t.out });
  }

  // The cell (fractional) a column shows right now, from its live transform.
  function cellNow(col) {
    try {
      const cs = getComputedStyle(col);
      const m = new DOMMatrixReadOnly(cs.transform);
      const em = parseFloat(cs.fontSize) || 16;
      return -m.m42 / (em * LINE);
    } catch (_) {
      return null;
    }
  }

  /** Mounts `el` showing `from`, then rolls to its current text (swapped-in fragments). */
  function rollFrom(el, from) {
    const target = (el.textContent || "").trim();
    el.dataset.flow = from;
    mount(el);
    set(el, target);
  }

  /** The value a number shows: its flow value once mounted (columns hold every digit), else its text. */
  function current(el) {
    return el._flow ? el._flow.value : (el.textContent || "").trim();
  }

  // --- Enter / leave (out-of-band rows and cards, app.js) -------------------------------------

  function measure(el) {
    const cs = getComputedStyle(el);
    const n = (v) => parseFloat(v) || 0;
    const b = { h: n(cs.height), pt: n(cs.paddingTop), pb: n(cs.paddingBottom), bt: n(cs.borderTopWidth), bb: n(cs.borderBottomWidth), gap: 0, side: "", m: 0 };
    const p = el.parentElement;
    const ps = p ? getComputedStyle(p) : null;
    if (ps && /flex|grid/.test(ps.display)) {
      b.gap = n(ps.rowGap);
      b.side = el.nextElementSibling ? "Bottom" : el.previousElementSibling ? "Top" : "";
      if (b.side) b.m = n(cs["margin" + b.side]);
    }
    return b;
  }

  /** `el` (just inserted) grows from nothing: height, fade, 8px rise. */
  function grow(el) {
    if (!el || !el.isConnected || still() || !el.animate) return;
    const b = measure(el);
    if (!b.h) return; // hidden (a collapsed day): nothing to see
    const t = timing();
    el._size = el.animate(sizeFrames(b, true), { duration: t.fade, easing: t.out });
  }

  /**
   * `el` collapses (fade, height to 0), then leaves the page. False (nothing done) under reduced
   * motion or in a hidden tab: the caller removes it at once.
   */
  function collapse(el) {
    if (!el || !el.isConnected || still() || !el.animate) return false;
    if (el._leaving) return true;
    const b = measure(el);
    if (el._size) el._size.cancel();
    el._leaving = true;
    el.inert = true;
    const t = timing();
    const a = el.animate(sizeFrames(b, false), { duration: t.fade, easing: t.out, fill: "forwards" });
    a.onfinish = a.oncancel = () => el.remove();
    return true;
  }

  return { plan, direction, textLike, arrival, sizeFrames, mount, set, text, rollFrom, current, grow, collapse };
});
