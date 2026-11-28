// Shared harness for the load/stress suite.
//
// Every scenario in this directory runs against a *copy* of the database on a
// spare port, started as a separate process with GAP_DB_PATH pointed at that
// copy. Nothing here opens the live gap.db for writing, and the harness proves
// it by fingerprinting the live database before and after the whole run.
//
// This mirrors tests/lib/server.mjs deliberately rather than importing it: that
// module owns the test server's lifecycle and is not a general-purpose library,
// and a load runner needs different knobs (RSS sampling, arbitrary fixture
// sizes, longer run times).

import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// This file lives at backend/tests/load/lib/, so the backend root is three
// levels up, not two.
export const BACKEND_DIR = join(here, '..', '..', '..');
const LIVE_DB = join(BACKEND_DIR, 'gap.db');
const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

/** Checksum of every row of every table. Detects writes, not just mtime. */
export function fingerprint(dbPath = LIVE_DB) {
  if (!existsSync(dbPath)) return 'missing';
  const db = new Database(dbPath, { readonly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    const hash = createHash('sha256');
    for (const table of tables) {
      hash.update(`\n#${table}\n`);
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      const order = cols.length && cols.includes('submission_id') ? ' ORDER BY ' + cols.join(', ') : '';
      for (const row of db.prepare(`SELECT * FROM ${table}${order}`).all()) {
        hash.update(JSON.stringify(row) + '\n');
      }
    }
    return hash.digest('hex');
  } finally {
    db.close();
  }
}

/**
 * A scratch directory holding one throwaway copy of the database.
 * The copy is taken from the live file so the schema and the seeded staff
 * accounts are real, but every write lands in the copy.
 */
export function makeScratch(name) {
  const dir = mkdtempSync(join(tmpdir(), `gap-load-${name}-`));
  const dbPath = join(dir, 'gap.db');
  copyFileSync(LIVE_DB, dbPath);
  return { dir, dbPath };
}

export function cleanupScratch(scratch) {
  if (scratch?.dir) {
    try { rmSync(scratch.dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/** Seed demo tickets into the scratch copy by running the real seeder. */
export function seed(dbPath, count) {
  execFileSync(process.execPath, [join(BACKEND_DIR, 'seed-demo-tickets.js'), '--count', String(count), '--quiet'], {
    env: { ...process.env, GAP_DB_PATH: dbPath },
    stdio: 'pipe',
  });
}

/** Start the API against `dbPath` on `port`, sampling RSS while it runs. */
export async function startServer({ dbPath, port, label = 'server' }) {
  const child = spawn(process.execPath, [join(BACKEND_DIR, 'server.js')], {
    env: { ...process.env, GAP_DB_PATH: dbPath, PORT: String(port), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  let stdout = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.stdout.on('data', (d) => { stdout += d.toString(); });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: server did not start in 20s\n${stderr}`)), 20_000);
    child.stdout.on('data', (d) => {
      if (d.toString().includes('running on')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`${label}: exited ${code}\n${stderr}`)); });
  });

  const samples = [];
  const sample = () => {
    const rss = readRss(child.pid);
    if (rss != null) samples.push(rss);
  };
  sample();
  const interval = setInterval(sample, 500);

  return {
    base: `http://localhost:${port}`,
    port,
    pid: child.pid,
    samples,
    stderr: () => stderr,
    stdout: () => stdout,
    alive: () => child.exitCode === null,
    async stop() {
      clearInterval(interval);
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    },
  };
}

/** RSS of a pid in bytes, read from /proc (Linux only; null elsewhere). */
export function readRss(pid) {
  try {
    const statm = require('fs').readFileSync(`/proc/${pid}/statm`, 'utf8');
    const pages = Number(statm.split(' ')[1]);
    return pages * 4096;
  } catch {
    return null;
  }
}

export function peakMemory(samples) {
  if (!samples.length) return null;
  const peak = Math.max(...samples);
  const start = samples[0];
  return { start, peak, growth: peak - start };
}

/** Sign in and return { status, cookie } for use with fetch. */
export async function login(base, email, password) {
  const res = await fetch(`${base}/staff/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, cookie, body: await res.json().catch(() => null) };
}

/**
 * autocannon reports a fixed percentile ladder (p1, p2_5, p10, p25, p50, p75,
 * p90, p97_5, p99...) rather than arbitrary percentiles, so p95 has to be
 * interpolated. It is reported because it is the percentile most load-test
 * thresholds are written against.
 */
function percentile(result, target) {
  const ladder = [
    [0.001, 'p0_001'], [0.01, 'p0_01'], [0.1, 'p0_1'], [1, 'p1'], [2.5, 'p2_5'],
    [10, 'p10'], [25, 'p25'], [50, 'p50'], [75, 'p75'], [90, 'p90'],
    [97.5, 'p97_5'], [99, 'p99'], [99.9, 'p99_9'], [99.99, 'p99_99'], [99.999, 'p99_999'],
  ];
  for (const [p, key] of ladder) {
    if (target <= p) return result.latency[key];
  }
  return result.latency.max;
}

/**
 * Run one autocannon scenario and return a normalised result.
 * `buildRequest` receives (i) the request index so a caller can vary bodies.
 */
export async function runLoad({
  base,
  label,
  path = '/',
  method = 'GET',
  connections = 50,
  duration = 30,
  headers = {},
  body = null,
  buildRequest = null,
  expectStatus = null,
}) {
  const autocannon = (await import('autocannon')).default;

  const instance = autocannon({
    url: `${base}${path}`,
    connections,
    duration,
    headers,
    method,
    ...(buildRequest
      ? { requests: [{ setupRequest: (req) => buildRequest(req) }] }
      : body
        ? { body }
        : {}),
  });

  let result;
  try {
    result = await new Promise((resolve, reject) => {
      instance.on('error', reject);
      instance.on('done', resolve);
    });
  } catch (err) {
    // A reset or a dead server is a *result*, not a crash of the suite: the
    // interesting case is the 50k cell where the server stops answering.
    return {
      label, connections, duration,
      failed: true, failure: `${err.cause?.code || err.code || err.message}`,
      reqPerSec: 0,
      latency: { p50: null, p95: null, p99: null, max: null, avg: null },
      throughputBytesPerSec: 0,
      totalRequests: 0, nonSuccess: 0, errors: 1, timeouts: 0, errorRate: 1,
      expectStatus,
    };
  }

  const total = result.requests.total || 0;
  const nonSuccess = result.non2xx || 0;
  const errors = result.errors || 0;
  const timeouts = result.timeouts || 0;

  return {
    label,
    connections,
    duration,
    reqPerSec: result.requests.average,
    latency: {
      p50: result.latency.p50,
      p95: percentile(result, 95),
      p99: result.latency.p99,
      max: result.latency.max,
      avg: result.latency.average,
    },
    throughputBytesPerSec: result.throughput.average,
    totalRequests: total,
    nonSuccess,
    errors,
    timeouts,
    errorRate: total ? (nonSuccess + errors + timeouts) / total : 0,
    expectStatus,
  };
}

export function fmtMem(bytes) {
  if (bytes == null) return 'n/a';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtLatency(ms) {
  if (ms == null) return 'n/a';
  return `${ms.toFixed(1)} ms`;
}

export function fmtPct(n) {
  return `${(n * 100).toFixed(2)}%`;
}

export function fmtBytes(n) {
  if (n == null) return 'n/a';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** Write a table with fixed column widths. rows = array of arrays. */
export function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ');
  const out = [line(headers), widths.map((w) => '-'.repeat(w)).join('  ')];
  for (const r of rows) out.push(line(r));
  return out.join('\n');
}

/** Ensure the output directory exists. */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export { LIVE_DB };