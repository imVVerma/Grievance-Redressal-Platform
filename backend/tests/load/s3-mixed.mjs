// Scenario 3 — mixed read/write, 90% GET /submissions and 10% POST /submissions.
//
// The production shape of this app: almost everyone browses, a few file
// something. Compared against the pure-read and pure-write runs this shows what
// a 10% write share does to the read percentiles.

import {
  makeScratch, cleanupScratch, seed, startServer, runLoad,
  peakMemory, fmtMem, fmtLatency, fmtPct, fmtBytes, table,
} from './lib/harness.mjs';

const PORT = Number(process.env.LOAD_PORT || 4483);
const DURATION = Number(process.env.LOAD_DURATION || 60);
const CONNECTIONS = 50;
const TICKETS = Number(process.env.LOAD_TICKETS || 5000);

const WRITE_BODIES = [
  { submission_type: 'request', title: '[LOAD] Broken light fitting', description: 'The tube light flickers and shuts off.', location: 'Hostel B', is_anonymous: true },
  { submission_type: 'complaint', title: '[LOAD] Billing not itemised', description: 'The monthly statement shows a total but no breakdown.', location: 'Accounts', is_anonymous: true },
];

async function main() {
  const scratch = makeScratch('s3');
  seed(scratch.dbPath, TICKETS);
  const server = await startServer({ dbPath: server_base(scratch), port: PORT, label: 's3' });

  try {
    let counter = 0;
    // 9 of every 10 requests read, 1 in 10 writes. The split is done by
    // counting rather than by two autocannon instances so both share the same
    // connection pool and the read/write contention is real.
    const r = await runLoad({
      base: server.base,
      label: 'mixed 90/10',
      path: '/submissions',
      connections: CONNECTIONS,
      duration: DURATION,
      headers: { 'Content-Type': 'application/json' },
      buildRequest: (req) => {
        const n = counter++;
        const isWrite = n % 10 === 0;
        const body = isWrite ? JSON.stringify(WRITE_BODIES[n % WRITE_BODIES.length]) : undefined;
        return {
          ...req,
          path: '/submissions',
          method: isWrite ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json' },
          body: isWrite ? body : '',
        };
      },
    });

    const mem = peakMemory(server.samples);
    const rows = [[
      `${CONNECTIONS}`, `${r.reqPerSec.toFixed(0)}`,
      fmtLatency(r.latency.p50), fmtLatency(r.latency.p95), fmtLatency(r.latency.p99),
      String(r.totalRequests), fmtBytes(r.throughputBytesPerSec), fmtPct(r.errorRate), fmtMem(mem?.peak),
    ]];

    const report = [
      'SCENARIO 3 — MIXED 90% GET / 10% POST',
      `${CONNECTIONS} connections, ${DURATION}s, ${TICKETS} seeded tickets`,
      '',
      table(['conns', 'req/s', 'p50', 'p95', 'p99', 'reqs', 'bytes/s', 'err%', 'RSS peak'], rows),
      '',
      'Compare p50/p95 against Scenario 1 (pure read) at the same size: the',
      'delta is the cost of a 10% write share on the read path.',
    ].join('\n');

    console.log(report);
  } finally {
    await server.stop();
    cleanupScratch(scratch);
  }
}

// Kept separate so the scratch path is obviously the throwaway one.
function server_base(scratch) {
  return scratch.dbPath;
}

main().catch((err) => { console.error(err); process.exit(1); });