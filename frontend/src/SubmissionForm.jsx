import { useEffect, useState } from "react";
import { createSubmission, fetchCategories, fetchDepartments, previewRedaction } from "./api";

// The default audience for each kind of grievance. Mirrors
// DEFAULT_VISIBILITY_BY_TYPE on the server, which is what actually decides the
// stored value — this only sets which way the checkbox starts, so the form and
// the server cannot disagree about what a Service request defaults to.
const DEFAULT_VISIBILITY_BY_TYPE = {
  request: "private",
  complaint: "public",
};

const initialForm = {
  submission_type: "request",
  title: "",
  description: "",
  category_id: "",
  department_id: "",
  location: "",
  is_anonymous: false,
  visibility: DEFAULT_VISIBILITY_BY_TYPE.request,
};

// Exported on its own so it can be rendered and inspected in a test without
// driving the whole form.
//
// RedactionPreview is the pre-submission safety net. It shows the exact text
// that will be stored so the change is never a surprise, and it offers a way
// back into the form rather than forcing the masked version on anyone.
export function RedactionPreview({ preview, onConfirm, onEdit, busy }) {
  return (
    <div className="redaction-preview" role="status">
      <h3 className="redaction-preview-title">We found a name in your text</h3>
      <p className="redaction-preview-note">
        To protect the people you mention, names are replaced with{" "}
        <code>[REDACTED]</code> before anything is stored. This is what will be
        saved:
      </p>

      <dl className="redaction-preview-text">
        <dt>Title</dt>
        <dd>{preview.redactedTitle}</dd>
        <dt>Description</dt>
        <dd>{preview.redactedDescription}</dd>
      </dl>

      <div className="redaction-preview-actions">
        <button type="button" className="redaction-confirm" onClick={onConfirm} disabled={busy}>
          {busy ? "Submitting…" : "Submit this version"}
        </button>
        <button type="button" className="redaction-edit" onClick={onEdit} disabled={busy}>
          Edit and check again
        </button>
      </div>
    </div>
  );
}

