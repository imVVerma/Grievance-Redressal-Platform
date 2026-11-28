// Driver for the whole stress suite.
//
// Runs each scenario as its own process, in order, writing each one's plain-text
// report into results/ as soon as it finishes. Writing incrementally is the
// point: a run this long should not lose finished work because a later scenario
// crashed, and results must not depend on /tmp surviving.
//
//   node run-all.mjs          all seven
//   node run-all.mjs s1 s4    a subset
//
// Every scenario manages its own throwaway database copy and port, so they can
// be run individually too:  node s3-mixed.mjs

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(here, 'results');

const SCENARIOS = [
  ['s1', 's1-read-load.mjs'],
  ['s2', 's2-write-load.mjs'],
  ['s3', 's3-mixed.mjs'],
  ['s4', 's4-status-race.mjs'],
  ['s5', 's5-login.mjs'],
  ['s6', 's6-hostile.mjs'],
  ['s7', 's7-database.mjs'],
];

const wanted = process.argv.slice(2);
const selected = wanted.length
  ? SCENARIOS.filter(([id]) => wanted.includes(id))
  : SCENARIOS;

if (!existsSync(RESULTS)) mkdirSync(RESULTS, { recursive: true });

function run(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ['--max-old-space-size=3072', join(here, file)], {
      cwd: here,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Each scenario picks its own port via LOAD_PORT, but a stale one from a
      // killed run would collide, so each gets a distinct value here.
      env: { ...process.env, LOAD_PORT: String(Number(process.env.LOAD_PORT_BASE || 4500) + SCENARIOS.findIndex(([, f]) => f === file) * 2) },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('exit', (code) => resolve({ code, out, err, secs: (Date.now() - started) / 1000 }));
  });
}

(async () => {
  const summary = [];
  for (const [id, file] of selected) {
    console.error(`\n>>> ${id} (${file}) starting`);
    const r = await run(file);
    writeFileSync(join(RESULTS, `${id}.txt`), r.out || '(no report produced)');
    if (r.err) writeFileSync(join(RESULTS, `${id}.stderr.txt`), r.err);
    console.error(`>>> ${id} exit=${r.code} in ${r.secs.toFixed(0)}s`);
    summary.push({ id, code: r.code, secs: r.secs, bytes: r.out.length });
  }
  writeFileSync(join(RESULTS, '_summary.json'), JSON.stringify(summary, null, 2));
  console.error('\nall done');
})();