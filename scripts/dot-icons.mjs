#!/usr/bin/env node
// Dot-matrix icons for static/icons/sprite.svg (design: .plans/10-design-system.md). No packages.
//
//   node scripts/dot-icons.mjs           # rewrite the generated part of the sprite
//   node scripts/dot-icons.mjs --check   # exit 1 when the sprite is out of date (CI, reviews)
//
// Each icon is ASCII art on a 9x9 grid: `#` = a dot, `.` = empty. The viewBox is the grid itself
// (`-.8 -.8 9.6 9.6`: dot centres on the integers 0..8). A dot is a zero-length stroke with round
// caps (width .84, the same size as the old r=1.05 circle on a 24px box); a straight run of dots
// is one line with `stroke-dasharray="0 .999"` (a dot per step), lone dots a second path. The
// `<symbol>` carries fill="none" stroke="currentColor", so `.ic`'s `fill`/`stroke` don't matter.
// `@` = a big dot (width 1.76) on the same centre, for icons whose few dots must read at a glance
// (`more`); keep its neighbours empty. Names are `icon_names()` in src/views/layout.blood; the
// symbols are `i-<name>`. `logo-dot` is the Ergane mark on a 13x14 grid with the same pitch and dot.
// Everything between the `dot-icons` markers in the sprite is generated: edit the art here.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SPRITE = fileURLToPath(new URL("../static/icons/sprite.svg", import.meta.url));
const START = "<!-- dot-icons:start -->";
const END = "<!-- dot-icons:end -->";
// In grid units (dot pitch = 1): the old 24px icon was pitch 2.5, margin 2, dot r=1.05 / 2.2.
const MARGIN = 0.8;
const DOT = 0.84;
const DOT_BIG = 1.76;