// Exported on its own so it can be rendered and inspected in a test without
// driving the whole form.
export function TokenReceipt({ token, wasAnonymous, copied, copyFailed, redacted, onCopy, onDismiss }) {
  return (
    <div className="token-receipt" role="status">
      <h3 className="token-receipt-title">Save this code to check your status later</h3>
      <p className="token-receipt-note">
        {wasAnonymous
          ? "You submitted anonymously, so this code is the only way to find this submission again. Copy it somewhere safe — we cannot show it to you a second time."
          : "Copy this code somewhere safe — we cannot show it to you a second time, and it is the only way to check this submission's progress."}
      </p>

      <div className="token-row">
        <input
          type="text"
          className="token-value"
          value={token}
          readOnly
          aria-label="Your submission code"
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className="token-copy" onClick={onCopy}>
          {copied ? "Copied" : "Copy code"}
        </button>
      </div>

      {copyFailed && (
        <p className="token-copy-failed">
          Could not copy automatically — select the code above and copy it manually.
        </p>
      )}

      {redacted && (
        <p className="token-receipt-redacted">
          Note: a name was detected in your text as you submitted it, so we
          stored the redacted version instead. The text you see above is what
          was saved.
        </p>
      )}

      <button type="button" className="token-dismiss" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

export default function SubmissionForm({ onSubmitted }) {
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  // The receipt stays on screen until dismissed or replaced by a new submission.
  // It is the only handle the submitter ever gets, so it is never auto-hidden.
  const [receipt, setReceipt] = useState(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  // Set only when the server says it would mask something. While it is held,
  // nothing has been submitted — the user still has the final say.
  const [preview, setPreview] = useState(null);
  const [checking, setChecking] = useState(false);
  // Department and category options, from GET /departments and GET /categories.
  // These used to be hardcoded arrays in this file, which meant adding a
  // department was a code change and the form could disagree with the database.
  // The server is the only place that knows the real list.
  const [departments, setDepartments] = useState([]);
  const [categories, setCategories] = useState([]);
  // True until both requests settle, successfully or not. The selects are
  // disabled meanwhile so nobody can pick from a list that is still empty and
  // have their choice silently replaced a moment later.
  const [optionsLoading, setOptionsLoading] = useState(true);
  // Shown, never thrown, if the lookup fails. Both fields are optional, so a
  // submitter who cannot reach this list can still file a grievance with a
  // title and a description — losing the dropdowns is a worse outcome than
  // losing the ability to submit at all.
  const [optionsError, setOptionsError] = useState(null);

  const busy = submitting || checking;

  useEffect(() => {
    // Both requests are needed for the form to look complete, but neither is
    // needed to submit, so they are awaited together and a failure in either
    // one is contained rather than taking the other down with it.
    let cancelled = false;
    Promise.allSettled([fetchDepartments(), fetchCategories()]).then(
      ([departmentsResult, categoriesResult]) => {
        if (cancelled) return;
        if (departmentsResult.status === "fulfilled") {
          setDepartments(departmentsResult.value);
        }
        if (categoriesResult.status === "fulfilled") {
          setCategories(categoriesResult.value);
        }
        const failed = [
          departmentsResult.status === "rejected" && "departments",
          categoriesResult.status === "rejected" && "categories",
        ].filter(Boolean);
        if (failed.length > 0) {
          setOptionsError(
            `Could not load ${failed.join(" and ")}. You can still submit — the fields below are optional.`
          );
        }
        // Cleared whether it succeeded or failed, so the selects stop being
        // disabled either way. On failure they are left enabled and empty, which
        // is the degraded state this state machine is built around.
        setOptionsLoading(false);
      }
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Filtered client-side, exactly as before: switching submission_type on the
  // form re-filters the categories already in hand instead of costing another
  // round trip. A category that does not match the current type is cleared,
  // otherwise the form would submit an id the visible list no longer offers.
  const filteredCategories = categories.filter(
    (c) => c.submission_type === form.submission_type
  );

  function update(field, value) {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === "submission_type") {
        // Visibility follows the type, in the same place the category is
        // re-validated, so switching type can never leave the checkbox showing
        // the answer for the other kind. Deliberately not sticky: a stale
        // private/public choice carried across a type change is a silent
        // surprise, and the submitter can always override again afterwards.
        next.visibility = DEFAULT_VISIBILITY_BY_TYPE[value];
        if (next.category_id !== "") {
          const stillValid = categories.some(
            (c) => String(c.category_id) === String(next.category_id) && c.submission_type === value
          );
          if (!stillValid) next.category_id = "";
        }
      }
      return next;
    });
  }

  async function handleCopy() {
    if (!receipt) return;
    try {
      await navigator.clipboard.writeText(receipt.token);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      // Clipboard access needs a secure context and permission; the code is
      // still selectable in the box, so degrade instead of blocking.
      setCopied(false);
      setCopyFailed(true);
    }
  }

  async function sendToServer(title, description) {
    try {
      const created = await createSubmission({
        ...form,
        title,
        description,
        category_id: form.category_id || null,
        department_id: form.department_id || null,
      });
      setReceipt({
        token: created.submission_token,
        wasAnonymous: form.is_anonymous,
        // The server redacts again on the way in, so this can be true even when
        // the preview found nothing — the last edit may have slipped a name past
        // the check. Either way the user is told the stored text was altered.
        redacted: created.redacted === true,
      });
      setCopied(false);
      setCopyFailed(false);
      setForm(initialForm);
      setPreview(null);
      onSubmitted?.();
    } catch {
      setError("Could not submit right now. Try again.");
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);

    if (!form.title.trim() || !form.description.trim()) {
      setError("Title and description are required.");
      return;
    }

    setChecking(true);
    try {
      const result = await previewRedaction({
        title: form.title,
        description: form.description,
      });

      if (result.flaggedCount > 0) {
        // Hold here. Nothing is sent until the user confirms the masked text.
        setPreview(result);
        return;
      }

      // Nothing flagged, so there is nothing to confirm — submit as typed.
      setChecking(false);
      setSubmitting(true);
      await sendToServer(form.title, form.description);
    } catch {
      setError("Could not check your text for names right now. Try again.");
    } finally {
      setChecking(false);
      setSubmitting(false);
    }
  }

  function confirmRedacted() {
    if (!preview) return;
    setSubmitting(true);
    sendToServer(preview.redactedTitle, preview.redactedDescription).finally(() =>
      setSubmitting(false)
    );
  }

  // Hand the masked text back to the form so the user can reword around it
  // rather than being stuck with [REDACTED] forever.
  function editAndRecheck() {
    if (!preview) return;
    setForm((prev) => ({
      ...prev,
      title: preview.redactedTitle,
      description: preview.redactedDescription,
    }));
    setPreview(null);
  }

  return (
    <form onSubmit={handleSubmit} className="submission-form">
      <div className="field-row">
        <label>
          <input
            type="radio"
            name="submission_type"
            value="request"
            checked={form.submission_type === "request"}
            onChange={() => update("submission_type", "request")}
          />
          Service request
        </label>
        <label>
          <input
            type="radio"
            name="submission_type"
            value="complaint"
            checked={form.submission_type === "complaint"}
            onChange={() => update("submission_type", "complaint")}
          />
          General complaint
        </label>
      </div>

      <label className="field">
        Title
        <input
          type="text"
          value={form.title}
          onChange={(e) => update("title", e.target.value)}
          placeholder="e.g. Leaking tap in Room 214"
        />
      </label>

      <label className="field">
        Description
        <textarea
          rows={4}
          value={form.description}
          onChange={(e) => update("description", e.target.value)}
          placeholder="Describe the issue in detail"
        />
      </label>

      <label className="field">
        Location (Building/Room)
        <input
          type="text"
          value={form.location}
          onChange={(e) => update("location", e.target.value)}
          placeholder="e.g. Hostel A, Room 214"
        />
      </label>

      <label className="field">
        Category
        <select
          value={form.category_id}
          onChange={(e) => update("category_id", e.target.value)}
          disabled={optionsLoading}
        >
          <option value="">Not sure / general</option>
          {filteredCategories.map((c) => (
            <option key={c.category_id} value={c.category_id}>
              {c.name}
            </option>
          ))}
        </select>
        {optionsLoading && <span className="field-hint">Loading options…</span>}
      </label>

      <label className="field">
        Department (optional — leave blank if unsure)
        <select
          value={form.department_id}
          onChange={(e) => update("department_id", e.target.value)}
          disabled={optionsLoading}
        >
          <option value="">Route for me</option>
          {departments.map((d) => (
            <option key={d.department_id} value={d.department_id}>
              {d.name}
            </option>
          ))}
        </select>
      </label>

      {optionsError && <p className="form-hint">{optionsError}</p>}

      <label className="checkbox-field">
        <input
          type="checkbox"
          checked={form.is_anonymous}
          onChange={(e) => update("is_anonymous", e.target.checked)}
        />
        <span>Submit Anonymously</span>
      </label>

      <label className="checkbox-field">
        <input
          type="checkbox"
          checked={form.visibility === "public"}
          onChange={(e) => update("visibility", e.target.checked ? "public" : "private")}
        />
        <span>Show on public feed</span>
      </label>
      <p className="form-hint">
        {form.visibility === "public"
          ? "Anyone can see this on the submissions list, without needing a code."
          : "Only the department handling it — plus the staff who triage it — will see this."}
        {!form.is_anonymous && " Your name is not shown either way."}
      </p>

      {error && <p className="form-error">{error}</p>}

      {preview && (
        <RedactionPreview
          preview={preview}
          busy={busy}
          onConfirm={confirmRedacted}
          onEdit={editAndRecheck}
        />
      )}

      <button type="submit" disabled={busy}>
        {checking ? "Checking…" : submitting ? "Submitting…" : "Submit"}
      </button>

      {receipt && (
        <TokenReceipt
          token={receipt.token}
          wasAnonymous={receipt.wasAnonymous}
          redacted={receipt.redacted}
          copied={copied}
          copyFailed={copyFailed}
          onCopy={handleCopy}
          onDismiss={() => {
            setReceipt(null);
            setCopied(false);
            setCopyFailed(false);
          }}
        />
      )}
    </form>
  );
}
