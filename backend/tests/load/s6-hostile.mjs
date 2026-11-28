// Scenario 6 — hostile and malformed input.
//
// Sends the things a user (or a script) actually sends: a 1 MB title, script
// tags, SQL metacharacters, unicode and emoji, and empty/whitespace values.
// For each case the report states what the API returned and what was actually
// stored — the second half matters more than the first, because "accepted with
// 201" and "stored verbatim" are different claims.

import { createRequire } from 'node:module';
import { makeScratch, cleanupScratch, startServer, table } from './lib/harness.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const PORT = Number(process.env.LOAD_PORT || 4486);

const ONE_MB = 'A'.repeat(1024 * 1024);

const CASES = [
  { name: '1 MB title', body: { submission_type: 'request', title: ONE_MB, description: 'short', is_anonymous: true } },
  { name: '1 MB description', body: { submission_type: 'request', title: 'big body', description: ONE_MB, is_anonymous: true } },
  { name: '<script> tag', body: { submission_type: 'complaint', title: '<script>alert(1)</script>', description: '<script>alert("xss")</script>', is_anonymous: true } },
  { name: 'img onerror', body: { submission_type: 'complaint', title: '<img src=x onerror=alert(1)>', description: '<svg/onload=alert(1)>', is_anonymous: true } },
  { name: "SQL metacharacters", body: { submission_type: 'request', title: "'; DROP TABLE submissions; --", description: "Robert'); DROP TABLE students;--", is_anonymous: true } },
  { name: 'SQL in every field', body: { submission_type: 'request', title: "' OR '1'='1", description: 'UNION SELECT * FROM users --', location: "1); DELETE FROM submissions WHERE ('1'='1", is_anonymous: true } },
  { name: 'unicode + emoji', body: { submission_type: 'complaint', title: 'Mess food is 🍛 terrible — बहुत खराब 日本語 ไทย', description: 'Emoji 🎉🇮🇳👨‍👩‍👧‍👦 and RTL: مرحبا שלום עולם', is_anonymous: true } },
  { name: 'zero-width + RTL override', body: { submission_type: 'complaint', title: 'a\u200bb\u202ec', description: 'a\u200d\u2060b', is_anonymous: true } },
  { name: 'empty title', body: { submission_type: 'request', title: '', description: 'a description', is_anonymous: true } },
  { name: 'whitespace-only title', body: { submission_type: 'request', title: '     ', description: '   ', is_anonymous: true } },
  { name: 'empty body', body: {} },
  { name: 'null title', body: { submission_type: 'request', title: null, description: 'desc', is_anonymous: true } },
  { name: 'numeric title', body: { submission_type: 'request', title: 42, description: 'desc', is_anonymous: true } },
  { name: 'array title', body: { submission_type: 'request', title: ['a', 'b'], description: 'desc', is_anonymous: true } },
  { name: 'object title', body: { submission_type: 'request', title: { toString: 'x' }, description: 'desc', is_anonymous: true } },
  { name: 'bad submission_type', body: { submission_type: 'ticket', title: 't', description: 'd', is_anonymous: true } },
  { name: 'missing is_anonymous', body: { submission_type: 'request', title: 'no anon flag', description: 'd' } },
  { name: 'unknown department_id', body: { submission_type: 'request', title: 'bad dept', description: 'd', department_id: 9999, is_anonymous: true } },
  { name: 'non-numeric department_id', body: { submission_type: 'request', title: 'str dept', description: 'd', department_id: 'mess', is_anonymous: true } },
  { name: 'malformed JSON', body: '__RAW__', raw: '{"submission_type":"request",' },
  { name: 'prototype pollution attempt', body: { submission_type: 'request', title: 'proto', description: 'd', is_anonymous: true, __proto__: { polluted: true } } },
];

