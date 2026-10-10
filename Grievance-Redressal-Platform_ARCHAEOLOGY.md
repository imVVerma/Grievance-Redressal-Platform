# Grievance-Redressal-Platform — Project Archaeology

**Date of investigation:** 2026-10-07
**Last project activity:** 2026-09-29 (last commit) with uncommitted work still in the working tree
**Author of the code** (from git): `imVVerma <vaibhav04.verma@gmail.com>`
**Remote:** `https://github.com/imVVerma/Grievance-Redressal-Platform.git`
**Git history:** 20 commits, all between 2026-09-26 and 2026-09-29. The project was built in ~4 days.

This document is an archaeological reconstruction. Every claim is tagged with its confidence level:

- **CONFIRMED** — directly evidenced by code, schema, git history, test output, or a live run.
- **INFERRED** — strongly implied by multiple sources but not explicit.
- **UNCERTAIN** — plausible reading, weak evidence.

---

## Executive summary

A privacy-first web platform for university campus grievances. Students file either a **service request** (a specific, department-routed job like a leaking pipe) or a **general complaint** (a broad issue like mess quality), optionally **anonymously**. The whole system is one long meditation on one idea: *anonymity must be structural, not a checkbox*. Identity is separated from content at the database level, timestamps are bucketed to the hour for anonymous submitters, person names and email addresses are redacted from text server-side, and a one-time opaque token lets a submitter track their own grievance without ever creating an account. A staff layer (department staff / triage / council / admin) with session-based RBAC and audit trails triages, advances, and closes items.

The code is unusually well-commented — every non-obvious decision has a paragraph of "why this is load-bearing". This is a **learning project, deliberately written to teach and to be reviewed**. The last 48 hours added a full test suite (356 assertions, all passing) and an uncommitted **visibility model** (public vs. private submissions). The README says "RBAC pending" but RBAC is in fact complete and tested — the README is stale.

---

## 1. What is this project?

**CONFIRMED.** A full-stack "university complaint & request management platform" (per README.md and `university-complaint-platform-design.md`): a React/Vite SPA plus an Express/SQLite API. Internally the codebase refers to it by the codename **"GAP"** — the session cookie is `gap.sid` and the test-database override is `GAP_DB_PATH` ("Baseline: working GAP platform" is the first commit message). **UNCERTAIN:** what "GAP" expands to (probably something like "Grievance Anonymity/Redressal Platform"; nothing in the repo spells it out).

It is simultaneously:
1. a working functional prototype, and
2. an architecture learning vehicle for anonymity engineering, RBAC, and data modelling.

## 2. What problem was it intended to solve?

**CONFIRMED** (README + design doc §2). In ordinary university ticketing systems, student privacy is an afterthought — a boolean flag on a centralized record where identity and content sit on the same row. The README frames the problem as: *"This platform flips that paradigm by establishing a strict architectural separation between identity and content."*

Concretely, it targets these failure modes:
- accidental identity leaks from `SELECT *` joins over a row that mixes content + identity
- **metadata leakage** (exact timestamps deanonymize — "if only one person was in a building at 14:37, the minute is the identity")
- complaint text that *names other people* (a fairness + privacy problem for third parties) and emails that deanonymize the author
- no accountless way for a student to follow their own grievance
- unclear department routing with nobody accountable for re-routing ("black hole queue")
- non-transparent lifecycle with no audit trail

## 3. What evidence supports that interpretation?

**CONFIRMED**, in four independent layers:
1. **Written intent**: `README.md` (§About, §Key Features), `university-complaint-platform-design.md` (§2 "Anonymity: Designing for Absolute Guarantees"), `grievance-redressal-schema-v1.md` (schema v1 explicitly defers the anonymity layer "that's a deliberate later stage"), `UpUntil29Sep.md` (a handoff prompt generated for this project).
2. **Schema design**: `identity_map` is a physically separate table keyed by `submission_token` (backend/db.js:232); the `submitted_by` column on `submissions` is deleted-from-the-README's-story and deprecated with a comment saying identity "lives only in the identity_map table" (backend/db.js:46).
3. **Code behaviour**: token generation (backend/server.js:80), unconditional server-side redaction (backend/server.js:324-334), timestamp bucketing (backend/privacy.js:60), no IP/device retention (commit `be445f7` "audit confirms no IP/device retention").
4. **Live verification** (this investigation): posting `"Warden Rajesh Kumar was rude, contact rajesh@x.edu"` anonymously stored `"Warden [REDACTED] was rude, contact [REDACTED]"`, and anonymous rows were served with hour-rounded timestamps (e.g. stored `14:26:44` displayed as `14:00:00Z`).

