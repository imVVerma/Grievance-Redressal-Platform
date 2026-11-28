// Scenario 7 — database shape: journal mode, indexes, and query plans.
//
// Asks whether the SQL that scopes GET /submissions can use an index, by
// running EXPLAIN QUERY PLAN for each role's scope against a 50,000 row table.
// A plan that ends in "SCAN submissions" is the finding: the listing has to read
// every row and then filter, which is the same shape as the unbounded payload.

import { createRequire } from 'node:module';
import { makeScratch, cleanupScratch, seed, table } from './lib/harness.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const SIZE = Number(process.env.LOAD_TICKETS || 50000);

// The scope fragments, copied from server.js so this stays a question about the
// query the app actually issues. Kept in one place on purpose: if the two drift,
// this report describes a query that no longer runs.
const SCOPES = {
  'signed out': "visibility = 'public'",
  'department_staff': 'department_id = ?',
  triage: null,
  admin: null,
};

function main() {
  const scratch = makeScratch('s7');
  seed(scratch.dbPath, SIZE);

  const db = new Database(scratch.dbPath, { readonly: true });
  try {
    const journal = db.pragma('journal_mode', { simple: true });
    const pageSize = db.pragma('page_size', { simple: true });
    const synchronous = db.pragma('synchronous', { simple: true });
    const total = db.prepare('SELECT COUNT(*) n FROM submissions').get().n;

    const indexes = db
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' ORDER BY tbl_name, name")
      .all()
      // sqlite_autoindex rows have a null sql; name them for the report.
      .map((r) => ({ name: r.name, table: r.tbl_name, sql: r.sql || '(autoindex)' }));

    const columns = db.prepare('PRAGMA table_info(submissions)').all().map((c) => c.name);

    // The statement, exactly as the route builds it.
    const planFor = (label, scope) => {
      const conditions = [];
      const params = [];
      if (scope !== null) {
        conditions.push(scope);
        if (label === 'department_staff') params.push(1);
      }
      conditions.push("status != 'closed'");
      const where = ` WHERE ${conditions.join(' AND ')}`;
      const sql = `SELECT submission_id, submission_type, title, description, category_id,
             department_id, submitted_by, status, location, is_anonymous,
             created_at, updated_at, visibility
        FROM submissions${where}
        ORDER BY created_at DESC`;
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params);
      return { label, scope: scope ?? '(no filter)', where: where.trim(), plan };
    };

    const plans = Object.entries(SCOPES).map(([label, scope]) => planFor(label, scope));

    // Is there any index that could serve the listing at all?
    const usefulIndexes = indexes.filter((i) => !i.name.startsWith('sqlite_autoindex'));
    const supportsListing = usefulIndexes.some((i) =>
      (i.sql || '').includes('created_at') || (i.sql || '').includes('visibility') || (i.sql || '').includes('department_id'),
    );

    // Timing, so the plan is backed by a number rather than only by its text.
    const timings = plans.map((p) => {
      const conditions = [];
      const params = [];
      if (p.scope !== '(no filter)') {
        conditions.push(p.scope);
        if (p.label === 'department_staff') params.push(1);
      }
      conditions.push("status != 'closed'");
      const sql = `SELECT submission_id, title, status, visibility FROM submissions WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`;
      const stmt = db.prepare(sql);
      stmt.all(...params); // warm
      const t0 = process.hrtime.bigint();
      const rows = stmt.all(...params);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      return { label: p.label, rows: rows.length, ms };
    });

    const dbSizeMb = (require('fs').statSync(scratch.dbPath).size) / 1024 / 1024;

    const report = [
      'SCENARIO 7 — DATABASE: JOURNAL MODE, INDEXES, QUERY PLANS',
      '',
      table(['setting', 'value'], [
        ['row count', String(total)],
        ['database file', `${dbSizeMb.toFixed(1)} MB`],
        ['journal_mode', String(journal)],
        ['page_size', String(pageSize)],
        ['synchronous', String(synchronous)],
        ['submissions columns', columns.join(', ')],
      ]),
      '',
      'Indexes present:',
      table(['table', 'index', 'definition'], indexes.map((i) => [i.table, i.name, String(i.sql).slice(0, 72)])),
      '',
      `Any index usable for the listing (created_at / visibility / department_id)? ${supportsListing ? 'yes' : 'NO'}`,
      '',
      'EXPLAIN QUERY PLAN for GET /submissions, per role:',
      ...plans.flatMap((p) => [
        `  ${p.label}  ${p.where}`,
        ...p.plan.map((step) => `      ${step.detail}`),
        '',
      ]),
      table(['role', 'rows returned', 'query time'], timings.map((t) => [t.label, String(t.rows), `${t.ms.toFixed(1)} ms`])),
    ].join('\n');

    console.log(report);
  } finally {
    db.close();
    cleanupScratch(scratch);
  }
}

main();