const ICONS = {
  play: [
    "..#......",
    "..##.....",
    "..###....",
    "..####...",
    "..#####..",
    "..####...",
    "..###....",
    "..##.....",
    "..#......",
  ],
  pause: [
    ".........",
    ".##...##.",
    ".##...##.",
    ".##...##.",
    ".##...##.",
    ".##...##.",
    ".##...##.",
    ".##...##.",
    ".........",
  ],
  stop: [
    ".........",
    "..#####..",
    ".#######.",
    ".#######.",
    ".#######.",
    ".#######.",
    ".#######.",
    "..#####..",
    ".........",
  ],
  check: [
    ".........",
    ".........",
    "........#",
    ".......#.",
    "#.....#..",
    ".#...#...",
    "..#.#....",
    "...#.....",
    ".........",
  ],
  plus: [
    ".........",
    "....#....",
    "....#....",
    "....#....",
    ".#######.",
    "....#....",
    "....#....",
    "....#....",
    ".........",
  ],
  minus: [
    ".........",
    ".........",
    ".........",
    ".........",
    ".#######.",
    ".........",
    ".........",
    ".........",
    ".........",
  ],
  clock: [
    "...###...",
    ".##...##.",
    ".#..#..#.",
    "#...#...#",
    "#...##..#",
    "#.......#",
    ".#.....#.",
    ".##...##.",
    "...###...",
  ],
  today: [
    "..#...#..",
    "#########",
    "#########",
    "#.......#",
    "#.......#",
    "#...#...#",
    "#.......#",
    "#.......#",
    "#########",
  ],
  chart: [
    ".....#...",
    ".....#...",
    "...#.#...",
    "...#.#...",
    "...#.#.#.",
    ".#.#.#.#.",
    ".#.#.#.#.",
    ".........",
    "#########",
  ],
  folder: [
    ".........",
    "####.....",
    "#...#####",
    "#.......#",
    "#.......#",
    "#.......#",
    "#.......#",
    "#########",
    ".........",
  ],
  users: [
    ".........",
    ".........",
    ".##...##.",
    ".##...##.",
    ".........",
    ".##...##.",
    "####.####",
    "####.####",
    ".........",
  ],
  tag: [
    "#####....",
    "#....#...",
    "#.#...#..",
    "#......#.",
    "#.......#",
    ".#.....#.",
    "..#...#..",
    "...#.#...",
    "....#....",
  ],
  settings: [
    ".....###.",
    "#########",
    ".....###.",
    ".###.....",
    "#########",
    ".###.....",
    "....###..",
    "#########",
    "....###..",
  ],
  more: [
    ".........",
    ".........",
    ".........",
    ".........",
    ".@..@..@.",
    ".........",
    ".........",
    ".........",
    ".........",
  ],
  "chevron-down": [
    ".........",
    ".........",
    ".........",
    ".#.....#.",
    "..#...#..",
    "...#.#...",
    "....#....",
    ".........",
    ".........",
  ],
  "chevron-up": [
    ".........",
    ".........",
    "....#....",
    "...#.#...",
    "..#...#..",
    ".#.....#.",
    ".........",
    ".........",
    ".........",
  ],
  "chevron-right": [
    ".........",
    "...#.....",
    "....#....",
    ".....#...",
    "......#..",
    ".....#...",
    "....#....",
    "...#.....",
    ".........",
  ],
  close: [
    ".........",
    ".#.....#.",
    "..#...#..",
    "...#.#...",
    "....#....",
    "...#.#...",
    "..#...#..",
    ".#.....#.",
    ".........",
  ],
  sun: [
    "....#....",
    ".#.....#.",
    "...###...",
    "..#####..",
    "#.#####.#",
    "..#####..",
    "...###...",
    ".#.....#.",
    "....#....",
  ],
  moon: [
    "...#.....",
    ".##......",
    ".##......",
    "###......",
    "####.....",
    "#####...#",
    ".#######.",
    ".#######.",
    "...###...",
  ],
  sunrise: [
    "....#....",
    "...###...",
    "..#.#.#..",
    ".........",
    "#..###..#",
    "..#####..",
    ".#######.",
    ".........",
    "#########",
  ],
  sunset: [
    "..#.#.#..",
    "...###...",
    "....#....",
    ".........",
    "#..###..#",
    "..#####..",
    ".#######.",
    ".........",
    "#########",
  ],
  tomato: [
    "....#....",
    "..#.#.#..",
    "...###...",
    "..#####..",
    ".#######.",
    ".#######.",
    ".#######.",
    "..#####..",
    "...###...",
  ],
  hourglass: [
    "#########",
    ".#.....#.",
    "..#...#..",
    "...#.#...",
    "....#....",
    "...###...",
    "..#####..",
    ".#######.",
    "#########",
  ],
  grip: [
    ".........",
    ".........",
    "...#.#...",
    ".........",
    "...#.#...",
    ".........",
    "...#.#...",
    ".........",
    ".........",
  ],
  edit: [
    ".......#.",
    "......#.#",
    ".....#.#.",
    "....#.#..",
    "...#.#...",
    "..#.#....",
    "..##.....",
    ".#.......",
    "....#####",
  ],
  trash: [
    "...###...",
    "#########",
    ".#.....#.",
    ".#.#.#.#.",
    ".#.#.#.#.",
    ".#.#.#.#.",
    ".#.#.#.#.",
    ".#.....#.",
    "..#####..",
  ],
  undo: [
    "..#......",
    ".#.......",
    "######...",
    ".#....#..",
    "..#....#.",
    ".......#.",
    "......#..",
    "...###...",
    ".........",
  ],
  sync: [
    "...###...",
    ".##...##.",
    ".#.....#.",
    "......###",
    ".#.....#.",
    "###......",
    ".#.....#.",
    ".##...##.",
    "...###...",
  ],
  offline: [
    "..#####..",
    ".#.....#.",
    "#..###..#",
    "..#...#..",
    "....#....",
    ".........",
    "......#.#",
    ".......#.",
    "......#.#",
  ],
  bell: [
    "....#....",
    "..#####..",
    ".#.....#.",
    ".#.....#.",
    ".#.....#.",
    "#.......#",
    "#########",
    ".........",
    "...###...",
  ],
  "arrow-up": [
    "....#....",
    "...###...",
    "..#.#.#..",
    ".#..#..#.",
    "....#....",
    "....#....",
    "....#....",
    "....#....",
    "....#....",
  ],
  "arrow-down": [
    "....#....",
    "....#....",
    "....#....",
    "....#....",
    "....#....",
    ".#..#..#.",
    "..#.#.#..",
    "...###...",
    "....#....",
  ],
  search: [
    "..###....",
    ".#...#...",
    "#.....#..",
    "#.....#..",
    "#.....#..",
    ".#...#...",
    "..###.#..",
    ".......#.",
    "........#",
  ],
};

// The Ergane mark (ergane-logo/ergane-mark.svg, sprite #logo): the chevron bar, two rings (the
// left one with its centre dot, the right one with clock hands) and the pointer below.
const LOGO = [
  "#...........#",
  "###.......###",
  "..###...###..",
  "....#####....",
  ".............",
  "..###...###..",
  ".#...#.#...#.",
  "#..#..#..#..#",
  "#.###.#..#..#",
  "#..#..#...#.#",
  ".#...#.#...#.",
  "..###...###..",
  ".....###.....",
  "......#......",
];

const num = (n) => String(Math.round(n * 1000) / 1000).replace(/^(-?)0\./, "$1.");

