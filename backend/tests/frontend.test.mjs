// Frontend behaviour for the triage bounce-back, rendered for real.
//
// Nothing here is mocked: the components are the actual source files, loaded
// through Vite, and every request they make goes over HTTP to the throwaway
// test server. So a change to a URL, a method or a payload shape in api.js fails
// this suite rather than silently drifting from the backend.
//
// This file lives under backend/tests/ because that is where the test server
// lives, but the components and their tooling belong to the frontend package —
// hence the explicit resolution of vite/react/jsdom against
// frontend/package.json below. Declaring jsdom there as a devDependency keeps
// `npm ci` in frontend/ from quietly removing it.

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allJars, createSubmission, patch, rowByToken } from './lib/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = join(here, '..');
const REPO_DIR = join(BACKEND_DIR, '..');
const FRONTEND_DIR = join(REPO_DIR, 'frontend');

const frontendRequire = createRequire(join(FRONTEND_DIR, 'package.json'));
/** Resolve a frontend dependency and import it, with a message that says what to do. */
async function fromFrontend(name) {
  try {
    return await import(pathToFileURL(frontendRequire.resolve(name)).href);
  } catch (err) {
    throw new Error(
      `frontend suite needs "${name}" from ${FRONTEND_DIR}. Run: (cd frontend && npm install)`,
      { cause: err },
    );
  }
}