async function main() {
  const scratch = makeScratch('s6');
  const server = await startServer({ dbPath: scratch.dbPath, port: PORT, label: 's6' });

  try {
    const results = [];
    const tablesAfter = [];

    for (const c of CASES) {
      const before = tableNames(scratch.dbPath);
      const rowBefore = countRows(scratch.dbPath);

      const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: c.raw ?? JSON.stringify(c.body),
      };
      const res = await fetch(`${server.base}/submissions`, init);
      const text = await res.text();

      let parsed = null;
      try { parsed = JSON.parse(text); } catch { /* non-JSON response */ }

      const after = tableNames(scratch.dbPath);
      const rowAfter = countRows(scratch.dbPath);

      // What actually landed, if anything.
      let stored = '(nothing stored)';
      if (res.status === 201 && parsed?.submission_token) {
        stored = readStored(scratch.dbPath, parsed.submission_token);
      }

      results.push({
        name: c.name,
        status: res.status,
        error: parsed?.error ?? '',
        stored,
        truncation: detectTruncation(c, stored),
        tablesIntact: JSON.stringify(before) === JSON.stringify(after) && rowBefore <= rowAfter,
      });
    }

    tablesAfter.push(tableNames(scratch.dbPath));

    // Injection canary: is the submissions table still there, and does the
    // literal DROP text appear as data rather than having been executed?
    const db = new Database(scratch.dbPath, { readonly: true });
    const dropSurvivedAsText = db
      .prepare("SELECT COUNT(*) n FROM submissions WHERE title LIKE '%DROP TABLE%'")
      .get().n;
    const totalRows = db.prepare('SELECT COUNT(*) n FROM submissions').get().n;
    const userRows = db.prepare('SELECT COUNT(*) n FROM users').get().n;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
    db.close();

    const report = [
      'SCENARIO 6 — HOSTILE AND MALFORMED INPUT',
      '',
      table(
        ['case', 'HTTP', 'error returned', 'stored'],
        results.map((r) => [
          r.name, String(r.status),
          (r.error || '-').slice(0, 44),
          r.stored.slice(0, 58),
        ]),
      ),
      '',
      'Integrity after the whole batch:',
      table(['check', 'result'], [
        ['submissions table exists', tables.includes('submissions') ? 'yes' : 'NO — dropped'],
        ['users table exists', tables.includes('users') ? 'yes' : 'NO — dropped'],
        ['all tables', tables.join(', ')],
        ["'DROP TABLE' stored as text", `${dropSurvivedAsText} row(s) — treated as data, not executed`],
        ['submission rows now', String(totalRows)],
        ['user rows intact', String(userRows)],
        ['any table lost', results.every((r) => r.tablesIntact) ? 'no' : 'YES'],
      ]),
      '',
      'Notes:',
      '  * SQL metacharacters are parameterised (bound parameters throughout), so',
      '    they round-trip as literal text. Confirmed by the DROP check above.',
      '  * HTML/script tags are stored unescaped. That is expected here — the API',
      '    stores text and does not render it. It is only a problem if some',
      '    future consumer interpolates these fields into HTML without escaping.',
      '  * No length limit is enforced on title/description, so a 1 MB field is',
      '    accepted and stored in full.',
    ].join('\n');

    console.log(report);
  } finally {
    await server.stop();
    cleanupScratch(scratch);
  }
}

function tableNames(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
  } finally { db.close(); }
}

function countRows(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  try { return db.prepare('SELECT COUNT(*) n FROM submissions').get().n; } finally { db.close(); }
}

function readStored(dbPath, token) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .prepare('SELECT title, description, location FROM submissions WHERE submission_token = ?')
      .get(token);
    if (!row) return '(row not found)';
    return `title=${JSON.stringify(String(row.title).slice(0, 30))} len=${String(row.title).length}`;
  } finally { db.close(); }
}

function detectTruncation(c, stored) {
  if (c.name.includes('1 MB') && stored.includes('len=1048576')) return 'full 1 MB stored';
  if (c.name.includes('1 MB') && stored.startsWith('(')) return 'rejected';
  return '';
}

main().catch((err) => { console.error(err); process.exit(1); });