// Runs of neighbouring dots along `axis` ("x" = rows, "y" = columns), in reading order.
function runs(dots, axis) {
  const other = axis === "x" ? "y" : "x";
  const sorted = [...dots].sort((p, q) => p[other] - q[other] || p[axis] - q[axis]);
  const out = [];
  for (const d of sorted) {
    const run = out[out.length - 1];
    if (run && run.at === d[other] && d[axis] === run.end + 1) run.end++;
    else out.push({ at: d[other], start: d[axis], end: d[axis] });
  }
  return out.map((r) => {
    const len = r.end - r.start;
    return axis === "x"
      ? { x: r.start, y: r.at, dx: len, dy: 0, cmd: `h${len}` }
      : { x: r.at, y: r.start, dx: 0, dy: len, cmd: `v${len}` };
  });
}

// One path: the first segment absolute, the rest relative to where the previous one ended.
function pathData(segs) {
  let x = 0;
  let y = 0;
  let d = "";
  segs.forEach((s, i) => {
    d += (i === 0 ? `M${s.x} ${s.y}` : `m${s.x - x} ${s.y - y}`) + s.cmd;
    x = s.x + s.dx;
    y = s.y + s.dy;
  });
  return d.replace(/ -/g, "-");
}

// Dots as round-capped zero-length strokes: runs of 2+ dots are one line dashed at every grid
// step (`0 .999`, not `0 1`: float error would drop a run's last dot), lone dots a second path
// of zero-length `h0`s. Rows or columns, whichever gives the shorter path.
function paths(dots, width) {
  if (!dots.length) return "";
  const sw = width ? ` stroke-width="${width}"` : "";
  let best = null;
  for (const axis of ["x", "y"]) {
    const segs = runs(dots, axis);
    const long = pathData(segs.filter((s) => s.dx + s.dy > 0));
    const single = pathData(segs.filter((s) => s.dx + s.dy === 0));
    let out = "";
    if (long) out += `<path d="${long}" stroke-dasharray="0 .999"${sw}/>`;
    if (single) out += `<path d="${single}"${sw}/>`;
    if (!best || out.length < best.length) best = out;
  }
  return best;
}

function symbol(id, rows, width) {
  if (rows.some((r) => r.length !== width || /[^#.@]/.test(r))) throw new Error(`${id}: bad row`);
  const small = [];
  const big = [];
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === "#") small.push({ x, y });
      else if (ch === "@") big.push({ x, y });
    });
  });
  const box = `${num(-MARGIN)} ${num(-MARGIN)} ${num(width - 1 + MARGIN * 2)} ${num(rows.length - 1 + MARGIN * 2)}`;
  return (
    `<symbol id="${id}" viewBox="${box}" fill="none" stroke="currentColor" stroke-width="${num(DOT)}"` +
    ` stroke-linecap="round">${paths(small)}${paths(big, num(DOT_BIG))}</symbol>`
  );
}

function generated() {
  const lines = [
    START,
    "<!-- Generated by scripts/dot-icons.mjs from ASCII art: edit it there, not here. Dot-matrix icons:",
    "     9x9 grid of dots on integer centres 0..8 (viewBox -.8 -.8 9.6 9.6), each a round-capped",
    "     zero-length stroke (width .84, big dots 1.76) in currentColor; runs are dashed lines. -->",
  ];
  for (const [name, rows] of Object.entries(ICONS)) {
    if (rows.length !== 9) throw new Error(`${name}: needs 9 rows`);
    lines.push(symbol(`i-${name}`, rows, 9));
  }
  lines.push(symbol("logo-dot", LOGO, LOGO[0].length));
  lines.push(END);
  return lines.join("\n");
}

function render(sprite) {
  const a = sprite.indexOf(START);
  const b = sprite.indexOf(END);
  if (a >= 0 && b > a) return sprite.slice(0, a) + generated() + sprite.slice(b + END.length);
  // First run: replace the hand-drawn icons, keep everything from the logo comment on.
  const logo = sprite.indexOf("<!-- The Ergane mark");
  const open = sprite.indexOf(">") + 1;
  if (logo < 0) throw new Error("sprite: no markers and no #logo comment");
  return sprite.slice(0, open) + "\n" + generated() + "\n" + sprite.slice(logo);
}

const sprite = readFileSync(SPRITE, "utf8");
const next = render(sprite);
if (process.argv.includes("--check")) {
  if (next !== sprite) {
    console.error("static/icons/sprite.svg is out of date: run node scripts/dot-icons.mjs");
    process.exit(1);
  }
  console.log("sprite.svg is up to date");
} else if (next !== sprite) {
  writeFileSync(SPRITE, next);
  console.log("wrote static/icons/sprite.svg");
} else {
  console.log("sprite.svg already up to date");
}