export default async function run(t) {
  const { createServer } = await fromFrontend('vite');
  const { JSDOM } = await fromFrontend('jsdom');
  const { base } = (await import('./lib/harness.mjs')).ctx();

  const jars = await allJars();
  const runId = `${process.pid}-${Math.floor(performance.now())}`;
  const T = (name) => `${name}-${runId}`;

  const vite = await createServer({
    root: FRONTEND_DIR,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost:5173/',
    pretendToBeVisual: true,
  });

  // Node's global fetch has no cookie jar, and jsdom's window has no fetch at
  // all, so the component under test would talk to the live server with no
  // session. Two rewrites fix that: URLs are pointed at the test server, and the
  // current viewer's session cookie is attached, which is what the browser's
  // `credentials: include` would have done.
  let currentJar = '';
  const nativeFetch = globalThis.fetch;
  const LIVE = 'http://localhost:4000';
  global.fetch = (input, init) => {
    let url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(LIVE)) url = base + url.slice(LIVE.length);
    else if (url.startsWith('/')) url = base + url;
    const headers = { ...init?.headers };
    if (currentJar && !headers.Cookie && !headers.cookie) headers.Cookie = currentJar;
    return nativeFetch(url, { ...init, headers });
  };

  const previous = {
    window: global.window, document: global.document, navigator: global.navigator,
    HTMLElement: global.HTMLElement, Event: global.Event, FormData: global.FormData,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  // Node's navigator is a getter-only global, so plain assignment throws.
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.FormData = dom.window.FormData;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  // The browser globals are installed above but react-dom is imported here, on
  // purpose. react-dom decides once, at load time, whether the DOM is real:
  // `canUseDOM` and `isInputEventSupported` are constants evaluated while the
  // module initialises. Import it before `global.window` exists and both are
  // frozen false, which sends every text field down React's pre-IE
  // `onpropertychange` path that jsdom never fires — so typing into a controlled
  // input silently does nothing and no amount of event dispatching can recover.
  const React = (await fromFrontend('react')).default;
  const { act } = await fromFrontend('react');
  const ReactDOMClient = await fromFrontend('react-dom/client');

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (p) => vite.ssrLoadModule(p);
  const { default: SubmissionList } = await load('/src/SubmissionList.jsx');
  const { default: SubmissionForm } = await load('/src/SubmissionForm.jsx');
  const { TrackResult } = await load('/src/TrackSubmission.jsx');
  const { lookupSubmissionByToken } = await load('/src/api.js');

  const jarFor = (staff) => {
    if (!staff) return '';
    if (staff.role === 'department_staff') return jars.dept;
    if (staff.role === 'triage') return jars.triage;
    if (staff.role === 'council') return jars.council;
    if (staff.role === 'admin') return jars.admin;
    return '';
  };

  // Read a submission back by title, as admin, so the form's real POST result is
  // observable. Read via the API rather than the DOM because the form's receipt
  // panel shows a token and a message, not the stored visibility.
  async function rowByTitle(form, title) {
    void form;
    const rows = await (await nativeFetch(`${base}/submissions?includeClosed=true`, {
      headers: { Cookie: jars.admin },
    })).json();
    return rows.find((r) => r.title === title) ?? null;
  }

  /** Render the real submission form and drive it like a person would. */
  async function renderForm() {
    currentJar = '';
    const host = dom.window.document.getElementById('root');
    host.innerHTML = '';
    const root = ReactDOMClient.createRoot(host);
    await act(async () => {
      root.render(React.createElement(SubmissionForm, { onSubmitted: () => {} }));
    });
    await act(async () => { await sleep(200); });

    const byLabel = (text) =>
      [...host.querySelectorAll('label')].find((l) => l.textContent.includes(text));
    const field = (name) => host.querySelector(`[name="${name}"]`);

    return {
      host,
      byLabel,
      field,
      visibilityRadio: (value) => host.querySelector(`input[name="visibility"][value="${value}"]`),
      typeRadio: (type) => host.querySelector(`input[name="submission_type"][value="${type}"]`),
      // Radios are controlled by onChange, and React drives a radio's
      // onChange from a click, so `.click()` is the real interaction.
      async pickType(type) {
        const radio = [...host.querySelectorAll('input[name="submission_type"]')]
          .find((r) => r.value === type);
        if (!radio) throw new Error(`form: no radio for submission_type ${type}`);
        await act(async () => { radio.click(); });
        await act(async () => { await sleep(120); });
      },
      async clickCheckbox(input) {
        const before = input.checked;
        await act(async () => { input.click(); });
        await act(async () => { await sleep(120); });
        return input.checked !== before;
      },
      async clickRadio(el) {
        const before = el.checked;
        await act(async () => { el.click(); });
        await act(async () => { await sleep(120); });
        return el.checked !== before;
      },
      // The title and description inputs carry no `name`, and React controls
      // their value, so they are found by label text. The value is set through
      // the native prototype setter and the input event is dispatched, which is
      // how React's value tracker is defeated: assigning `.value` directly goes
      // through React's own setter, the tracker sees no change, and
      // `handleChange` never fires — the DOM then shows the typed text while the
      // component still holds the old empty state, and a later re-render wipes
      // it back to blank. Reading the value back after an unrelated re-render is
      // what distinguishes the two cases. (This only works at all because
      // react-dom was imported after the browser globals were installed; see the
      // note where it is imported.)
      async fillText(labelText, value) {
        const control = byLabel(labelText)?.querySelector('input, textarea');
        if (!control) throw new Error(`form: no control labelled ${labelText}`);
        await act(async () => {
          const proto = control.tagName === 'TEXTAREA'
            ? dom.window.HTMLTextAreaElement.prototype
            : dom.window.HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(control, value);
          control.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        });
        await act(async () => { await sleep(80); });
        if (control.value !== value) {
          throw new Error(`form: could not set ${labelText} (reads back as ${JSON.stringify(control.value)})`);
        }
        return control.value;
      },
      text: (labelText) => byLabel(labelText)?.querySelector('input, textarea')?.value,
      async submit() {
        const btn = host.querySelector('button[type="submit"]');
        await act(async () => { btn.click(); });
        await act(async () => { await sleep(400); });
      },
      receipt: () => host.textContent,
      async unmount() { await act(async () => { root.unmount(); }); },
    };
  }

  /** Render SubmissionList as `staff` and return handles onto the live DOM. */
  async function renderList(staff) {    currentJar = jarFor(staff);
    const host = dom.window.document.getElementById('root');
    host.innerHTML = '';
    const root = ReactDOMClient.createRoot(host);
    await act(async () => {
      root.render(React.createElement(SubmissionList, { refreshKey: 0, session: staff }));
    });
    await act(async () => { await sleep(300); });

    const cards = () => [...host.querySelectorAll('.list-item')];
    const cardTitled = (title) => cards().find((c) => c.textContent.includes(title));

    return {
      host,
      cards,
      cardTitled,
      text: () => host.textContent,
      q: (sel) => host.querySelector(sel),
      qa: (sel) => [...host.querySelectorAll(sel)],
      async click(el) {
        await act(async () => { el.dispatchEvent(new dom.window.Event('click', { bubbles: true })); });
        await act(async () => { await sleep(300); });
      },
      async choose(el, value) {
        await act(async () => {
          el.value = value;
          el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        });
      },
      // React synthesises onChange for a checkbox from its *click* event, not
      // from 'change' — so dispatching 'change' leaves the handler uncalled and
      // the component's state untouched. `el.click()` is also the only way to
      // get jsdom to run the activation behaviour that flips `.checked`, which
      // is what the component reads. Setting the property and dispatching
      // 'change' looks like it works — the DOM property really does end up true —
      // while React never re-renders, which is why the first version of this
      // helper passed a state assertion and still fetched nothing.
      async clickCheckbox(el) {
        const before = el.checked;
        await act(async () => { el.click(); });
        await act(async () => { await sleep(300); });
        return el.checked !== before;
      },
      // Radios (and checkboxes) are driven through React's click → onChange,
      // mirroring the checkbox helper above.
      async clickRadio(el) {
        const before = el.checked;
        await act(async () => { el.click(); });
        await act(async () => { await sleep(300); });
        return el.checked !== before;
      },
      async unmount() { await act(async () => { root.unmount(); }); },
    };
  }

  try {
    // --- department staff ------------------------------------------------
    t.section('department staff sees the bounce action on its own row');

    const mine = await createSubmission({ department_id: '1', title: T('BounceMe') });
    await createSubmission({ department_id: '3', title: T('NotMine') });
    const unassigned = await createSubmission({ title: T('Unassigned') });

    {
      const v = await renderList({ role: 'department_staff', department_id: 1 });
      const myCard = v.cardTitled(T('BounceMe'));
      const otherCard = v.cardTitled(T('NotMine'));
      const unCard = v.cardTitled(T('Unassigned'));

      t.ok('the bounce button shows on its own row', myCard?.textContent.includes('Not our department'),
        myCard?.textContent.slice(0, 100));
      t.ok('it is hidden on another department', !otherCard?.textContent.includes('Not our department'));
      t.ok('it is hidden on an unassigned row', !unCard?.textContent.includes('Not our department'));
      t.ok('department staff never sees an assign picker', !v.text().includes('Choose a department'));
      t.ok('the reason is pre-filled and editable',
        (myCard?.querySelector('.routing-action-row input')?.value ?? '').toLowerCase().includes('triage'),
        myCard?.querySelector('.routing-action-row input')?.value);
      t.ok('the routing row is styled distinctly from the status row',
        !!myCard?.querySelector('.routing-action-row') && !!myCard?.querySelector('.status-action-row'));

      await v.click(myCard.querySelector('.routing-action'));

      const after = await rowByToken(mine.submission_token);
      t.ok('clicking it really bounced the row', after?.department_id === null, after?.department_id);
      const cardAfter = v.cardTitled(T('BounceMe'));
      t.ok('the bounce button disappears afterwards', !cardAfter?.textContent.includes('Not our department'),
        cardAfter?.textContent.slice(0, 120));
      t.ok('and the old department is left with no action at all',
        !cardAfter?.querySelector('.routing-action') && !cardAfter?.querySelector('.status-action'),
        cardAfter?.textContent.slice(0, 120));
      t.ok('a confirmation is shown', /Returned/i.test(v.text()), v.text().slice(0, 120));
      await v.unmount();
    }

    // --- triage ----------------------------------------------------------
    t.section('triage sees the assign picker only on unassigned rows');

    {
      const v = await renderList({ role: 'triage', department_id: null });
      const unCard = v.cardTitled(T('Unassigned'));
      const assignedCard = v.cardTitled(T('NotMine'));

      t.ok('triage does not see the bounce button', !v.text().includes('Not our department'));
      t.ok('the picker shows on an unassigned row', !!unCard?.querySelector('.routing-department-select'));
      t.ok('the picker is hidden on an assigned row', !assignedCard?.querySelector('.routing-department-select'),
        assignedCard?.textContent.slice(0, 100));
      t.ok('the picker offers the real departments',
        [...(unCard?.querySelectorAll('.routing-department-select option') ?? [])]
          .some((o) => o.textContent.includes('Hostel Maintenance')),
        [...(unCard?.querySelectorAll('.routing-department-select option') ?? [])].map((o) => o.textContent).join('|'));
      t.ok('the picker has no pre-selected department',
        unCard?.querySelector('.routing-department-select')?.value === '',
        unCard?.querySelector('.routing-department-select')?.value);

      // Assigning without choosing must not silently pick something.
      await v.click(unCard.querySelector('.routing-action'));
      t.ok('assigning with nothing chosen is refused', /Pick a department/i.test(v.text()), v.text().slice(0, 120));
      t.ok('...and nothing was written', (await rowByToken(unassigned.submission_token))?.department_id === null);

      const select = unCard.querySelector('.routing-department-select');
      const hostel = [...select.options].find((o) => o.textContent.includes('Hostel Maintenance'));
      await v.choose(select, hostel.value);
      t.ok('the selection registers', select.value === hostel.value, select.value);
      await v.click(unCard.querySelector('.routing-action'));

      t.ok('the chosen department was written',
        String((await rowByToken(unassigned.submission_token))?.department_id) === hostel.value,
        (await rowByToken(unassigned.submission_token))?.department_id);
      t.ok('the picker disappears after assigning',
        !v.cardTitled(T('Unassigned'))?.querySelector('.routing-department-select'));
      t.ok('the confirmation names the department', /Assigned/i.test(v.text()), v.text().slice(0, 140));
      await v.unmount();
    }

    // --- admin -----------------------------------------------------------
    t.section('admin bounces across departments but not from nothing');

    {
      await createSubmission({ department_id: '1', title: T('AdminAssigned') });
      // Fresh row: the fixture above was assigned in the previous section, so it
      // can no longer stand in for "unassigned".
      await createSubmission({ title: T('AdminUnassigned') });
      const v = await renderList({ role: 'admin', department_id: null });
      const assignedCard = v.cardTitled(T('AdminAssigned'));
      const unCard = v.cardTitled(T('AdminUnassigned'));

      t.ok('admin sees the bounce button on an assigned row', !!assignedCard?.textContent.includes('Not our department'),
        assignedCard?.textContent.slice(0, 100));
      t.ok('admin does NOT see it on an unassigned row, which the server would refuse',
        !unCard?.textContent.includes('Not our department'), unCard?.textContent.slice(0, 120));
      t.ok('admin sees the picker on the unassigned row', !!unCard?.querySelector('.routing-department-select'));
      await v.unmount();
    }

    // --- visibility -------------------------------------------------------
    t.section('private rows are badged, and only for staff');

    {
      await createSubmission({ department_id: '1', title: T('PubRow'), visibility: 'public' });
      await createSubmission({ department_id: '1', title: T('PrivRow'), visibility: 'private' });

      const staffView = await renderList({ role: 'department_staff', department_id: 1 });
      const privCard = staffView.cardTitled(T('PrivRow'));
      const pubCard = staffView.cardTitled(T('PubRow'));
      t.ok('staff see the private row (it is their department)',
        !!privCard, 'their own department private row should be listed');
      t.ok('the private row carries a Private badge', !!privCard?.querySelector('.visibility-badge'),
        privCard?.querySelector('.list-item-header')?.textContent.slice(0, 120));
      t.ok('the public row carries no Private badge', !pubCard?.querySelector('.visibility-badge'));
      await staffView.unmount();

      // A public caller never receives the private row at all, so it cannot be
      // badged. Asserting absence on the server response is the point: the badge
      // is an explanation for a row you can see, not a disclosure control.
      const anonView = await renderList(null);
      t.ok('an anonymous caller does not see the private row at all',
        !anonView.cardTitled(T('PrivRow')), 'the private row leaked into the public list');
      t.ok('and so sees no Private badge anywhere',
        anonView.qa('.visibility-badge').length === 0,
        anonView.qa('.visibility-badge').length);
      t.ok('while the public row is still listed', !!anonView.cardTitled(T('PubRow')));
      await anonView.unmount();
    }

    t.section('the Show closed toggle refetches from the server');

    {
      // Closed via the real transition route as admin, so the fixture is a
      // genuinely closed submission rather than one with a status written
      // behind the API's back.
      const closable = await createSubmission({ department_id: '1', title: T('Closable') });
      for (const newStatus of ['acknowledged', 'in_progress', 'pending_council_review', 'resolved', 'closed']) {
        await patch(`/submissions/${closable.submission_id}/status`, { new_status: newStatus, reason: `to ${newStatus}` }, jars.admin);
      }

      const v = await renderList({ role: 'admin', department_id: null });
      t.ok('the closed row is absent by default', !v.cardTitled(T('Closable')));
      const toggle = v.host.querySelector('.list-controls input[type="checkbox"]');
      t.ok('a Show closed checkbox is offered', !!toggle);
      t.ok('it starts unchecked', toggle && toggle.checked === false);
      t.ok('it is labelled', v.host.querySelector('.list-controls')?.textContent.includes('Show closed'));

      t.ok('clicking the toggle actually changed its state', await v.clickCheckbox(toggle));
      t.ok('the closed row appears once the toggle is on', !!v.cardTitled(T('Closable')),
        'toggling should refetch with includeClosed=true');
      t.ok('the checkbox reflects the new state', toggle.checked === true);

      t.ok('clicking it again changes the state back', await v.clickCheckbox(toggle));
      t.ok('turning it off hides the row again', !v.cardTitled(T('Closable')));
      t.ok('and the checkbox is unchecked again', toggle.checked === false);
      await v.unmount();
    }

    // --- the form's visibility radio --------------------------------------
    t.section('the visibility radio follows the submission type');

    {
      const f = await renderForm();
      const privateRadio = f.visibilityRadio('private');
      const publicRadio = f.visibilityRadio('public');
      t.ok('the private radio exists', !!privateRadio);
      t.ok('the public radio exists', !!publicRadio);
      // Regression guard: a radio can exist and be operable while its label has
      // no text, which renders as an empty segment the user cannot read or
      // choose. Asserting the label TEXT is the only thing that catches it.
      t.ok('the private option has a readable label',
        privateRadio?.closest('label')?.textContent.includes('Only me or my room'),
        privateRadio?.closest('label')?.textContent);
      t.ok('the public option has a readable label',
        publicRadio?.closest('label')?.textContent.includes('A shared space or many people'),
        publicRadio?.closest('label')?.textContent);
      // Both options must be in the accessibility tree together, never one
      // rendered as a bare control.
      t.ok('both visibility options are rendered as options',
        f.host.querySelectorAll('fieldset.visibility-choice input[type="radio"]').length === 2,
        f.host.querySelectorAll('fieldset.visibility-choice input[type="radio"]').length);
      // Defaults: a service request starts private, a complaint starts public.
      t.ok('the default request is private', privateRadio?.checked === true,
        `private=${privateRadio?.checked} public=${publicRadio?.checked}`);
      t.ok('and the hint explains the private audience',
        f.host.textContent.includes('Only the department'), f.host.textContent.slice(0, 200));

      await f.pickType('complaint');
      t.ok('switching to a complaint pre-selects public', publicRadio?.checked === true,
        `private=${privateRadio?.checked} public=${publicRadio?.checked}`);
      t.ok('and the hint now says it is public', f.host.textContent.includes('Anyone can see this'));

      await f.pickType('request');
      t.ok('switching back to a request re-selects private', privateRadio?.checked === true);
      await f.unmount();
    }

    t.section('the visibility radio is overridable either way');

    {
      const f = await renderForm();
      // A complaint defaults to public, so selecting private is the override.
      await f.pickType('complaint');
      await f.clickRadio(f.visibilityRadio('private'));
      t.ok('forcing private on a complaint selects the private radio',
        f.visibilityRadio('private')?.checked === true
        && f.visibilityRadio('public')?.checked === false);
      // And a request defaults to private, so selecting public is the override.
      await f.pickType('request');
      await f.clickRadio(f.visibilityRadio('public'));
      t.ok('forcing public on a request selects the public radio',
        f.visibilityRadio('public')?.checked === true
        && f.visibilityRadio('private')?.checked === false);
      await f.unmount();
    }

    // There is no longer an anonymity control: every submission is anonymous by
    // construction, so the old "toggles independently" assertion no longer
    // applies. Anonymity is instead asserted by the server suite
    // (regression/visibility).

    t.section('the chosen visibility is what actually gets submitted');

    {
      // Driven end to end through the real form, so this is the value the POST
      // carried rather than the value of some local mirror of it.
      const f = await renderForm();
      await f.pickType('complaint');
      await f.clickRadio(f.visibilityRadio('private'));
      await f.fillText('Title', T('FormPrivateComplaint'));
      await f.fillText('Description', 'filed through the real form, forced private');
      await f.submit();
      const created = await rowByTitle(f, T('FormPrivateComplaint'));
      t.ok('a forced-private complaint was created', created !== null, f.receipt().slice(0, 160));
      t.ok('and the server stored it as private', created?.visibility === 'private', created?.visibility);
      await f.unmount();
    }

    {
      const f = await renderForm();
      await f.pickType('request');
      await f.clickRadio(f.visibilityRadio('public'));
      await f.fillText('Title', T('FormPublicRequest'));
      await f.fillText('Description', 'filed through the real form, forced public');
      await f.fillText('Location (Building/Room)', 'Hall 3, Room 12');
      await f.submit();
      const created = await rowByTitle(f, T('FormPublicRequest'));
      t.ok('a forced-public request was created', created !== null, f.receipt().slice(0, 160));
      t.ok('and the server stored it as public', created?.visibility === 'public', created?.visibility);
      await f.unmount();
    }

    {
      // The no-override case, which is the one a defaulting bug would hide.
      const f = await renderForm();
      await f.pickType('request');
      await f.fillText('Title', T('FormPlainRequest'));
      await f.fillText('Description', 'filed through the real form, untouched');
      await f.fillText('Location (Building/Room)', 'Hall 3, Room 9');
      await f.submit();
      const created = await rowByTitle(f, T('FormPlainRequest'));
      t.ok('an untouched request was created', created !== null, f.receipt().slice(0, 160));
      t.ok('and it defaulted to private', created?.visibility === 'private', created?.visibility);
      await f.unmount();
    }

    t.section('location is required for a service request');

    {
      const f = await renderForm();
      await f.pickType('request');
      await f.fillText('Title', T('FormNoLocation'));
      await f.fillText('Description', 'request filed with no location');
      await f.submit();
      t.ok('no receipt was shown without a location', !f.receipt().includes(T('FormNoLocation')));
      t.ok('an error names the missing field', f.host.textContent.includes('Location is required for a service request.'),
        f.host.textContent.slice(0, 200));
      await f.unmount();
    }

    t.section('a complaint can be filed without a location');

    {
      const f = await renderForm();
      await f.pickType('complaint');
      await f.fillText('Title', T('FormComplaintNoLoc'));
      await f.fillText('Description', 'complaint filed with no location');
      await f.submit();
      const created = await rowByTitle(f, T('FormComplaintNoLoc'));
      t.ok('a locationless complaint was created', created !== null, f.receipt().slice(0, 160));
      await f.unmount();
    }

    t.section('submits anyway when the name-check preview fails');

    {
      const f = await renderForm();
      await f.pickType('request');
      await f.fillText('Title', T('FormPreviewFail'));
      await f.fillText('Description', 'filed while the redact-preview endpoint was unreachable');
      await f.fillText('Location (Building/Room)', 'Hall 3, Room 5');

      // Force the redact-preview call to fail so the form's fallback path is
      // exercised: it should still submit, and should show the masking notice.
      const origFetch = global.fetch;
      global.fetch = (input, init) => {
        let url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
        if (url.endsWith('/submissions/redact-preview')) return new Response(null, { status: 500, statusText: 'Internal' });
        return origFetch(input, init);
      };
      try {
        await f.submit();
      } finally {
        global.fetch = origFetch;
      }

      const body = f.host.textContent;
      t.ok('the masking notice was shown', body.includes('masked automatically'), 'notice missing');
      const created = await rowByTitle(f, T('FormPreviewFail'));
      t.ok('the submission still went through', created !== null, f.receipt().slice(0, 160));
      t.ok('and the server stored it as anonymous', created?.is_anonymous === 1 || created?.is_anonymous === true,
        `is_anonymous=${created?.is_anonymous}`);
      await f.unmount();
    }

    // --- everyone else ---------------------------------------------------
    t.section('other roles see neither action');

    {
      const v = await renderList({ role: 'council', department_id: null });
      t.ok('council sees no bounce button', !v.text().includes('Not our department'));
      t.ok('council sees no assign picker', !v.text().includes('Choose a department'));
      t.ok('council sees no routing controls at all', !v.q('.routing-action-row'));
      await v.unmount();
    }
    {
      const v = await renderList(null);
      t.ok('a signed-out visitor sees no routing controls', !v.q('.routing-action-row'));
      await v.unmount();
    }

    // --- tracking page ---------------------------------------------------
    t.section('the tracking page distinguishes reassignments');

    {
      const s = await createSubmission({ department_id: '1', title: T('Tracked') });
      await nativeFetch(`${base}/submissions/${s.submission_id}/bounce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: jars.dept },
        body: JSON.stringify({ reason: 'Wrong department for this one' }),
      });
      await nativeFetch(`${base}/submissions/${s.submission_id}/reassign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: jars.triage },
        body: JSON.stringify({ department_id: 2, reason: 'Mess Committee should take this' }),
      });
      await nativeFetch(`${base}/submissions/${s.submission_id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: jars.admin },
        body: JSON.stringify({ new_status: 'acknowledged', reason: 'Acknowledged by the committee' }),
      });

      // Fetched through the real api.js, so the rendered shape is the shape the
      // server actually returns.
      const submission = await lookupSubmissionByToken(s.submission_token);
      currentJar = '';
      const host = dom.window.document.getElementById('root');
      host.innerHTML = '';
      const root = ReactDOMClient.createRoot(host);
      await act(async () => { root.render(React.createElement(TrackResult, { submission })); });
      await act(async () => { await sleep(200); });

      const entries = [...host.querySelectorAll('.timeline-entry')];
      t.ok('every event is rendered', entries.length === 4, entries.length);
      t.ok('two entries are marked as reassignments',
        entries.filter((e) => e.classList.contains('reassignment')).length === 2,
        entries.filter((e) => e.classList.contains('reassignment')).length);
      t.ok('two are marked as status changes',
        entries.filter((e) => e.classList.contains('status')).length === 2);
      t.ok('reassignments are labelled', entries.filter((e) => e.textContent.includes('Reassigned')).length === 2);
      t.ok('a bounce reads as a department becoming Unassigned',
        entries.some((e) => e.textContent.includes('Hostel Maintenance') && e.textContent.includes('Unassigned')),
        entries.map((e) => e.textContent).join(' || ').slice(0, 240));
      t.ok('a reassign reads as Unassigned becoming a named department',
        entries.some((e) => e.textContent.includes('Unassigned') && e.textContent.includes('Mess Committee')));
      t.ok('no raw department ids reach the page',
        !/\bdepartment_id\b/.test(host.textContent) && !/department-?\d/i.test(host.textContent));
      t.ok('reassignment reasons are shown',
        host.textContent.includes('Wrong department for this one') &&
        host.textContent.includes('Mess Committee should take this'));
      t.ok('status reasons still show',
        host.textContent.includes('Acknowledged by the committee'));
      t.ok('status entries still render a badge',
        entries.filter((e) => !e.classList.contains('reassignment')).every((e) => e.querySelector('.status-badge')));
      t.ok('every entry has visible text', entries.every((e) => e.textContent.trim().length > 0));

      await act(async () => { root.unmount(); });
    }
  } finally {
    // Always put the globals back, even if a section throws, so a later suite in
    // the same process is not running inside a half-installed jsdom.
    global.window = previous.window;
    global.document = previous.document;
    global.HTMLElement = previous.HTMLElement;
    global.Event = previous.Event;
    global.FormData = previous.FormData;
    Object.defineProperty(global, 'navigator', { value: previous.navigator, configurable: true });
    global.fetch = nativeFetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    await vite.close();
    dom.window.close();
  }
}
