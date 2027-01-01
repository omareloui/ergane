#!/usr/bin/env node
// Load test for memory and file descriptors with many tenants open (Phase 8). No packages.
//
//   node scripts/loadtest.mjs seed <shared.db> [users=50]      # server stopped; needs sqlite3
//   node scripts/loadtest.mjs run <shared.db>.load.json <origin> [seconds=30] [concurrency=50] [pid]
//
// `seed` adds users `load-<n>` with sessions (tokens in <shared.db>.load.json); their tenant files
// are created on the first request. `run` spreads GET /track, GET /projects and POST /timer/stop
// across them and, given the server's pid (`pgrep -f 'target/.*ergane'`, or the container's), samples
// its RSS and open fds every second. Never point it at prod: it writes to the shared DB.

import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";

const [cmd, ...args] = process.argv.slice(2);

function seed(db, n) {
  const now = Date.now();
  const users = [];
  let sql = "BEGIN;\n";
  for (let i = 0; i < n; i++) {
    const id = randomBytes(16).toString("hex");
    const token = randomBytes(32).toString("base64url");
    const csrf = randomBytes(16).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    sql += `INSERT INTO users(id, google_sub, created_at) VALUES('${id}', 'load-${i}-${id}', ${now});\n`;
    sql += `INSERT INTO sessions(token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at, user_agent) VALUES(X'${hash}', '${id}', '${csrf}', ${now}, ${now}, ${now + 30 * 86400000}, 'loadtest');\n`;
    users.push({ id, token, csrf });
  }
  sql += "COMMIT;\n";
  execFileSync("sqlite3", [db], { input: sql });
  writeFileSync(`${db}.load.json`, JSON.stringify(users));
  console.log(`seeded ${n} users; sessions in ${db}.load.json`);
}

function sample(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const rss = Number((status.match(/VmRSS:\s+(\d+)/) || [])[1] || 0);
    const fds = readdirSync(`/proc/${pid}/fd`).length;
    return { rssMb: Math.round(rss / 102.4) / 10, fds };
  } catch (_) {
    return null;
  }
}

function pct(sorted, p) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0;
}

async function run(sessions, origin, seconds, concurrency, pid) {
  const users = JSON.parse(readFileSync(sessions, "utf8"));
  const end = Date.now() + seconds * 1000;
  const lat = [];
  const codes = {};
  const samples = [];
  const before = pid ? sample(pid) : null;
  const timer = pid ? setInterval(() => { const s = sample(pid); if (s) samples.push(s); }, 1000) : null;
  let n = 0;
  async function worker(w) {
    while (Date.now() < end) {
      const u = users[(n++ + w) % users.length];
      const pick = n % 5;
      const t0 = performance.now();
      let res;
      try {
        if (pick === 4) {
          res = await fetch(`${origin}/timer/stop`, {
            method: "POST",
            headers: { Cookie: `ergane_session=${u.token}`, Origin: origin, "X-CSRF-Token": u.csrf, "HX-Request": "true" },
          });
        } else {
          res = await fetch(`${origin}${pick === 3 ? "/projects" : "/track"}`, { headers: { Cookie: `ergane_session=${u.token}` } });
        }
        await res.arrayBuffer();
        codes[res.status] = (codes[res.status] || 0) + 1;
      } catch (e) {
        codes.error = (codes.error || 0) + 1;
      }
      lat.push(performance.now() - t0);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, w) => worker(w)));
  if (timer) clearInterval(timer);
  await new Promise((r) => setTimeout(r, 5000));
  const idle = pid ? sample(pid) : null;
  lat.sort((a, b) => a - b);
  console.log(`requests ${lat.length} in ${seconds}s = ${Math.round(lat.length / seconds)}/s, codes ${JSON.stringify(codes)}`);
  console.log(`latency ms p50 ${pct(lat, 50).toFixed(1)} p95 ${pct(lat, 95).toFixed(1)} p99 ${pct(lat, 99).toFixed(1)} max ${lat[lat.length - 1]?.toFixed(1)}`);
  if (pid) {
    const peakRss = Math.max(...samples.map((s) => s.rssMb), 0);
    const peakFds = Math.max(...samples.map((s) => s.fds), 0);
    console.log(`server rss MB: before ${before?.rssMb} peak ${peakRss} idle(+5s) ${idle?.rssMb}`);
    console.log(`server fds:    before ${before?.fds} peak ${peakFds} idle(+5s) ${idle?.fds}`);
  }
}

if (cmd === "seed" && args[0]) {
  seed(args[0], Number(args[1] || 50));
} else if (cmd === "run" && args[1]) {
  await run(args[0], args[1], Number(args[2] || 30), Number(args[3] || 50), args[4] ? Number(args[4]) : null);
} else {
  console.error("usage: loadtest.mjs seed <shared.db> [users] | run <sessions.json> <origin> [seconds] [concurrency] [pid]");
  process.exit(2);
}
