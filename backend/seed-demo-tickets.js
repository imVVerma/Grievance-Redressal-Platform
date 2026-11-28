#!/usr/bin/env node
/**
 * Seed realistic demo tickets for hands-on testing and load testing.
 *
 * Run manually — nothing in the app or the test suite invokes this.
 *
 *   node seed-demo-tickets.js                 ~24 tickets, a hand-picked spread
 *   node seed-demo-tickets.js --count 50000   bulk seed for load testing
 *   node seed-demo-tickets.js --reset         remove only the [DEMO] rows
 *
 * Honours GAP_DB_PATH, so it can be pointed at a throwaway copy of the database
 * and never has to touch the live one:
 *
 *   GAP_DB_PATH=/tmp/gap-load.db node seed-demo-tickets.js --count 50000
 *
 * Every row is recognisable and removable:
 *   * title is prefixed "[DEMO]"
 *   * no personal names anywhere in the generated text, because the point of
 *     this data is to look like the real thing without putting anyone in it
 *   * --reset deletes by that prefix, so hand-written real rows are never at risk
 *
 * History rows are written the way the API writes them: every submission gets an
 * opening 'submitted' row, and a ticket that has moved on gets one further row
 * per step with the matching old_status/new_status pair, in order, so the merged
 * timeline a token lookup builds is the same shape the API would have produced.
 */
const path = require('path');
const crypto = require('crypto');

// Resolved before requiring db.js: db.js reads process.env.GAP_DB_PATH at import
// time, so setting it afterwards would silently open the wrong database.
const DB_PATH = process.env.GAP_DB_PATH || path.join(__dirname, 'gap.db');

const DEMO_PREFIX = '[DEMO]';
const HISTORY_REASONS = {
  acknowledged: 'Acknowledgement recorded.',
  in_progress: 'Work started on this submission.',
  pending_council_review: 'Escalated to the student council for review.',
  resolved: 'Resolution proposed by the department.',
  closed: 'Closure approved after council review.',
};

// The workflow order, mirrored from server.js. A seeded ticket at status N gets
// N history rows, never a gap and never a step out of order.
const STATUS_SEQUENCE = [
  'submitted',
  'acknowledged',
  'in_progress',
  'pending_council_review',
  'resolved',
  'closed',
];

// Three departments, and a slice that belongs to none of them — the unassigned
// rows are triage's queue and are the ones most easily missed when seeding.
const DEPARTMENTS = [
  { id: 1, name: 'Hostel Maintenance' },
  { id: 2, name: 'Mess Committee' },
  { id: 3, name: 'Academic Office' },
  { id: null, name: '(unassigned)' },
];

const CATEGORIES = [
  { id: 1, type: 'request', department_id: 1 },
  { id: 2, type: 'request', department_id: 1 },
  { id: 3, type: 'complaint', department_id: 2 },
  { id: 4, type: 'complaint', department_id: 3 },
];

// Deliberately mundane, non-identifying text. No names, no numbers that look
// like phone numbers, nothing resembling a real complaint.
const SERVICE_REQUESTS = [
  { title: 'Leaking tap in the washroom', description: 'The cold tap has been dripping continuously since the weekend and the floor stays wet.', location: 'Hostel A, Room 214' },
  { title: 'Broken light fitting above the study desk', description: 'The tube light flickers and then shuts off after a few minutes.', location: 'Hostel B, Room 108' },
  { title: 'Ceiling fan not working', description: 'The fan spins but does not change speed and makes a grinding sound.', location: 'Hostel C, Room 302' },
  { title: 'Window latch broken in the study hall', description: 'The latch no longer catches, so the window will not stay shut in the rain.', location: 'Central Library, Reading Room' },
  { title: 'Request for dustbin near the gate', description: 'There is no waste bin at the shuttle stop and paper accumulates daily.', location: 'North Gate, Shuttle Stop' },
  { title: 'Lift out of order on the second floor', description: 'The lift stops between floors and the door takes a while to open.', location: 'Academic Block, Second Floor' },
  { title: 'Cleanliness request for the common corridor', description: 'The corridor is swept in the morning but spills are left through the day.', location: 'Hostel D, Common Corridor' },
  { title: 'Water cooler not dispensing cold water', description: 'The cooler runs but the water comes out at room temperature.', location: 'Hostel A, Ground Floor' },
];

const COMPLAINTS = [
  { title: 'Mess food quality has declined this month', description: 'Vegetables are frequently undercooked and the same preparation repeats daily.', location: 'North Mess Hall' },
  { title: 'Mess timings clash with lecture schedules', description: 'Lunch closes before the last tutorial block ends, so meals are missed.', location: 'South Mess Hall' },
  { title: 'Billing is not itemised on the hostel account', description: 'The monthly statement shows a total but no breakdown of what it covers.', location: 'Accounts Section' },
  { title: 'Registration window closed before the deadline was announced', description: 'The notice appeared after the portal had already stopped accepting entries.', location: 'Examination Cell' },
  { title: 'Duplicate entries on the course registration portal', description: 'Two rows for the same elective appear and only one can be dropped.', location: 'Academic Block, Registry' },
  { title: 'Library returns desk closes too early', description: 'The desk shuts at six but borrowing is permitted until seven.', location: 'Central Library' },
  { title: 'Repeated requests for information go unanswered', description: 'Emails about attendance exemptions receive no reply after two weeks.', location: 'Student Affairs Office' },
  { title: 'Accommodation allocation ignores stated preferences', description: 'The allotted room does not match the preference submitted at admission.', location: 'Student Affairs Office' },
];

