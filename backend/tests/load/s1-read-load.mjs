// Scenario 1 — read load on GET /submissions.
//
// Grid: 4 callers (signed out, hostel staff, triage, admin) x 3 dataset sizes
// (100 / 5,000 / 50,000) x 50 connections x 30s.
//
// The point of the matrix is the interaction between two variables: dataset
// size (payload size, and whether the response is a single unbounded array) and
// caller role (how many rows the SQL scope lets through).

import {
  makeScratch, cleanupScratch, seed, startServer, login, runLoad,
  peakMemory, fmtMem, fmtLatency, fmtPct, fmtBytes, table,
} from './lib/harness.mjs';

const PORT = Number(process.env.LOAD_PORT || 4481);
const DURATION = Number(process.env.LOAD_DURATION || 30);
const CONNECTIONS = 50;
const SIZES = [100, 5000, 50000];
const ROLES = [
  ['signed-out', null],
  ['hostel staff', { email: 'staff.hostel@uni.edu', password: 'hostel-staff-demo' }],
  ['triage', { email: 'triage@uni.edu', password: 'triage-demo' }],
  ['admin', { email: 'admin@uni.edu', password: 'admin-demo' }],
];

async function main() {
  const results = [];
  const payloads = {};

  for (const size of SIZES) {
    const scratch = makeScratch(`s1-${size}`);
    // Grow from empty so the size is the size, not size-plus-whatever-the-file
    // already-had.
    seed(scratch.dbPath, size);
    const server = await startServer({ dbPath: scratch.dbPath, port: PORT, label: `s1-${size}` });

    try {
      for (const [roleName, creds] of ROLES) {
        const headers = {};
        if (creds) {
          const { cookie } = await login(server.base, creds.email, creds.password);
          if (cookie) headers.Cookie = cookie;
        }

        // Payload size and row count, measured once per (role, size).
        //
        // Read as an ArrayBuffer and released immediately: at 50k rows the admin
        // body is ~17 MB and this runs twelve times in one process, so holding
        // the strings would push the harness itself into swap.
        const probe = await fetch(`${server.base}/submissions`, { headers });
        const buf = await probe.arrayBuffer();
        payloads[`${roleName}@${size}`] = {
          bytes: buf.byteLength,
          rows: JSON.parse(Buffer.from(buf).toString('utf8')).length,
        };

        const r = await runLoad({
          base: server.base,
          label: `${roleName} / ${size} rows`,
          path: '/submissions',
          method: 'GET',
          connections: CONNECTIONS,
          duration: DURATION,
          headers,
        });

        const mem = peakMemory(server.samples);
        results.push({ ...r, mem, bytes: payloads[`${roleName}@${size}`].bytes, rows: payloads[`${roleName}@${size}`].rows, size, role: roleName });

        console.error(`  done: ${roleName} / ${size} -> ${r.reqPerSec.toFixed(0)} r/s, p95 ${fmtLatency(r.latency.p95)}, ${payloads[`${roleName}@${size}`].rows} rows`);
        if (r.failed || !server.alive()) {
          console.error(`  !! ${roleName} / ${size}: ${r.failure || 'server exited'} | stderr: ${server.stderr().slice(-400)}`);
        }
      }
    } finally {
      await server.stop();
      cleanupScratch(scratch);
    }
  }

  const rows = results.map((r) => [
    r.role, String(r.size), String(r.connections), `${r.reqPerSec.toFixed(0)}`,
    fmtLatency(r.latency.p50), fmtLatency(r.latency.p95), fmtLatency(r.latency.p99),
    fmtBytes(r.bytes), String(r.rows), fmtPct(r.errorRate), fmtMem(r.mem?.peak),
  ]);

  const report = [
    'SCENARIO 1 — READ LOAD: GET /submissions',
    `${CONNECTIONS} connections, ${DURATION}s per cell`,
    '',
    table(
      ['role', 'rows', 'conns', 'req/s', 'p50', 'p95', 'p99', 'payload', 'n rows', 'err%', 'RSS peak'],
      rows,
    ),
    '',
    'Paginated? No. GET /submissions takes no limit/offset/page parameter and',
    'always returns the entire scoped set as one JSON array in a single',
    'response. The payload column above is the whole response body.',
  ].join('\n');

  console.log(report);
  return { results, payloads };
}

main().catch((err) => { console.error(err); process.exit(1); });