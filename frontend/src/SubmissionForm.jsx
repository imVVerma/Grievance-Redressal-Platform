import { useEffect, useState } from "react";
import {
  createSubmission,
  fetchCategories,
  fetchDepartments,
  previewRedaction,
  uploadSubmissionAttachments,
} from "./api";

const MAX_ATTACHMENT_COUNT = 3;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// The default audience for each kind of grievance. Mirrors
// DEFAULT_VISIBILITY_BY_TYPE on the server, which is what actually decides the
// stored value — this only sets which way the radio starts, so the form and the
// server cannot disagree about what a Service request defaults to.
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
  // Every grievance is anonymous by construction: the form never collects a
  // name or email, so identity is structurally absent rather than optionally
  // withheld. The flag is sent explicitly so the server's rounding/privacy
  // rules are locked in instead of relying on their default.
  is_anonymous: true,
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
export function TokenReceipt({
  token,
  title,
  submissionType,
  wasAnonymous,
  copied,
  copyFailed,
  downloaded,
  redacted,
  onCopy,
  onDownload,
  onTrack,
  onDismiss,
}) {
  const [confirmingDismiss, setConfirmingDismiss] = useState(false);
  const saved = copied || downloaded;

  function handleDismissClick() {
    if (!saved && !confirmingDismiss) {
      setConfirmingDismiss(true);
      return;
    }
    setConfirmingDismiss(false);
    onDismiss();
  }

  return (
    <div className="token-receipt" role="status">
      <h3 className="token-receipt-title">Save this code to check your status later</h3>
      <p className="token-receipt-note">
        {wasAnonymous
          ? "You submitted anonymously, so this code is the only way to find this submission again. Copy or save it somewhere safe — we cannot show it to you a second time."
          : "Copy or save this code somewhere safe — we cannot show it to you a second time, and it is the only way to check this submission's progress."}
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
          {copied ? "Copied!" : "Copy code"}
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

      <div className="token-actions">
        {onDownload && (
          <button
            type="button"
            className="token-download"
            onClick={() => onDownload({ token, title, submissionType })}
          >
            {downloaded ? "Receipt saved (.txt)" : "Save receipt (.txt)"}
          </button>
        )}
        {onTrack && (
          <button type="button" className="token-track-now" onClick={() => onTrack(token)}>
            Track status now →
          </button>
        )}
      </div>

      {confirmingDismiss ? (
        <div className="token-dismiss-confirm">
          <span>You haven&apos;t copied or saved your code yet. Dismiss anyway?</span>
          <div className="token-dismiss-confirm-actions">
            <button type="button" className="token-dismiss-yes" onClick={handleDismissClick}>
              Yes, dismiss
            </button>
            <button
              type="button"
              className="token-dismiss-cancel"
              onClick={() => setConfirmingDismiss(false)}
            >
              Go back
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="token-dismiss" onClick={handleDismissClick}>
          Dismiss
        </button>
      )}
    </div>
  );
}

const TYPE_DESCRIPTIONS = {
  request: "Something needs fixing or doing — e.g. a leaking tap, broken light or cleaning.",
  complaint: "A problem with a service, rule or behaviour, or something affecting many people.",
};

const VISIBILITY_LABELS = {
  private: "Only me or my room",
  public: "A shared space or many people",
};

const VISIBILITY_HINTS = {
  private: "Only the department handling it — plus the staff who triage it — will see this.",
  public: "Anyone can see this on the submissions list, without needing a code.",
};

