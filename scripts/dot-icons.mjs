#!/usr/bin/env node
// Dot-matrix icons for static/icons/sprite.svg (design: .plans/10-design-system.md). No packages.
//
//   node scripts/dot-icons.mjs           # rewrite the generated part of the sprite
//   node scripts/dot-icons.mjs --check   # exit 1 when the sprite is out of date (CI, reviews)
//
// Each icon is ASCII art on a 9x9 grid: `#` = a dot, `.` = empty. A dot is a filled circle of
// r=1.05 on the centres 2, 4.5, ..., 22 of a 24x24 viewBox (pitch 2.5), painted by `.ic`
// (fill: currentColor). `@` = a big dot (r=2.2) on the same centre, for icons whose few dots must
// read at a glance (`more`); keep its neighbours empty. Names are `icon_names()` in src/views/layout.blood; the symbols are
// `i-<name>`. `logo-dot` is the Ergane mark on a 13x14 grid with the same pitch and dot.
// Everything between the `dot-icons` markers in the sprite is generated: edit the art here.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SPRITE = fileURLToPath(new URL("../static/icons/sprite.svg", import.meta.url));
const START = "<!-- dot-icons:start -->";
const END = "<!-- dot-icons:end -->";
const PITCH = 2.5;
const MARGIN = 2;
const R = 1.05;
const R_BIG = 2.2;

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

const num = (n) => String(Math.round(n * 100) / 100);

function symbol(id, rows, width) {
  if (rows.some((r) => r.length !== width || /[^#.@]/.test(r))) throw new Error(`${id}: bad row`);
  const w = MARGIN * 2 + (width - 1) * PITCH;
  const h = MARGIN * 2 + (rows.length - 1) * PITCH;
  let dots = "";
  rows.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      if (ch === ".") return;
      dots += `<circle cx="${num(MARGIN + c * PITCH)}" cy="${num(MARGIN + r * PITCH)}" r="${ch === "@" ? R_BIG : R}"/>`;
    });
  });
  return `<symbol id="${id}" viewBox="0 0 ${num(w)} ${num(h)}">${dots}</symbol>`;
}

function generated() {
  const lines = [
    START,
    "<!-- Generated by scripts/dot-icons.mjs from ASCII art: edit it there, not here. Dot-matrix icons:",
    "     9x9 grid of dots (r=1.05, big dots r=2.2) on centres 2, 4.5 ... 22 of a 24px viewBox, filled by .ic. -->",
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