const LOCATIONS = [
  'Hostel A, Room 214', 'Hostel B, Room 108', 'Hostel C, Room 302', 'Hostel D, Room 12',
  'Central Library, Reading Room', 'North Mess Hall', 'South Mess Hall', 'North Gate, Shuttle Stop',
  'Academic Block, Second Floor', 'Accounts Section', 'Examination Cell', 'Student Affairs Office',
];

// --- flags ------------------------------------------------------------------

function parseArgs(argv) {
  const args = { count: null, reset: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--count') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) {
        throw new Error(`--count needs a non-negative integer, got ${JSON.stringify(argv[i])}`);
      }
      args.count = n;
    } else if (a.startsWith('--count=')) {
      args.count = Number(a.slice('--count='.length));
    } else if (a === '--reset') {
      args.reset = true;
    } else if (a === '--quiet') {
      args.quiet = true;
    } else if (a === '--help' || a === '-h') {
      console.log(readHelp());
      process.exit(0);
    } else {
      throw new Error(`Unknown flag ${JSON.stringify(a)}. Try --help.`);
    }
  }
  return args;
}

function readHelp() {
  return `
Seed realistic [DEMO] tickets for hands-on and load testing.

  node seed-demo-tickets.js              ~24 hand-spread tickets (default)
  node seed-demo-tickets.js --count 50000  bulk seed, varied, for load tests
  node seed-demo-tickets.js --reset      delete only the [DEMO] rows + history
  node seed-demo-tickets.js --quiet      suppress per-run detail

Honours GAP_DB_PATH (defaults to backend/gap.db) so it can target a copy.
`.trim();
}

// --- generation -------------------------------------------------------------

// A small xorshift PRNG so a given --count produces a stable, repeatable set.
// Math.random would be fine too, but a seed you can reproduce is worth the
// eight lines when the point of the run is "the same 5,000 rows every time".
function makeRandom(seed) {
  let state = seed >>> 0 || 0x9e3779b9;
  return function random() {
    state ^= state << 13; state >>>= 0;
    state ^= state >> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x100000000;
  };
}

function pick(random, arr) {
  return arr[Math.floor(random() * arr.length)];
}

function buildTickets(count, seed = 20260929) {
  const random = makeRandom(seed);
  const tickets = [];

  // Below this size the set is spread deterministically rather than sampled, so
  // a 24-ticket seed is guaranteed to contain every one of the six statuses
  // (a plain random draw silently left pending_council_review out of one run,
  // which made the demo look like the workflow stopped early). Above it, random
  // is the point: the load profile should not be a repeating pattern.
  const SPREAD_LIMIT = 64;
  const spread = count > 0 && count <= SPREAD_LIMIT;

  for (let i = 0; i < count; i++) {
    const asRequest = random() < 0.5;
    const templates = asRequest ? SERVICE_REQUESTS : COMPLAINTS;
    // Cycling through the templates with a random starting offset rather than
    // sampling them keeps the set varied without letting one template appear
    // three times in a row.
    const template = templates[(i + Math.floor(random() * templates.length)) % templates.length];

    // Spread status across the whole sequence rather than piling everything on
    // 'submitted', so the state machine has rows to move and the list view has
    // a realistic mix of badges.
    const status = spread
      ? STATUS_SEQUENCE[i % STATUS_SEQUENCE.length]
      : STATUS_SEQUENCE[Math.floor(random() * STATUS_SEQUENCE.length)];

    // Visibility follows the same default the API applies: requests private,
    // complaints public — then flipped sometimes, so both appear for both types.
    let visibility = asRequest ? 'private' : 'public';
    if (random() < 0.3) visibility = visibility === 'public' ? 'private' : 'public';

    // Unassigned rows stay unassigned — triage's queue.
    const department = pick(random, DEPARTMENTS);

    // A category consistent with the type, falling back to another of the same
    // type if the chosen department has none (the seeded categories only cover
    // some type/department pairs).
    const sameType = CATEGORIES.filter((c) => c.type === (asRequest ? 'request' : 'complaint'));
    const category = sameType.length ? pick(random, sameType) : null;

    tickets.push({
      submission_type: asRequest ? 'request' : 'complaint',
      title: `${DEMO_PREFIX} ${template.title}`,
      description: template.description,
      location: asRequest && template.location ? template.location : pick(random, LOCATIONS),
      category_id: category ? category.id : null,
      department_id: department.id,
      visibility,
      status,
      is_anonymous: 1,
      token: crypto.randomBytes(16).toString('hex'),
      // Spread created_at backwards over ~90 days so ORDER BY created_at DESC
      // is actually doing work and the list is not a single-timestamp block.
      ageMinutes: Math.floor(random() * 90 * 24 * 60),
    });
  }

  return tickets;
}

