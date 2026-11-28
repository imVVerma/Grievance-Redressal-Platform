// Scenario 2 — write load on POST /submissions.
//
// Three concurrency levels x 30s. The interesting question is not just how fast
// writes go, but whether they block reads: redaction runs `compromise` on the
// text of every write, synchronously, in the same event loop that serves every
// GET. Because better-sqlite3 is synchronous too, a write is a full stop for
// the process while it happens.

import {
  makeScratch, cleanupScratch, seed, startServer, runLoad,
  peakMemory, fmtMem, fmtLatency, fmtPct, table,
} from './lib/harness.mjs';

const PORT = Number(process.env.LOAD_PORT || 4482);
const DURATION = Number(process.env.LOAD_DURATION || 30);
const LEVELS = [10, 50, 200];
const TICKETS = 500;

const BODIES = [
  { submission_type: 'request', title: '[LOAD] Leaking tap', description: 'Water running continuously in the washroom.', location: 'Hostel A', is_anonymous: true },
  { submission_type: 'complaint', title: '[LOAD] Mess food quality', description: 'Vegetables are frequently undercooked.', location: 'North Mess', is_anonymous: true },
  { submission_type: 'request', title: '[LOAD] Broken light fitting', description: 'The tube light flickers and shuts off.', location: 'Hostel B', is_anonymous: true },
  { submission_type: 'complaint', title: '[LOAD] Registration window', description: 'The notice appeared after the portal closed.', location: 'Registry', is_anonymous: true },
];

async function main() {
  const scratch = makeScratch('s2');
  seed(scratch.dbPath, TICKETS);
  const server = await startServer({ dbPath: scratch.dbPath, port: PORT, label: 's2' });
  const results = [];
  const probes = [];

  try {
    for (const connections of LEVELS) {
      let counter = 0;
      const r = await runLoad({
        base: server.base,
        label: `POST /submissions @ ${connections}`,
        path: '/submissions',
        method: 'POST',
        connections,
        duration: DURATION,
        headers: { 'Content-Type': 'application/json' },
        // setupRequest must return a request *object*; returning a bare string
        // body leaves headers undefined and autocannon throws before it starts.
        buildRequest: (req) => {
          const b = BODIES[counter++ % BODIES.length];
          return {
            ...req,
            path: '/submissions',
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(b),
          };
        },
      });

      // Interleave a single timed GET to see whether a write burst is blocking
      // reads. Done after the burst, then again after a short idle window, so
      // the two can be compared rather than guessed at.
      const during = await timeGet(server.base);
      await new Promise((res) => setTimeout(res, 1500));
      const idle = await timeGet(server.base);

      const mem = peakMemory(server.samples);
      results.push({ ...r, mem, connections });
      probes.push({ connections, getDuring: during, getIdle: idle });

      console.error(`  done: ${connections} conns -> ${r.reqPerSec.toFixed(0)} writes/s, p95 ${fmtLatency(r.latency.p95)}, err ${fmtPct(r.errorRate)} | GET during=${fmtLatency(during)} idle=${fmtLatency(idle)}`);
    }

    const written = (await (await fetch(`${server.base}/submissions?includeClosed=true`)).json()).length;
    const rows = results.map((r) => [
      String(r.connections), `${r.reqPerSec.toFixed(0)}`,
      fmtLatency(r.latency.p50), fmtLatency(r.latency.p95), fmtLatency(r.latency.p99),
      String(r.totalRequests), fmtPct(r.errorRate), fmtMem(r.mem?.peak),
    ]);

    const report = [
      'SCENARIO 2 — WRITE LOAD: POST /submissions',
      `${DURATION}s per level, seeded with ${TICKETS} tickets`,
      '',
      table(['conns', 'writes/s', 'p50', 'p95', 'p99', 'reqs', 'err%', 'RSS peak'], rows),
      '',
      'Does the name-masking step slow concurrent GET requests?',
      ...probes.map((p) => `  ${String(p.connections).padStart(3)} writers -> GET after burst ${fmtLatency(p.getDuring).padStart(10)}, GET after 1.5s idle ${fmtLatency(p.getIdle)}`),
      '',
      `Rows visible after the run: ${written} (seed ${TICKETS} + writes).`,
      'Redaction (compromise) and the SQLite write both run synchronously on the',
      "server's single event loop, so write bursts and reads contend directly.",
    ].join('\n');

    console.log(report);
  } finally {
    await server.stop();
    cleanupScratch(scratch);
  }
}

async function timeGet(base) {
  const started = process.hrtime.bigint();
  await fetch(`${base}/submissions`);
  return Number(process.hrtime.bigint() - started) / 1e6;
}

main().catch((err) => { console.error(err); process.exit(1); });