export default function SubmissionForm({ onSubmitted, onTrackToken }) {
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  // The receipt stays on screen until dismissed or replaced by a new submission.
  // It is the only handle the submitter ever gets, so it is never auto-hidden.
  const [receipt, setReceipt] = useState(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  // Pending photo evidence selected by the student before submitting: [{ file, previewUrl }].
  const [attachments, setAttachments] = useState([]);
  const [uploadWarning, setUploadWarning] = useState(null);
  // Set only when the server says it would mask something. While it is held,
  // nothing has been submitted — the user still has the final say.
  const [preview, setPreview] = useState(null);
  // Held when the name-check call fails: submission proceeds anyway, and names
  // are still masked on the server at save time. A short notice explains that.
  const [previewFailed, setPreviewFailed] = useState(false);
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
        // re-validated, so switching type can never leave the radio showing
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

  function handleDownload({ token, title, submissionType }) {
    const typeLabel = submissionType === "request" ? "Service Request" : "General Complaint";
    const trackingUrl = `${window.location.origin}/?track=${encodeURIComponent(token)}`;
    const content = [
      "Campus Grievance Redressal — Submission Receipt",
      "================================================",
      `Type:          ${typeLabel}`,
      `Title:         ${title}`,
      `Tracking Code: ${token}`,
      `Track URL:     ${trackingUrl}`,
      `Saved At:      ${new Date().toLocaleString()}`,
      "",
      "Keep this file safe. Your tracking code is the only way to check status",
      "updates without an account.",
      "",
    ].join("\n");

    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `grievance-receipt-${token.slice(0, 8)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setDownloaded(true);
  }

  function handleFilesSelected(e) {
    const picked = Array.from(e.target.files || []);
    e.target.value = "";
    if (!picked.length) return;

    setError(null);
    const next = [...attachments];
    for (const file of picked) {
      if (next.length >= MAX_ATTACHMENT_COUNT) {
        setError(`You can attach up to ${MAX_ATTACHMENT_COUNT} images per submission.`);
        break;
      }
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        setError("Only JPEG, PNG, or WebP images are supported.");
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setError("Each image must be 5 MB or smaller.");
        continue;
      }
      next.push({ file, previewUrl: URL.createObjectURL(file) });
    }
    setAttachments(next);
  }

  function removeAttachment(index) {
    setAttachments((prev) => {
      const target = prev[index];
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  }

  async function doSubmit(title, description) {
    try {
      setUploadWarning(null);
      const created = await createSubmission({
        ...form,
        title,
        description,
        category_id: form.category_id || null,
        department_id: form.department_id || null,
      });

      if (attachments.length > 0) {
        try {
          await uploadSubmissionAttachments(
            created.submission_token,
            attachments.map((a) => a.file)
          );
        } catch (uploadErr) {
          setUploadWarning(
            `Your submission was saved, but the photos could not be uploaded: ${uploadErr.message}`
          );
        }
      }

      for (const item of attachments) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      setAttachments([]);

      setReceipt({
        token: created.submission_token,
        title,
        submissionType: form.submission_type,
        wasAnonymous: form.is_anonymous,
        // The server redacts again on the way in, so this can be true even when
        // the preview found nothing — the last edit may have slipped a name past
        // the check. Either way the user is told the stored text was altered.
        redacted: created.redacted === true,
      });
      setCopied(false);
      setCopyFailed(false);
      setDownloaded(false);
      setForm(initialForm);
      setPreview(null);
      // previewFailed is intentionally NOT cleared here: the notice stays while
      // the receipt is on screen so the submitter sees why masking still applied.
      // It is cleared again at the start of the next attempt.
      onSubmitted?.();
    } catch {
      setError("Could not submit right now. Try again.");
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    setPreview(null);
    setPreviewFailed(false);

    if (!form.title.trim() || !form.description.trim()) {
      setError("Title and description are required.");
      return;
    }

    // Only service requests describe a physical place to go fix something, so
    // they need a location; complaints are about an experience or rule and may
    // not have one.
    if (form.submission_type === "request" && !form.location.trim()) {
      setError("Location is required for a service request.");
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
      await doSubmit(form.title, form.description);
    } catch {
      // The name-check call failed (it is a courtesy, never a safety net), so
      // fall back to submitting the text as typed. The server re-redacts on
      // the way in regardless, so masking still happens at save time.
      setPreviewFailed(true);
      setChecking(false);
      setSubmitting(true);
      await doSubmit(form.title, form.description);
    } finally {
      setChecking(false);
      setSubmitting(false);
    }
  }

  function confirmRedacted() {
    if (!preview) return;
    setSubmitting(true);
    doSubmit(preview.redactedTitle, preview.redactedDescription).finally(() =>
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
    <form onSubmit={handleSubmit} className="submission-form" data-testid="submission-form">
      <div className="privacy-banner" role="note">
        <strong>Anonymous by design:</strong> No name, email, or IP is stored. Any person
        names you type are automatically masked before saving.
      </div>

      <div className="choice-cards">
        <label className="choice-card">
          <input
            type="radio"
            name="submission_type"
            value="request"
            checked={form.submission_type === "request"}
            onChange={() => update("submission_type", "request")}
          />
          <span className="choice-card-title">Service request</span>
          <span className="choice-card-sub">Repairs, cleaning, or maintenance</span>
        </label>
        <label className="choice-card">
          <input
            type="radio"
            name="submission_type"
            value="complaint"
            checked={form.submission_type === "complaint"}
            onChange={() => update("submission_type", "complaint")}
          />
          <span className="choice-card-title">General complaint</span>
          <span className="choice-card-sub">Service, rule, or campus-wide issue</span>
        </label>
      </div>

      <p className="form-hint">{TYPE_DESCRIPTIONS[form.submission_type]}</p>

      <label className="field">
        <span className="field-label-row">
          <span>Title</span>
          <span className="char-count">{form.title.length}/120</span>
        </span>
        <input
          type="text"
          value={form.title}
          maxLength={120}
          onChange={(e) => update("title", e.target.value)}
          placeholder="A short summary of the issue"
        />
      </label>

      <label className="field">
        <span className="field-label-row">
          <span>Description</span>
          <span className="char-count">{form.description.length}/2000</span>
        </span>
        <textarea
          rows={4}
          value={form.description}
          maxLength={2000}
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
          placeholder={form.submission_type === "request" ? "e.g. Hostel A, Room 214" : "e.g. Main dining hall"}
        />
      </label>
      {form.submission_type === "request" && !form.location.trim() && !error && (
        <p className="form-hint">Required to route a service request to the right team.</p>
      )}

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

      <fieldset className="visibility-choice">
        <legend>Who does this affect?</legend>
        <div className="choice-cards">
          <label className="choice-card">
            <input
              type="radio"
              name="visibility"
              value="private"
              checked={form.visibility === "private"}
              onChange={() => update("visibility", "private")}
            />
            <span className="choice-card-title">{VISIBILITY_LABELS.private}</span>
            <span className="choice-card-sub">Visible only to assigned staff &amp; triage</span>
          </label>
          <label className="choice-card">
            <input
              type="radio"
              name="visibility"
              value="public"
              checked={form.visibility === "public"}
              onChange={() => update("visibility", "public")}
            />
            <span className="choice-card-title">{VISIBILITY_LABELS.public}</span>
            <span className="choice-card-sub">Listed on the public campus board</span>
          </label>
        </div>
      </fieldset>
      <p className="form-hint">{VISIBILITY_HINTS[form.visibility]}</p>

      <div className="field attachment-field">
        <span className="field-label-row">
          <span>Photo evidence (optional)</span>
          <span className="char-count">
            {attachments.length}/{MAX_ATTACHMENT_COUNT}
          </span>
        </span>
        <label className="attachment-picker">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={busy || attachments.length >= MAX_ATTACHMENT_COUNT}
            onChange={handleFilesSelected}
          />
          <span>
            {attachments.length >= MAX_ATTACHMENT_COUNT
              ? "Maximum 3 photos attached"
              : "Add photos (JPEG, PNG, WebP · max 5 MB each)"}
          </span>
        </label>
        <span className="field-hint">
          EXIF and GPS metadata are stripped automatically before saving.
        </span>
        {attachments.length > 0 && (
          <div className="attachment-preview-grid">
            {attachments.map((item, idx) => (
              <div key={item.previewUrl} className="attachment-thumb-card">
                <img src={item.previewUrl} alt={`Attachment preview ${idx + 1}`} />
                <button
                  type="button"
                  className="attachment-remove"
                  onClick={() => removeAttachment(idx)}
                  aria-label={`Remove photo ${idx + 1}`}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {uploadWarning && <p className="preview-notice">{uploadWarning}</p>}

      {previewFailed && (
        <p className="preview-notice">
          Names are masked automatically when saved. The name-check could not be
          previewed right now, but your text is still scanned server-side before
          it is stored.
        </p>
      )}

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
          title={receipt.title}
          submissionType={receipt.submissionType}
          wasAnonymous={receipt.wasAnonymous}
          redacted={receipt.redacted}
          copied={copied}
          copyFailed={copyFailed}
          downloaded={downloaded}
          onCopy={handleCopy}
          onDownload={handleDownload}
          onTrack={onTrackToken}
          onDismiss={() => {
            setReceipt(null);
            setCopied(false);
            setCopyFailed(false);
            setDownloaded(false);
          }}
        />
      )}
    </form>
  );
}
