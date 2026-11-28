// Scenario 4 — 20 simultaneous PATCH /submissions/:id/status on one ticket.
//
// The status machine is strictly one step at a time, enforced in code and by a
// CHECK constraint. Firing 20 identical transitions at the same instant should
// therefore produce exactly one 200 and nineteen refusals, and leave the ticket
// at a single well-defined status with one history row per accepted step.
//
// If more than one request succeeds, the gate has a read-then-write race: the
// handler reads the current status to decide whether the transition is legal,
// and two handlers can both read the old value before either writes.

import { createRequire } from 'node:module';
import { makeScratch, cleanupScratch, startServer, login, table } from './lib/harness.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const PORT = Number(process.env.LOAD_PORT || 4484);
const RACERS = Number(process.env.LOAD_RACERS || 20);

async function main() {
  const scratch = makeScratch('s4');
  const server = await startServer({ dbPath: scratch.dbPath, port: PORT, label: 's4' });

  try {
    // Admin can perform every transition, so the race is about concurrency
    // rather than about permissions.
    const { cookie, status } = await login(server.base, 'admin@uni.edu', 'admin-demo');
    if (status !== 200) throw new Error(`admin login failed: ${status}`);

    const mk = async (body) => (await (await fetch(`${server.base}/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    })).json());

    // A ticket at 'submitted', so 'acknowledged' is the one legal move.
    const ticket = await mk({
      submission_type: 'request',
      title: '[RACE] Simultaneous transition test',
      description: 'Twenty handlers race to move this to acknowledged.',
      location: 'Hostel A',
      is_anonymous: true,
      department_id: 1,
    });

    const before = state(scratch.dbPath, ticket.id);

    // All 20 released together with Promise.all: the point is to have them in
    // flight simultaneously, not merely close in sequence.
    const started = Date.now();
    const responses = await Promise.all(
      Array.from({ length: RACERS }, (_, i) =>
        fetch(`${server.base}/submissions/${ticket.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ new_status: 'acknowledged', reason: `racer ${i}` }),
        }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))
      )
    );
    const elapsed = Date.now() - started;

    const ok = responses.filter((r) => r.status === 200);
    const refused = responses.filter((r) => r.status !== 200);
    const byStatus = {};
    for (const r of responses) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    const after = state(scratch.dbPath, ticket.id);

    // Second race: 20 attempts to skip two steps at once.
    const skip = await mk({
      submission_type: 'complaint',
      title: '[RACE] Invalid transition test',
      description: 'Twenty handlers try to skip straight to resolved.',
      is_anonymous: true,
    });
    const invalid = await Promise.all(
      Array.from({ length: RACERS }, () =>
        fetch(`${server.base}/submissions/${skip.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ new_status: 'resolved', reason: 'skip the workflow' }),
        }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))
      )
    );
    const invalidOk = invalid.filter((r) => r.status === 200);
    const afterInvalid = state(scratch.dbPath, skip.id);

    const sampleRefusal = refused[0]?.body?.error ?? '(none)';
    const chainOk = after.chain === 'submitted -> acknowledged';

    const report = [
      `SCENARIO 4 — ${RACERS} SIMULTANEOUS PATCH /status ON ONE TICKET`,
      '',
      table(['check', 'expected', 'actual'], [
        ['200 responses', '1', String(ok.length)],
        ['non-200 responses', String(RACERS - 1), String(refused.length)],
        ['status codes', '1x200 + rest refused', Object.entries(byStatus).map(([k, v]) => `${k}x${v}`).join(', ')],
        ['status before', 'submitted', before.status],
        ['status after', 'acknowledged', after.status],
        ['history rows before', '1 (opening only)', String(before.history)],
        ['history rows after', '2 (opening + one step)', String(after.history)],
        ['history chain', 'submitted -> acknowledged', after.chain],
        ['duplicate history rows', '0', String(after.duplicates)],
        ['wall clock for all 20', '-', `${elapsed} ms`],
      ]),
      '',
      `Refusal message: ${sampleRefusal}`,
      '',
      `Second race — ${RACERS} attempts to skip submitted -> resolved:`,
      table(['check', 'expected', 'actual'], [
        ['200 responses', '0', String(invalidOk.length)],
        ['status after', 'submitted (unchanged)', afterInvalid.status],
        ['history rows after', '1 (opening only)', String(afterInvalid.history)],
      ]),
      '',
      `VERDICT: ${ok.length === 1 && after.status === 'acknowledged' && after.history === 2 && chainOk && invalidOk.length === 0
        ? 'PASS — exactly one winner, history consistent, no double-advance'
        : 'FAIL — more than one transition was accepted, or history diverged'}`,
    ].join('\n');

    console.log(report);
  } finally {
    await server.stop();
    cleanupScratch(scratch);
  }
}

/** Read the ticket and its history straight from the scratch database. */
function state(dbPath, id) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT status FROM submissions WHERE submission_id = ?').get(id);
    const history = db
      .prepare('SELECT old_status, new_status FROM status_history WHERE submission_id = ? ORDER BY history_id')
      .all(id);
    const chain = history.map((h) => h.new_status).join(' -> ');
    // A duplicated (old,new) pair would mean the same step was recorded twice.
    const seen = new Set();
    let duplicates = 0;
    for (const h of history) {
      const key = `${h.old_status}>${h.new_status}`;
      if (seen.has(key)) duplicates++;
      seen.add(key);
    }
    return { status: row?.status, history: history.length, chain, duplicates };
  } finally {
    db.close();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });