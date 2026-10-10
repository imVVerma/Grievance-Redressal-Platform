// The status vocabulary for the whole app, in one place — matching the CHECK
// constraint on submissions.status in the backend schema.
//
// `next` is the only status a submission may move to from this one. The list
// view reads it directly, so the UI can never offer a skip or a backward step;
// the backend enforces the same order independently.
//
// Colour is not here: it is a theme concern and lives as a token in index.css,
// bound by the `status-<value>` class added where a status is rendered.
const STATUS_META = {
  submitted: { label: "Submitted", next: "acknowledged" },
  acknowledged: { label: "Acknowledged", next: "in_progress" },
  in_progress: { label: "In progress", next: "pending_council_review" },
  pending_council_review: { label: "Pending council review", next: "resolved" },
  resolved: { label: "Resolved", next: "closed" },
  closed: { label: "Closed", next: null },
};

export function statusMeta(status) {
  return STATUS_META[status] ?? { label: status, next: null };
}

export function labelForStatus(status) {
  return statusMeta(status).label;
}

// null means the workflow is finished and no action should be offered.
export function nextStatusFor(status) {
  return statusMeta(status).next;
}
