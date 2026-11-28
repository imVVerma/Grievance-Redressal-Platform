// Scenario 5 — authentication under abuse.
//
// Two questions:
//   1. Does anything throttle 200 rapid failed logins on one account?
//   2. What does 5,000 concurrent sessions cost in memory?
//
// (1) matters because login is the one route where bcrypt runs deliberately
// slowly; if it is not rate limited, the cost is paid by whoever is hammering it.
// (2) matters because sessions live in express-session's default MemoryStore,
// which is per-process and unbounded.

import {
  makeScratch, cleanupScratch, startServer, login,
  peakMemory, readRss, fmtMem, fmtLatency, table,
} from './lib/harness.mjs';

const PORT = Number(process.env.LOAD_PORT || 4485);
const ATTEMPTS = Number(process.env.LOAD_ATTEMPTS || 200);
const SESSIONS = Number(process.env.LOAD_SESSIONS || 5000);

async function main() {
  const scratch = makeScratch('s5');
  const server = await startServer({ dbPath: scratch.dbPath, port: PORT, label: 's5' });

  try {
    // --- 200 rapid failed logins on one account ----------------------------
    const wallStart = Date.now();
    const latencies = [];
    const statuses = {};
    // Sequential, not concurrent: "rapid" here means hammering one account fast,
    // which is what a credential-stuffing attempt looks like, and sequential
    // requests measure the per-attempt cost honestly.
    for (let i = 0; i < ATTEMPTS; i++) {
      const t0 = process.hrtime.bigint();
      const res = await fetch(`${server.base}/staff/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@uni.edu', password: `wrong-${i}` }),
      });
      latencies.push(Number(process.hrtime.bigint() - t0) / 1e6);
      statuses[res.status] = (statuses[res.status] || 0) + 1;
      await res.text();
    }
    const wall = Date.now() - wallStart;
    latencies.sort((a, b) => a - b);
    const memAfterFailures = readRss(server.pid);

    // A correct password after the burst still works: no lockout was introduced.
    const afterBurst = await login(server.base, 'admin@uni.edu', 'admin-demo');

    // --- 5,000 sessions ----------------------------------------------------
    const memBeforeSessions = readRss(server.pid);
    const sessionStart = Date.now();
    let sessionErrors = 0;
    const cookies = [];
    for (let i = 0; i < SESSIONS; i++) {
      const r = await login(server.base, 'triage@uni.edu', 'triage-demo');
      if (r.status !== 200 || !r.cookie) { sessionErrors++; continue; }
      cookies.push(r.cookie);
    }
    const sessionWall = Date.now() - sessionStart;

    // Prove the sessions are real and independent by using a sample of them.
    let live = 0;
    for (const c of cookies.slice(0, 50)) {
      const me = await fetch(`${server.base}/staff/me`, { headers: { Cookie: c } });
      const body = await me.json();
      if (body.role === 'triage') live++;
    }

    const memAfterSessions = readRss(server.pid);
    const perSessionKb = cookies.length
      ? (memAfterSessions - memBeforeSessions) / cookies.length / 1024
      : 0;

    const report = [
      `SCENARIO 5 — AUTHENTICATION UNDER ABUSE`,
      '',
      `5a. ${ATTEMPTS} rapid failed logins on admin@uni.edu`,
      table(['check', 'value'], [
        ['status codes', Object.entries(statuses).map(([k, v]) => `${k}x${v}`).join(', ')],
        ['wall clock', `${wall} ms (${(ATTEMPTS / (wall / 1000)).toFixed(1)} attempts/s)`],
        ['median attempt', fmtLatency(latencies[Math.floor(latencies.length / 2)])],
        ['p95 attempt', fmtLatency(latencies[Math.floor(latencies.length * 0.95)])],
        ['slowest attempt', fmtLatency(latencies[latencies.length - 1])],
        ['throttling observed', statuses[429] ? 'yes (429 seen)' : 'NO — no rate limit, no 429, no lockout'],
        ['correct password after burst', afterBurst.status === 200 ? 'still works (no lockout)' : `REFUSED (${afterBurst.status})`],
        ['server RSS after failures', fmtMem(memAfterFailures)],
      ]),
      '',
      `5b. ${SESSIONS} sessions`,
      table(['check', 'value'], [
        ['sessions created', `${cookies.length} (${sessionErrors} failed)`],
        ['wall clock', `${sessionWall} ms (${(SESSIONS / (sessionWall / 1000)).toFixed(0)} sessions/s)`],
        ['sampled sessions still authenticated', `${live}/50`],
        ['RSS before', fmtMem(memBeforeSessions)],
        ['RSS after', fmtMem(memAfterSessions)],
        ['growth', fmtMem(memAfterSessions - memBeforeSessions)],
        ['growth per session', `${perSessionKb.toFixed(1)} KB`],
        ['peak RSS observed', fmtMem(peakMemory(server.samples)?.peak)],
      ]),
      '',
      'Session store is express-session MemoryStore: per-process, unbounded, and',
      'lost on restart. Nothing here caps how many can exist.',
    ].join('\n');

    console.log(report);
  } finally {
    await server.stop();
    cleanupScratch(scratch);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });