/**
 * Visibility scoping on GET /submissions, plus the defaulting rules on
 * POST /submissions.
 *
 * The fixture matrix below is built explicitly and read back by id, because
 * every assertion here is a question about *who can see which row*. Asserting
 * on counts would pass just as happily if the wrong rows were swapped for the
 * right number of wrong rows.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, post, patch, allJars, createSubmission, rowByToken, readDb, writeDb, login, require } from './lib/harness.mjs';

export default async function run(t) {
  const jars = await allJars();

  // A private row is only interesting against a public one in the same
  // department, and the closed ones are here so the closed-filter assertions
  // have something to hide. department_id 1 and 2 are the seeded hostel and
  // finance departments; STAFF.dept belongs to 1.
  const fixtures = {
    publicDept1: await createSubmission({ submission_type: 'complaint', department_id: '1' }),
    privateDept1: await createSubmission({ submission_type: 'request', department_id: '1' }),
    publicDept2: await createSubmission({ submission_type: 'complaint', department_id: '2' }),
    privateDept2: await createSubmission({ submission_type: 'request', department_id: '2' }),
    publicDept3: await createSubmission({ submission_type: 'complaint', department_id: '3' }),
    privateDept3: await createSubmission({ submission_type: 'request', department_id: '3' }),
    publicNone: await createSubmission({ submission_type: 'complaint' }),
    privateNone: await createSubmission({ submission_type: 'request' }),
    publicClosed: await createSubmission({ submission_type: 'complaint', department_id: '1' }),
  };

  // Closed by walking the real status sequence rather than by writing the status
  // directly, so the fixture is a genuinely closed submission — history rows and
  // all — instead of a row that merely claims to be.
  await closeThroughTheApi(fixtures.publicClosed, jars.admin);

  const ids = (rows) => rows.map((r) => r.submission_id);
  const seen = (rows, row) => ids(rows).includes(row.submission_id);
  const has = (rows) => Boolean(rows && rows.status === 200 && Array.isArray(rows.data));

  /**
   * A department_staff account with department_id NULL, signed in.
   *
   * Created against the test database directly because no seeded demo account
   * has this shape, and it is the only way to assert that the scope SQL fails
   * closed for an unassigned staff member: `department_id = ?` bound to NULL is
   * never true in SQLite, so such an account must see nothing at all.
   */
  async function departmentLessStaffJar() {
    const bcrypt = require('bcrypt');
    const password = 'orphan-staff-demo';
    const db = writeDb();
    try {
      db.prepare('DELETE FROM users WHERE email = ?').run('orphan.staff@uni.edu');
      db.prepare(
        `INSERT INTO users (name, email, password_hash, role, department_id)
         VALUES (?, ?, ?, 'department_staff', NULL)`
      ).run('Orphan Staff', 'orphan.staff@uni.edu', bcrypt.hashSync(password, 10));
    } finally {
      db.close();
    }
    return login('orphan.staff@uni.edu', password);
  }

  // --- POST /submissions: defaulting and validation -------------------------
  t.section('POST /submissions defaults visibility from submission_type');

  {
    const complaint = await post('/submissions', { submission_type: 'complaint', title: 'def c', description: 'd' });
    const request = await post('/submissions', { submission_type: 'request', title: 'def r', description: 'd' });
    t.ok('a complaint defaults to public', (await rowByToken(complaint.data.submission_token))?.visibility === 'public');
    t.ok('a request defaults to private', (await rowByToken(request.data.submission_token))?.visibility === 'private');
  }

  t.section('POST /submissions accepts an explicit visibility either way');

  {
    const forcedPrivate = await post('/submissions', { submission_type: 'complaint', title: 'f p', description: 'd', visibility: 'private' });
    const forcedPublic = await post('/submissions', { submission_type: 'request', title: 'f pub', description: 'd', visibility: 'public' });
    t.ok('a complaint can be forced private', (await rowByToken(forcedPrivate.data.submission_token))?.visibility === 'private');
    t.ok('a request can be forced public', (await rowByToken(forcedPublic.data.submission_token))?.visibility === 'public');
  }

  t.section('POST /submissions rejects anything outside the vocabulary');

  {
    const before = readDb().prepare('SELECT COUNT(*) n FROM submissions').get().n;
    for (const bad of ['', 'PUBLIC', 'Private', 'secret', 1, true, null, ['public']]) {
      const res = await post('/submissions', { submission_type: 'complaint', title: 'bad', description: 'd', visibility: bad });
      t.ok(`visibility ${JSON.stringify(bad)} is rejected with 400`, res.status === 400, `got ${res.status}`);
    }
    // The point of asserting the count: a handler that validated the field after
    // inserting would return 400 and still leave the row behind, so the status
    // code alone proves nothing about whether anything was written.
    const after = readDb().prepare('SELECT COUNT(*) n FROM submissions').get().n;
    t.ok('a rejected visibility wrote no row', after === before, `${before} -> ${after}`);
  }

  // --- the listing, per role ------------------------------------------------
  t.section('unauthenticated callers see public rows only');

  {
    const res = await get('/submissions');
    t.ok('the anonymous listing is a 200 array', has(res), res.status);
    t.ok('a public row is present', seen(res.data, fixtures.publicDept1));
    t.ok('a private row assigned to dept 1 is absent', !seen(res.data, fixtures.privateDept1));
    t.ok('a private row assigned to dept 2 is absent', !seen(res.data, fixtures.privateDept2));
    t.ok('a private unassigned row is absent', !seen(res.data, fixtures.privateNone));
    t.ok('a public unassigned row is present', seen(res.data, fixtures.publicNone));
    t.ok('the closed public row is absent by default', !seen(res.data, fixtures.publicClosed));

    // Nothing private anywhere in the payload, not merely absent from the ids.
    const body = JSON.stringify(res.data);
    for (const key of ['privateDept1', 'privateDept2', 'privateNone']) {
      t.ok(`no trace of ${key} in the response body`, !body.includes(fixtures[key].title));
    }
  }

  t.section('department staff see only their own department');

  {
    const res = await get('/submissions', jars.dept);
    t.ok('their own department private row is present', seen(res.data, fixtures.privateDept1), ids(res.data).join(','));
    t.ok('their own department public row is present', seen(res.data, fixtures.publicDept1));
    // The change from the old rule: another department's PUBLIC row is no
    // longer widened in. Seeing the public feed is the anonymous view's job.
    t.ok('another department public row is absent', !seen(res.data, fixtures.publicDept2), ids(res.data).join(','));
    t.ok('another department private row is absent', !seen(res.data, fixtures.privateDept2));
    t.ok('a third department public row is absent', !seen(res.data, fixtures.publicDept3), ids(res.data).join(','));
    t.ok('a third department private row is absent', !seen(res.data, fixtures.privateDept3));
    t.ok('an unassigned public row is absent', !seen(res.data, fixtures.publicNone), ids(res.data).join(','));
    t.ok('an unassigned private row is absent', !seen(res.data, fixtures.privateNone));
    t.ok('a closed row is absent by default', !seen(res.data, fixtures.publicClosed));
    // Stated as a rule rather than a list of ids: every row the caller got must
    // belong to department 1, at either visibility. That holds as the fixture
    // set grows, which a fixed id list would not.
    const offenders = res.data.filter((r) => r.department_id !== 1);
    t.ok('no row outside their own department is returned at all', offenders.length === 0,
      offenders.map((r) => `${r.submission_id}/dept${r.department_id}/${r.visibility}`).join(','));
  }

  t.section('a department_staff account with no department sees nothing');

  {
    // Built here rather than seeded, because no demo account has this shape:
    // it exists precisely to prove the NULL-binding fails closed.
    const jar = await departmentLessStaffJar();
    const res = await get('/submissions', jar);
    t.ok('the listing is a 200 array', has(res), res.status);
    t.ok('it is empty, not merely filtered of private rows',
      Array.isArray(res.data) && res.data.length === 0,
      `${res.data?.length} rows: ${ids(res.data ?? []).join(',')}`);
  }

  t.section('triage see every department and every row');

  {
    const res = await get('/submissions', jars.triage);
    // The change from the old rule: triage owns routing, so an already-routed
    // private row is now visible to it too — visibility no longer narrows what
    // triage can see. Its *actions* remain gated (unassigned only).
    t.ok('a public row is present', seen(res.data, fixtures.publicDept1));
    t.ok('a private row assigned to dept 1 is present', seen(res.data, fixtures.privateDept1), ids(res.data).join(','));
    t.ok('a private row assigned to dept 2 is present', seen(res.data, fixtures.privateDept2));
    t.ok('a public row assigned to dept 2 is present', seen(res.data, fixtures.publicDept2));
    t.ok('a private row assigned to dept 3 is present', seen(res.data, fixtures.privateDept3));
    t.ok('a private unassigned row is present', seen(res.data, fixtures.privateNone), ids(res.data).join(','));
    t.ok('a public unassigned row is present', seen(res.data, fixtures.publicNone));
    t.ok('a closed row is absent by default', !seen(res.data, fixtures.publicClosed));
    const departments = [...new Set(res.data.map((r) => r.department_id))].sort();
    t.ok('triage spans every department including unassigned',
      departments.includes(1) && departments.includes(2) && departments.includes(3)
      && departments.includes(null),
      departments.join(','));
  }

  t.section('council and admin see every row at any visibility');

  for (const [role, jar] of [['council', jars.council], ['admin', jars.admin]]) {
    const res = await get('/submissions', jar);
    t.ok(`${role} sees a private dept 1 row`, seen(res.data, fixtures.privateDept1), ids(res.data).join(','));
    t.ok(`${role} sees a private dept 2 row`, seen(res.data, fixtures.privateDept2));
    t.ok(`${role} sees a private unassigned row`, seen(res.data, fixtures.privateNone));
    t.ok(`${role} sees a public row`, seen(res.data, fixtures.publicDept1));
    t.ok(`${role} still excludes the closed row by default`, !seen(res.data, fixtures.publicClosed));
  }

  // --- includeClosed --------------------------------------------------------
  t.section('includeClosed=true reopens the closed row for every role');

  {
    const cases = [
      ['anonymous', ''],
      ['department_staff', jars.dept],
      ['triage', jars.triage],
      ['council', jars.council],
      ['admin', jars.admin],
    ];
    for (const [label, jar] of cases) {
      const off = await get('/submissions', jar);
      const on = await get('/submissions?includeClosed=true', jar);
      t.ok(`${label} omits the closed row by default`, !seen(off.data, fixtures.publicClosed));
      t.ok(`${label} includes it with includeClosed=true`, seen(on.data, fixtures.publicClosed), ids(on.data).join(','));
      // The flag must widen the status filter and nothing else. Comparing exact
      // counts would be wrong — the copied database already contains a closed
      // row of its own — so this compares the two sets: what was added must be
      // closed and only closed, and nothing already visible may disappear.
      const added = on.data.filter((r) => !ids(off.data).includes(r.submission_id));
      const dropped = off.data.filter((r) => !ids(on.data).includes(r.submission_id));
      t.ok(`${label} gains only closed rows`, added.length > 0 && added.every((r) => r.status === 'closed'),
        added.map((r) => `${r.submission_id}:${r.status}`).join(','));
      t.ok(`${label} loses no row that was already visible`, dropped.length === 0, ids(dropped).join(','));
      // And it must not smuggle in a private row the caller is not entitled to.
      // Stated as the rule per role rather than as an expected id list: this
      // suite creates extra private rows of its own in the POST tests above, so
      // any fixed list would be wrong, and a rule still holds as the fixture set
      // grows. The row's own department_id is taken from the response, which is
      // the same field the SQL scopes on.
      const privates = on.data.filter((r) => r.visibility === 'private');
      const offenders = privates.filter((r) => {
        if (label === 'anonymous') return true;
        // council, admin and triage all see every row at any visibility.
        if (label === 'council' || label === 'admin' || label === 'triage') return false;
        // department_staff sees its own department only.
        if (label === 'department_staff') return r.department_id !== 1;
        return true;
      });
      t.ok(`${label} sees no private row outside its own scope`,
        offenders.length === 0,
        offenders.map((r) => `${r.submission_id}/dept${r.department_id}`).join(','));
      t.ok(`${label} sees at least one private row when it should`,
        label === 'anonymous' ? privates.length === 0 : privates.length > 0,
        `${privates.length} private rows`);
    }

    // Not role-restricted, and deliberately so: it is a display preference, and
    // a closed row is no more sensitive once closed than it was before.
    const anonOn = await get('/submissions?includeClosed=true');
    t.ok('anonymous callers may pass includeClosed too', seen(anonOn.data, fixtures.publicClosed));

    // Only the exact string opts in. A fuzzy read of the param would let a
    // crafted value through, and it is not worth having a half-truthy parser for
    // something that is only a display preference.
    for (const value of ['1', 'yes', 'TRUE', 'false', '', 'trueish']) {
      const res = await get(`/submissions?includeClosed=${value}`);
      t.ok(`includeClosed=${JSON.stringify(value)} does not opt in`, !seen(res.data, fixtures.publicClosed), ids(res.data).join(','));
    }
  }

  // --- the token route is deliberately unscoped ------------------------------
  t.section('the token route ignores visibility and status entirely');

  {
    const priv = await rowByToken(fixtures.privateDept1.submission_token);
    t.ok('a private submission is readable by its token', priv?.visibility === 'private', priv?.visibility);
    t.ok('the token read is anonymous — no session cookie is sent', priv !== null);

    const closed = await rowByToken(fixtures.publicClosed.submission_token);
    t.ok('a closed submission is still readable by its token', closed?.status === 'closed', closed?.status);

    // Same token, requested as every role, must be identical. If any of these
    // differ, something has leaked a filter into the token route.
    const shapes = new Set();
    for (const [label, jar] of [['anon', ''], ['dept', jars.dept], ['triage', jars.triage], ['council', jars.council], ['admin', jars.admin]]) {
      const res = await get(`/submissions/token/${fixtures.privateDept1.submission_token}`, jar);
      t.ok(`the token read is the same as ${label}`, res.status === 200 && res.data.submission_id === fixtures.privateDept1.submission_id, res.status);
      if (res.status === 200) {
        shapes.add(JSON.stringify({ ...res.data, is_anonymous: undefined }));
      }
    }
    t.ok('every role sees an identical token response', shapes.size === 1, `${shapes.size} distinct shapes`);

    // A token belonging to a row the caller cannot list is still readable, which
    // is the whole point: the listing hides the row, the token does not.
    const listed = await get('/submissions', jars.dept);
    t.ok('the private row is absent from the listing but reachable by token',
      !seen(listed.data, fixtures.privateDept2) && (await rowByToken(fixtures.privateDept2.submission_token)) !== null);
  }

  // --- the scoping lives in SQL --------------------------------------------
  t.section('scoping is enforced by the query, not by filtering the response');

  {
    // A behavioural assertion cannot tell SQL filtering from a JS filter over the
    // full result set, because both produce the same body. What differs is
    // whether the process ever holds rows the caller may not see, so the
    // architecture itself is asserted here: the handler builds a WHERE clause and
    // never post-filters the rows it selected.
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'server.js'), 'utf8');
    const handler = source.slice(
      source.indexOf("app.get('/submissions'"),
      source.indexOf('// Reference data for the submission form'),
    );

    t.ok('the listing handler exists', handler.length > 0);
    t.ok('it pushes conditions into the statement', /conditions\.push\(/.test(handler));
    t.ok('it builds a WHERE clause from them', /WHERE/.test(handler));
    t.ok('it interpolates no caller input into SQL',
      !/\$\{(?:role|departmentId|req\.)/.test(handler),
      'role/departmentId/req values must reach the query only as bound parameters');
    t.ok('it does not post-filter the selected rows',
      !/\.(?:filter|some|find)\(/.test(handler.replace(/conditions\.push\([^)]*\)/g, '')),
      'a .filter() over the fetched rows would mean the full set was materialised');
  }

}

// Walk a submission to closed through the real transition route, so the fixture
// is genuinely closed with real history rather than a row whose status was
// written behind the API's back. The body field is new_status, and only
// council/admin may close, so the walk runs as admin.
async function closeThroughTheApi(row, jar) {
  for (const newStatus of ['acknowledged', 'in_progress', 'pending_council_review', 'resolved', 'closed']) {
    const res = await patch(`/submissions/${row.submission_id}/status`, { new_status: newStatus, reason: `moving to ${newStatus}` }, jar);
    if (res.status !== 200) {
      throw new Error(`visibility suite: could not move ${row.submission_id} to ${newStatus}: ${res.status} ${JSON.stringify(res.data)}`);
    }
  }
}
