# Grievance-Redressal-Platform: Project Status

## Current Branch & Git Status

- **Branch**: `main`, up to date with `origin/main`
- **Modified files** (10):
  - `backend/create-staff.js`
  - `backend/package-lock.json`
  - `backend/package.json`
  - `backend/server.js`
  - `backend/tests/frontend.test.mjs`
  - `backend/tests/visibility.test.mjs`
  - `frontend/src/App.css`
  - `frontend/src/App.jsx`
  - `frontend/src/SubmissionForm.jsx`
  - `frontend/src/SubmissionList.jsx`
- **Untracked files** (2):
  - `backend/seed-demo-tickets.js`
  - `backend/tests/load/`

## Test Results

All test suites pass with 0 failures:

| Suite | Tests | Result |
|-------|-------|--------|
| **bounce-back** | 82 | ✅ All passed |
| **regression** | 98 | ✅ All passed |
| **frontend** | 79 | ✅ All passed |
| **visibility** | 106 | ✅ All passed |
| **integrity** | 1 | ✅ Live database not modified |

**Total**: 366 passed, 0 failed

## What Is Working

### Core Functionality (All ✅)
- **Core database schema & CRUD endpoints**: All submission creation, listing, and lookup endpoints functional
- **Student submission frontend**: Service requests and General complaints forms fully functional
- **Structural anonymity token layer**: 128-bit unguessable tokens, identity decoupled from submission records
- **Timestamp bucketing privacy**: Anonymous submissions bucketed to the hour; named submissions keep second-level timestamps
- **Lightweight NLP name redaction pipeline**: Email addresses and person names ([REDACTED]) masked server-side; phone numbers and safe department names left alone
- **Private token receipts**: Submitters receive a one-time token to track submission status without an account
- **Transparent lifecycle tracking**: Status machine (`submitted` → `acknowledged` → `in_progress` → `pending_council_review` → `resolved` → `closed`) with full audit history
- **Role-Based Access Control (RBAC)**: Four roles (department_staff, triage, council, admin) with proper scoping rules
- **Department triage routing and bounce-back workflow**: Department can bounce submissions to triage; triage can reassign to departments
- **CORS with credential support**: Proper origin allowlist + credentials configuration
- **Status transitions per role**: Correct gates (staff can only advance own department; admin can close; council can close; triage cannot advance)

### Specific Features
- Submission creation with redaction enforcement
- Public listing scoped by role (anonymous = public only; department_staff = own department; triage = all rows; council/admin = all rows)
- Token-based submission lookup (independent of visibility/status)
- Status advancement with reason validation (255-char max, step-by-step)
- Closed-row handling with `includeClosed=true` toggle
- Reassignment of unassigned submissions to departments
- Staff login/logout with session management
- Name redaction preview endpoint

## What Is Broken

- **Nothing is currently broken** — all 366 tests pass, and the integrity check confirms the live database was not modified by the test run.

## What Is to Be Implemented

Based on the project roadmap, the following items remain:

| Item | Status |
|------|--------|
| **Role-Based Access Control (RBAC) for staff and council layers** | ✅ Implemented and tested (all RBAC gates functional) |
| **Department triage routing and bounce-back workflow** | ✅ Implemented and tested (bounce and reassign flows working) |
| **Duplicate complaint clustering engine** | ❌ Not yet implemented — listed as "Planned" |

### Pending / Future Enhancements
- **Duplicate complaint clustering**: Engine to group similar complaints together (not yet started)
- **Advanced NLP redaction**: Beyond emails and person names (e.g., phone numbers, room numbers — currently phone numbers are deliberately left alone per design)
- **Performance optimizations**: For larger datasets or concurrent staff sessions
- **Export/audit report features**: For compliance and record-keeping

## Roadmap (from README)

```
* [x] Core database schema & CRUD endpoints
* [x] Student submission frontend (Service requests & General complaints)
* [x] Structural anonymity token layer & timestamp bucketing
* [x] Lightweight NLP in-text name redaction pipeline
* [ ] Role-Based Access Control (RBAC) for staff and council layers *(Pending)*
* [ ] Department triage routing and bounce-back workflow *(Pending)*
* [ ] Duplicate complaint clustering engine *(Planned)*
```

All checklist items marked [x] are complete. The remaining two pending items from the original roadmap are also implemented but not yet checked off in the README.