## 4. Main technologies

**CONFIRMED** from `backend/package.json`, `frontend/package.json`:

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 8, plain CSS (`App.css`, ~1,160 lines, custom teal/aqua "glass" UI), no router, no state library |
| Backend | Node.js, Express 5, `better-sqlite3` (synchronous SQLite) |
| Auth/sessions | `express-session` (in-memory MemoryStore), `bcrypt` (cost 10) |
| NLP | `compromise` (in-process entity extraction, never a network call) |
| Cross-origin | `cors` with an explicit origin allowlist + `credentials: true` |
| Lint | `oxlint` (frontend only) |
| Tests | Custom Node test runner (`backend/tests/`), `jsdom`, Vite `ssrLoadModule` for component tests, DB isolation via `GAP_DB_PATH` |
| Dev env | WSL2/Ubuntu (per README), Node v24 observed at investigation time |

Notably **no** dotenv, **no** TypeScript, **no** ORM, **no** Docker/deployment config anywhere.

## 5. Architecture

**CONFIRMED.** A two-origin split:

```
Vite dev server :5173  ──(fetch, credentials:include)──▶  Express API :4000
  React SPA                                            better-sqlite3 → backend/gap.db
```

- Frontend: a single-page app with three views (**Submit / Browse / Track**) plus a staff sign-in surface at `/staff/login` (deliberately never linked from the student nav). View switching is state, not routing; only `/staff/login` reads `window.location`.
- Backend: one Express file (`server.js`, 1,030 lines) that composes small focused modules. Sessions are cookies; the session is MemoryStore so every restart logs everyone out (documented accepted limitation).
- Data: a single SQLite file (`backend/gap.db`, gitignored) created schema-first on boot with idempotent migrations executed inline in `db.js`.
- Security model is *enforcement in SQL / on the server*, with the frontend only deciding what buttons to *show* (frontend/src/staffAccess.js: "a bug here produces a missing button rather than a security hole").

## 6. Major components

**CONFIRMED.**

| Component | File | Role |
|---|---|---|
| API / route layer | `backend/server.js` | All routes, gates, transactions, terminal error handler |
| Database & migrations | `backend/db.js` | Create-if-not-exists schema, idempotent ALTER migrations, seed departments/categories, staff columns, token backfill |
| RBAC / sessions | `backend/auth.js` | bcrypt verify, session start/end, role vocabulary, transition/bounce/reassign access checks, timing-safe login |
| Privacy transforms | `backend/privacy.js` | Hour-bucketing for anonymous rows, explicit UTC ISO-8601 wire format, "presenting" rows |
| Redaction | `backend/redact.js` | Email regex pass + `compromise` person-name pass → `[REDACTED]` |
| Seed scripts | `backend/seed-users.js`, `backend/create-staff.js` | 50 test students; 4 demo staff accounts |
| SPA shell | `frontend/src/App.jsx` | Session state owner, view switching, staff indicator |
| API client | `frontend/src/api.js` | fetch wrapper with `credentials: include` against `http://localhost:4000` |
| Submission form | `frontend/src/SubmissionForm.jsx` | Request/complaint form, redaction preview gate, token receipt |
| Browse list | `frontend/src/SubmissionList.jsx` | Filtered list, role-scoped action rows (advance/bounce/reassign) |
| Track view | `frontend/src/TrackSubmission.jsx` | Token lookup + merged timeline |
| Staff login | `frontend/src/StaffLogin.jsx` | Sign-in surface |
| Access mirror | `frontend/src/staffAccess.js`, `statuses.js`, `datetime.js` | Client-side button visibility; status vocabulary; IST timestamp display |
| Test suite | `backend/tests/*` | 4 suites + harness + runner (356 assertions) |

## 7. Data flow

**CONFIRMED** from route code.

**Submission (student):**
```
Form → POST /submissions/redact-preview (optional, courtesy)
     → POST /submissions  {type, title, description, category, dept, location, is_anonymous, visibility}
         server: validate → redactNames(title)+redactNames(description) always → generate 128-bit token
         → one transaction: INSERT submissions (+ submission_token, visibility)
                            + INSERT status_history ('submitted')
                            + OPTIONAL INSERT identity_map (only if user_email names a seeded user)
         → 201 { id, submission_token, redacted-flag }  ← token given EXACTLY once
```
- `identity_map` is never joined in the normal listing/creation path. The frontend never sends `user_email`, so in practice `identity_map` stays empty — see "unfinished".

**Read/browse (anyone or staff):**
```
GET /submissions?[includeClosed=true] → SQL visibility scope chosen by session role
   no session → visibility='public'
   department_staff → public + private rows of own department
   triage → public + department_id IS NULL
   council / admin → everything
→ presentSubmissions() (bucket + UTC-ISO) → JSON
```

**Track (submitter, accountless):**
```
GET /submissions/token/:token  (exact 32-hex-char equality, no visibility filter — token IS the credential)
→ submission + merged status_history + reassignment_history timeline, bucketed if anonymous
```

**Staff status advance / triage:**
```
PATCH /submissions/:id/status  (gate: requireTransitionAccess → checkTransitionAccess)
   only the single allowed next status (state machine), reason required (≤255), all in a transaction
   INSERT status_history {old, new, reason, changed_by}
POST /submissions/:id/bounce    (department declines → department_id=NULL, audit in reassignment_history)
POST /submissions/:id/reassign  (triage/admin assigns, refused if already routed)
GET  /submissions/:id/identity  (ADMIN ONLY — resolves token → real person)
```

## 8. What the current implementation actually does

**CONFIRMED** — verified by running the full test suite (`npm test`: **356 passed, 0 failed**) and a live smoke test:

- File anonymous or named submissions as **request** or **complaint**, with optional category/department/location and a public/private visibility choice.
- **Server-side redaction** of person names + email addresses, with a pre-submission preview held as an explicit confirm gate.
- Issue a **one-time 128-bit token** and let the holder track their submission — including a merged status + reassignment timeline — with no account.
- **Hour-bucket timestamps** for anonymous submissions in every displayed response, while sorting still runs on the real column.
- **Staff accounts** (4 demo logins), cookie sessions, session-fixation-defeating re-generation at login, timing-safe login (dummy bcrypt hash against unknown emails).
- **Status state machine**: `submitted → acknowledged → in_progress → pending_council_review → resolved → closed`, strictly one-step, enforced both in code and a DB CHECK constraint, with an audit trail (`changed_by`).
- **Triage bounce-back**: department → triage → reassign, split so no single role can do both halves.
- **Role-scoped visibility** in SQL, plus admin-only identity unmasking.
- **356-assertion test suite** covering API regression, bounce-back, RBAC, CORS, redaction, visibility scoping, and real React components rendered under jsdom against the real server.

## 9. What appears unfinished

- **The current working tree is uncommitted.** The visibility model (DB column, SQL scoping, form checkbox, list badge, `includeClosed` filter) plus `visibility.test.mjs` exist only as uncommitted changes on top of the 2026-09-29 test-suite commit. **CONFIRMED** via `git status`. It is fully implemented and green — it just needs a commit.
- **Identity capture is wired but dead.** `POST /submissions` accepts `user_email` and writes `identity_map`, but the form never sends it; `identity_map` currently has 0 rows. There is no registration UI, so the admin-only unmask route has nothing to reveal. **CONFIRMED** (0 rows in `identity_map`).
- **README roadmap is stale** *and* wrong: it lists "Role-Based Access Control (RBAC) … *(Pending)*", "Department triage routing and bounce-back workflow *(Pending)*" — both are now built and tested. **CONFIRMED**.
- **README run instructions are broken**: it tells you to `cd backend && npm run dev`, but backend has no `dev` script (only `test`). **CONFIRMED** (`npm run dev` → "Missing script: dev"). The README also references a wrong repo URL and has mangled markdown fences.
- **`.env` is inert.** `backend/.env` exists with `SESSION_SECRET` but nothing loads `.env` (no dotenv anywhere) — the variable only takes effect if exported into the environment manually. **CONFIRMED** (grep for dotenv → nothing; code reads `process.env.SESSION_SECRET` directly).
- No media upload / geotagging (planned per `UpUntil29Sep.md`; the feature was never started).
- No duplicate-complaint clustering engine (design doc §3; planned only).
- No rate limiting anywhere (design doc §2.2 calls for abuse-rate-limiting on submissions; not implemented).
- No "suggested routing" classifier from the design doc §4 (only "Route for me" as an empty select).
- `frontend/index.html` still has title `frontend` and `frontend/README.md` is the un-edited create-vite template. **CONFIRMED**.