// --- writing ----------------------------------------------------------------

const db = require('./db');

function sqliteTimestamp(date) {
  // SQLite's CURRENT_TIMESTAMP is 'YYYY-MM-DD HH:MM:SS' in UTC with no zone
  // marker, which is what the API produces, so the seeded rows are written the
  // same way rather than as an ISO string the formatter would then have to
  // guess about.
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function insertTicket(t, now) {
  const created = new Date(now.getTime() - t.ageMinutes * 60 * 1000);
  const createdSql = sqliteTimestamp(created);

  const info = db.prepare(`
    INSERT INTO submissions
      (submission_type, title, description, category_id, department_id, location,
       is_anonymous, submission_token, visibility, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    t.submission_type, t.title, t.description, t.category_id, t.department_id,
    t.location, t.is_anonymous, t.token, t.visibility, t.status, createdSql, createdSql
  );

  const id = info.lastInsertRowid;
  const reached = STATUS_SEQUENCE.indexOf(t.status);

  // Opening row, exactly as POST /submissions writes it.
  db.prepare(`
    INSERT INTO status_history (submission_id, old_status, new_status, reason, changed_at)
    VALUES (?, NULL, 'submitted', 'Initial submission via API', ?)
  `).run(id, createdSql);

  // One row per completed step, in order, so the merged token timeline reads
  // the way an API-driven one would.
  let previous = 'submitted';
  for (let step = 1; step <= reached; step++) {
    const next = STATUS_SEQUENCE[step];
    // Spread the intermediate steps a few hours apart, never landing after now.
    const at = new Date(created.getTime() + step * 6 * 60 * 60 * 1000);
    const atSql = at > now ? createdSql : sqliteTimestamp(at);
    db.prepare(`
      INSERT INTO status_history (submission_id, old_status, new_status, reason, changed_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, previous, next, HISTORY_REASONS[next] || 'Status updated.', atSql);
    previous = next;
  }

  return id;
}

// --reset removes only rows this script created. Keyed on the title prefix, and
// on the history rows that hang off those rows, so a real grievance is never a
// candidate. The id list is materialised first so the delete cannot cascade
// into a row it did not create.
function resetDemo() {
  const ids = db
    .prepare(`SELECT submission_id FROM submissions WHERE title LIKE ?`)
    .all(`${DEMO_PREFIX}%`)
    .map((r) => r.submission_id);

  if (ids.length === 0) {
    return { submissions: 0, status_history: 0, reassignment_history: 0 };
  }

  const removed = db.transaction(() => {
    let history = 0;
    let reassign = 0;
    const delHistory = db.prepare('DELETE FROM status_history WHERE submission_id = ?');
    const delReassign = db.prepare('DELETE FROM reassignment_history WHERE submission_id = ?');
    const delSubmission = db.prepare('DELETE FROM submissions WHERE submission_id = ?');

    for (const id of ids) {
      history += delHistory.run(id).changes;
      reassign += delReassign.run(id).changes;
      delSubmission.run(id);
    }
    return { status_history: history, reassignment_history: reassign };
  });

  const out = removed();
  out.submissions = ids.length;
  return out;
}

// --- main -------------------------------------------------------------------

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const log = (...a) => { if (!args.quiet) console.log(...a); };

  log(`database:  ${DB_PATH}`);

  if (args.reset) {
    const removed = resetDemo();
    log(`\n[DEMO] rows removed`);
    log(`  submissions:         ${removed.submissions}`);
    log(`  status_history:      ${removed.status_history}`);
    log(`  reassignment_history:${removed.reassignment_history}`);
    if (removed.submissions === 0) log('  (nothing to remove)');
    return;
  }

  // The default is the hand-spread set; --count replaces it entirely.
  const count = args.count == null ? 24 : args.count;
  const now = new Date();
  const started = Date.now();
  const tickets = buildTickets(count);

  const ids = db.transaction(() => tickets.map((t) => insertTicket(t, now)))();

  const total = db.prepare('SELECT COUNT(*) n FROM submissions').get().n;
  const demo = db.prepare(`SELECT COUNT(*) n FROM submissions WHERE title LIKE ?`).get(`${DEMO_PREFIX}%`).n;
  const history = db.prepare('SELECT COUNT(*) n FROM status_history').get().n;

  const elapsed = ((Date.now() - started) / 1000).toFixed(2);
  log(`\nseeded ${ids.length} tickets in ${elapsed}s`);
  log(`  submissions:  ${total} total, ${demo} of them [DEMO]`);
  log(`  history rows: ${history}`);
  log(`\n  ${DEMO_PREFIX} prefix means --reset can remove exactly these and nothing else.`);
}

main();