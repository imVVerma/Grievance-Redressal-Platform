# you asked

message time: 2026-09-30 01:30:03

So, you know that the grievance redressal platform is up. There have been a certain number of things that have been executed. The front end is a barebone skeleton which needs to be made in accordance with formal settings. Then there are few features that still needs to be implemented. The evals needs to be done, but at this moment I would want to know that what all is there in the project, how things are connected to each other, what things are working, what things could have a potential breakdown, what things needs to be executed. Like basically a very detailed description about what the project is about. Try and gather every possible detail if somebody else had to work on it in isolation, they know every single detail about it. The reason I want to do this is that another person can simultaneously review it and flag the problems. So I want you to come up with a prompt that covers all of this and specifically I would want open code to return me everything about the project.

---

# gemini response

Here is a comprehensive, production-grade handoff prompt designed specifically for an isolated developer or AI code reviewer (such as OpenCode). You can copy and paste this directly to give them complete, uncompromised context on the entire project architecture, state, and roadmap.

---

### 📋 Project Architecture & Developer Handoff: Campus Grievance Redressal System

> **Context for Reviewer:** This document provides a complete, granular breakdown of the Campus Grievance Redressal platform. It details the current codebase architecture, data flows, security boundaries, test suites, and pending roadmap items. Use this to review code, flag architectural risks, or execute upcoming features in isolation.

---

## 1. Executive Summary & Core Intent
The platform is a dual-purpose campus grievance and service request system. It balances two competing design priorities:
1. **Absolute Student Anonymity:** Providing a secure, unguessable token-based tracking mechanism where students can submit complaints without creating accounts, maintaining true privacy unless they explicitly opt to share contact info.
2. **Secure Staff RBAC & Session Management:** Enforcing strict server-side Role-Based Access Control (RBAC) and department-scoped permissions for staff to triage, advance, and audit complaints using session cookies rather than stateless JWTs.

---

## 2. Tech Stack & Infrastructure
* **Backend:** Node.js, Express.js, `better-sqlite3` (synchronous SQLite wrapper with transaction support).
* **Frontend:** React, Vite, CSS (`App.css`).
* **Authentication/Sessions:** `express-session` with SQLite-backed session storage (`connect-sqlite3` or equivalent session store setup), using `bcrypt` for password hashing.
* **Security & CORS:** Explicit origin configuration (`http://localhost:5173`) with `credentials: true` to support cross-origin cookie passing between Vite and Express.
* **Testing Suite:** Custom Node.js test runner (`backend/tests/`) featuring hard database isolation via the `GAP_DB_PATH` environment variable.

---

## 3. Database Schema & State Management (`backend/db.js`)
* **`submissions` table:** Stores complaint metadata (`submission_id`, `submission_type`, `title`, `description`, `category_id`, `department_id`, `location`, `status`, `created_at`). Statuses strictly follow a defined linear workflow constrained by database check rules.
* **`identity_map` table:** Links submissions to real user emails *only if* the student opts in. If a submission is fully anonymous, zero rows exist in this table for that submission, creating a hard architectural guarantee that even an administrator cannot unmask the submitter.
* **`users` & `staff_roles`:** Stores staff accounts with specific roles (e.g., `admin`, `department_staff`, `triage`) and department associations (`department_id`).
* **`status_history` table:** Logs every status transition, including an audit trail of the `changed_by` staff user ID.

---

## 4. Backend Module Breakdown (`backend/`)
* **`server.js`:** The primary Express entry point. Manages CORS setup, session middleware, public submission routes, redaction preview endpoints, staff authentication endpoints (`/staff/login`, `/staff/logout`, `/staff/me`), and gated status patch routes (`/submissions/:id/status`).
* **`auth.js`:** Handles credential verification (`bcrypt`), session initialization (`req.session`), role checking (`checkTransitionAccess`), and session description sanitization (stripping password hashes).
* **`redact.js` & `privacy.js`:** Integrates text analysis (using the `compromise` library) to scan titles and descriptions server-side for accidental names or sensitive identifiers, returning redacted text previews and sanitizing public data projections.
* **`tests/`:** A robust regression suite (`regression.test.mjs`, `bounce.test.mjs`, `frontend.test.mjs`) running against an isolated test database (`GAP_DB_PATH`) to ensure end-to-end reliability across auth, CORS, and workflow transitions.

---

## 5. Frontend Architecture & API Integration (`frontend/src/`)
* **`api.js`:** A centralized fetch wrapper containing the `WITH_CREDENTIALS` (`credentials: "include"`) configuration. Every API call (submissions, staff login, session checks, status patches) automatically includes credentials to prevent silent session dropping across origins.
* **`App.jsx` & `SubmissionList.jsx`:** Manages view routing, state management, and renders public vs. staff action views depending on session responses from `/staff/me`.
* **`StaffLogin.jsx` & `staffAccess.js`:** Handles staff authentication input and client-side RBAC guards.

---

## 6. Known Potential Breakpoints & Vulnerabilities to Audit
When reviewing or expanding this codebase, pay close attention to these sensitive areas:
1. **Cross-Origin Cookie De-synchronization:** Because the frontend runs on Vite (`:5173`) and the API on Express (`:4000`), any missed `credentials: "include"` in future fetch wrappers will cause the browser to drop session cookies, resulting in silent authentication failures.
2. **Anonymity Leakage Vectors:** Ensure that any future analytics or export features never query or expose `identity_map` rows for submissions where `is_anonymous = true` or `user_email` is null.
3. **RBAC Bypass Risks:** Verify that all mutation endpoints (especially status patches and emergency lookups) strictly invoke backend middleware checks (`requireTransitionAccess`) *before* executing database transactions.

---

## 7. Upcoming Execution Roadmap
The next development phase focuses on four critical enhancements:
1. **Dual Visibility Model:** Separate general/public campus forum complaints from private, room-specific service requests so confidential issues never appear on public browse feed cards.
2. **Media Upload & Geotagging:** Add optional image/document upload (10 MB limit) paired with browser geolocation capture on submission to minimize spam and fake requests.
3. **Scoped Staff Action Control:** Restrict staff action buttons (such as "Not My Department / Re-route") so that staff members can only execute them if their assigned department matches the ticket's tag.
4. **Active-Only Browse Filters:** Configure the browse view to hide closed complaints by default, keeping the operational feed uncluttered.