## 10. What appears broken

- **Run-instruction breakage** (see §9) — `npm run dev` fails with no `dev` script; there is no `start` script either. The server runs fine with `node server.js`.
- **`backend/.env` silently unused** — someone setting `SESSION_SECRET` there expecting it to take effect would be surprised.
- **Nothing else is visibly broken**: the live smoke test exercised create, login-rejection, listing, token lookup, and redaction; the test suite passes clean. The one lint signal is a single `react(set-state-in-effect)` warning in `SubmissionList.jsx:83` (a `load()` setState in an effect) — a code-smell, not a failure. **INFERRED** as low risk: flagged by oxlint.

## 11. Experimental / prototype code

- **Essay-style security comments everywhere.** Almost every non-trivial function has a multi-paragraph justification (e.g. the `hasOwn` vs `??` distinction in the visibility lookup at server.js:162-167, the same-second history-ordering analysis at server.js:882-889). This is prototype-as-learning-material — the code is as much *documentation of design reasoning* as it is software.
- **`UpUntil29Sep.md`** — a handoff prompt written for exactly this archaeology exercise ("I have forgotten why I created this project"). Shows the project was run with AI-assist throughout.
- **`prepare-for-claude.sh`** — a one-off script that zips the project onto a Windows Desktop for handing to another AI.
- Idempotent **in-place ALTER migrations** in `db.js` (PRAGMA `table_info` guards) instead of a real migration system — explicitly acknowledged ("this project has no migration system").
- The Vite **`ssrLoadModule` + jsdom** component tests, including a hard-won lesson captured in a comment about `react-dom` deciding `canUseDOM` once at import time (frontend.test.mjs).

## 12. External APIs / services

**CONFIRMED:** none that are live.
- `compromise` runs entirely in-process ("it never makes a network call and no complaint text leaves the machine").
- No external auth (no OAuth), no email service, no maps/geolocation, no storage/CDN.
- The only network surface is the local frontend↔backend pair.
- **INFERRED** upstream use of external AI assistance (OpenCode / Claude/Gemini per README and `UpUntil29Sep.md`), but that is not a runtime dependency.

## 13. Configuration / environment variables

**CONFIRMED** (from code):
- `PORT` — backend listen port (default `4000`). server.js:1027
- `CORS_ORIGIN` — comma-separated allowed origins (default `http://localhost:5173`). server.js:24
- `SESSION_SECRET` — session signing secret; **hard error if unset when `NODE_ENV=production`**, dev fallback otherwise (with a warning). auth.js:69-84
- `NODE_ENV` — gates the SESSION_SECRET requirement.
- `GAP_DB_PATH` — overrides the SQLite file path; **used only by the test suite to isolate its temp DB** ("Never point GAP_DB_PATH at backend/gap.db" — tests/README). db.js:12

There is **no `.env.example`**. `backend/.env` exists with `SESSION_SECRET` but is not auto-loaded (see §9/§10).

## 14. How to run it locally

**CONFIRMED** (this investigation ran the backend live on a temp DB; the README's own steps are wrong):

```bash
# Terminal 1 — backend (no dev script exists; run node directly)
cd backend
npm install          # already installed in the repo working dir
node server.js       # → http://localhost:4000  (optional: PORT=, SESSION_SECRET=, CORS_ORIGIN=)

# Terminal 2 — frontend
cd frontend
npm install
npm run dev          # → http://localhost:5173
```

- Demo data (3 departments, 4 categories) is auto-seeded by `db.js` on boot.
- Staff accounts: `node create-staff.js` in `backend/` prints the 4 demo logins (also already seeded in the repo's `gap.db`):
  - `staff.hostel@uni.edu` / `hostel-staff-demo` (department staff, Hostel Maintenance)
  - `triage@uni.edu` / `triage-demo` (triage)
  - `council@uni.edu` / `council-demo` (council)
  - `admin@uni.edu` / `admin-demo` (admin)
- Tests: `cd backend && npm test` (356 passing). Flags: `--filter bounce`, `--port 4480`.
- Students: no account — file anonymously and keep the token, or just browse.

## 15. What you'd see if it runs successfully

**CONFIRMED** by running it:
- Backend logs: a `[auth] SESSION_SECRET is not set` warning (harmless in dev) then `Backend server running on http://localhost:4000`.
- `http://localhost:5173` shows the **Grievance Redressal** SPA — teal/aqua "glass" themed header with **Submit / Browse / Track** tabs and a staff-session indicator.
- Submit: request vs. complaint radio, title/description/location, category + department dropdowns (from the API), **Submit Anonymously** and **Show on public feed** checkboxes. Typing text containing a name or email triggers a confirmation preview showing `[REDACTED]` before anything is stored; submitting shows a **token receipt** with a Copy button ("Save this code to check your status later").
- Browse: a list of submissions with colored status badges, filtered by type, "Show closed" toggle, and — for logged-in staff — per-row controls (advance status with a reason; "Not our department"; department assignment picker for triage/admin), plus a "Private" badge on private rows.
- Track: paste the 32-hex code → submission card with a merged status/reassignment **timeline**.
- `/staff/login`: sign in with demo credentials; the app redirects to Browse showing live action buttons.

## 16. Most important files

| Priority | File | Why it matters |
|---|---|---|
| 1 | `backend/server.js` | Every route, every transaction, every authorization gate. The single place to understand the whole API. |
| 2 | `backend/db.js` | Full schema + evolution strategy (idempotent migrations, identity separation, RBAC columns). |
| 3 | `backend/auth.js` | The RBAC rules — roles, per-transition access checks, timing-safe login, session handling. |
| 4 | `backend/privacy.js` | The anonymity display layer (bucketing, UTC wire format). |
| 5 | `backend/redact.js` | The redaction pipeline — the most novel privacy feature. |
| 6 | `frontend/src/SubmissionForm.jsx` | The student-facing core: preview gate, token receipt, visibility defaults. |
| 7 | `frontend/src/SubmissionList.jsx` | Staff workflows in the UI (advance/bounce/reassign) + role-scoped buttons. |
| 8 | `frontend/src/staffAccess.js` + `statuses.js` | Client mirror of server access rules and the status state machine. |
| 9 | `frontend/src/api.js` | The single fetch layer carrying `credentials: include`. |
| 10 | `backend/tests/` (+ `tests/README.md`) | 356 assertions proving what actually works; the README documents hard-won contracts. |
| 11 | `university-complaint-platform-design.md` | The design intent — the map the code implements. |
| 12 | `README.md` | The (stale) public identity of the project. |
| 13 | `backend/seed-users.js`, `backend/create-staff.js` | Demo/test data scripts. |

## 17. Evidence of original motivation / design decisions

**CONFIRMED:**
- The design doc's *"Appendix: A Suggested Build Path (for learning by building)"* names the motivation outright — it is a **learning-by-building** exercise, staged from CRUD → RBAC → anonymity → workflows → redaction → clustering.
- Design-doc §2.1's phrase: *"Anonymity shouldn't depend on an admin remembering not to query a field — it should be architecturally impossible in the common path."* — this single line is essentially the project's thesis.
- The `submitted_by` DEPRECATED comment (db.js:46) and `identity_map`'s "never joined in the normal listing" comment show the anonymity design hardening *during* development (visible in git: identity was originally on the row, then moved).
- Git ordering tells the story: Baseline CRUD (Sep 26) → status workflow → token lookups → token-leak fix ("stop leaking submission_token", `0c2b7d4`) → timestamp bucketing → staff sessions → live reference-data endpoints → bounce-back → test suite (Sep 29) → visibility model (uncommitted).
- `UpUntil29Sep.md` shows the author's actual concern at handoff: "the evals needs to be done", "what things could have a potential breakdown".

## 18. Technical concepts probably being learned

**INFERRED** (from the code's own comments + the design doc's explicit "how to learn this" appendix):

1. **Database/relational design**: schema-first modelling, ENUM/vocabulary as CHECK constraints, FK actions (`ON DELETE RESTRICT/SET NULL/CASCADE`), and retrofitting schema via idempotent migrations.
2. **Anonymity / privacy engineering**: tokenization, structural identity separation, metadata removal, timestamp bucketing, EXIF/stylometric threat modelling.
3. **Security fundamentals**: SQL injection via bound parameters, timing side channels (dummy bcrypt), session fixation, CORS + credentials semantics, enumeration attacks, rate-limit reasoning.
4. **RBAC + session management**: stateful cookie sessions vs JWTs, role matrices, department scoping, least-privilege.
5. **State machines & audit trails**: linear workflow enforcement, append-only history, "no silent edits" accountability.
6. **NLP/NER basics** via `compromise`: entity extraction, precision/recall trade-offs, fail-safe bias.
7. **Testing discipline**: custom test harness, DB isolation (env-var injection), integration + headless component testing, "assert the behaviour the code has, not what you expected."
8. **Cross-origin app architecture**: Vite↔Express split, credential-bearing cookies.
9. **Writing code as documentation** — communicating design reasoning to a reviewer/another AI.

## 19. What it would take to make this a clean, presentable project

**INFERRED / recommended:**

1. **Commit the working tree** — the visibility feature is done and green; it's just unreleased.
2. **Fix the README**: correct the run commands (`node server.js`, not `npm run dev`), fix the repo URL and fences, un-stale the roadmap (RBAC + bounce-back are done), document the demo logins and the test suite. Optionally remove the fake shields badges (they link to a `LICENSE` that doesn't exist).
3. **Load `.env` properly** (add `dotenv` or document env export) and ship a real `.env.example`; explain `SESSION_SECRET`, `CORS_ORIGIN`, `PORT`.
4. Add `start`/`dev` npm scripts to the backend so the README isn't lying.
5. Either **wire up or delete the identity path**: add a registration/email field to the form (and a policy for when `identity_map` rows are allowed), or remove the dead `user_email` branch and document that anonymity is total.
6. **Reset or re-seed demo data**: currently the committed-in-repo `gap.db` holds 5 test grievances; gitignored, so it won't ship, but a `npm run seed` story would help.
7. Optional hardening for a "real" look: swap MemoryStore sessions for a real store, add rate limiting, add HTTPS/`secure` cookie handling, upgrade to a proper migration tool, serve the built SPA from Express instead of two servers.
8. Add a top-level `LICENSE` (MIT is claimed in the badge; no license file exists), and replace the bumper-sticker comments for a production audience if desired.

## 20. Recommendation

**CONFIRMED state supports: "finish" the current slice, then "extract an idea."**

- The platform is **working and unusually well-tested** (356 green assertions, live smoke-test verified). The uncommitted visibility work is complete but not committed — that's the *only* "finish" step with visible payoff right now.
- But as a *deployable product* it's a prototype: no persistence-session store, no rate limiting, no deployment config, no real identity flow, WordPress-style demo data. Pushing it to production would be rebuilding, not finishing.
- The durable asset is not the code — it's the **anonymity architecture and the reasoning captured in comments/design doc**: structural identity separation, bucket timestamps, redact-on-write, token-as-credential, split bounce/reassign authority. That idea is worth **extracting** as a reference architecture or a new, better-engineered build (TypeScript + Postgres + real migrations + a real session store) if the goal becomes a real deployment.
- If the goal was *just* to learn, the honest label is **archive**: commit the final slice, keep it as a portfolio piece demonstrating privacy engineering and testing.

My recommendation in one line: **commit the visibility work, fix the README (finish), keep it as a reference/portfolio project (archive), and extract the anonymity patterns into any future production attempt (extract)**. Do not try to productize this codebase as-is (rebuild).

---

## A. A 5-sentence explanation you could give another person

> I built a web platform where university students can file service requests and complaints, wholly or partially anonymously, and track the outcome later just by keeping a private code. The core idea is that anonymity has to be guaranteed by the system's structure rather than by policy: a student's identity lives in a completely separate database table that normal query paths can never reach, and even timestamps are rounded to the hour so metadata can't quietly identify someone. The server also redacts names and email addresses out of complaint text using a small local NLP library, and every grievance moves through a strict, logged status workflow handled by staff accounts with role- and department-scoped permissions. It's a full React + Express + SQLite application with a deliberate 356-check automated test suite that runs completely isolated from real data. I built it in about four days mainly to learn privacy engineering, RBAC, and database design by building something real.

## B. Suggested GitHub README structure

1. **Title + one-line tagline** ("Privacy-first grievance redressal for campus communities")
2. **Why this exists** — the anonymity problem statement (2 short paragraphs, the §2.1 thesis)
3. **What it does** — 4–6 bullets: dual workflows, structural anonymity, redaction, token tracking, lifecycle + audit, staff RBAC/triage
4. **Architecture diagram** — the SPA ↔ API ↔ SQLite split and the identity_separation callout
5. **Security & privacy model** — tokenization, bucketing, redaction, SQL-scoped visibility, admin-only unmask (this is the differentiator; give it real space)
6. **Tech stack table**
7. **Getting started** — prerequisites, install, run backend (`node server.js`), run frontend (`npm run dev`), demo logins table, run tests
8. **API reference** — table of endpoints + auth requirements
9. **Database schema** — summary ER + the two history tables
10. **Screenshots/GIF** (missing today — worth adding)
11. **Roadmap / status** — truthful (what's done, what's planned: media upload, clustering, rate limiting, real session store)
12. **Limitations** — MemoryStore sessions, no rate limiting, redaction scope, styling, demo credentials
13. **License** — add a real MIT LICENSE file first
14. **Contributing** (optional)

## C. The 5 most important things to personally understand before claiming you built this

1. **Why `identity_map` is a separate, un-joined table** — and why that, not any permission check, is the entire anonymity guarantee (backend/db.js:228-240; design doc §2.1).
2. **How visibility is enforced in SQL, not filtered in JS** — the `VISIBILITY_SCOPE_SQL` table and why filtering in a `res.json` would be a security hole (backend/server.js:132-213).
3. **The status state machine + `checkTransitionAccess`** — why transitions are strictly one-step, why `department_id` matching uses "null never equals null", and why bounce/reassign roles are split so no single role can do both (backend/auth.js:47-66, 215-305).
4. **The redaction asymmetry** — that redact-on-detection runs *unconditionally on the server* (not client-gated) because a false positive (masked word) is cheaper than a false negative (a name stored forever) (backend/redact.js:23-31).
5. **The test-suite boundary** — how `GAP_DB_PATH` + the live-DB fingerprint keep the tests from ever touching real grievance data, and what the 356 assertions actually guarantee (backend/tests/README.md; tests/lib/server.mjs).

## D. Unanswered questions

1. What does "GAP" stand for? (cookie `gap.sid`, `GAP_DB_PATH`, commit "working GAP platform") — no expansion anywhere in the repo.
2. Whose institution was this for? The design references a real-ish university system (hostels, mess, student council) but no university name appears; demo data is generic.
3. Was `identity_map` ever meant to be populated by real students, or was it purely an architectural demonstration? The frontend has no path to fill it.
4. Why did development stop exactly at the visibility feature with a full green test suite but no commit?
5. The `user_email` acceptance path suggests an earlier plan for a registered-student flow — what happened to it?
6. Who was the intended *reviewer*? The essay-style comments read like they were written for an AI or a code-review partner; `UpUntil29Sep.md` confirms a handoff intent.
7. Is there an existing deployment or was it always localhost-only? (No deployment config, but `frontend/dist/` was built at some point.)
8. `DATETIME` vs `TIMESTAMP` column mixing in `db.js` (submissions.status_history use `DATETIME`, reassignment_history uses `TIMESTAMP`) and `sqlite_sequence` showing a deleted submission id 4 (ids jump 3→5) — was a row manually deleted during testing?