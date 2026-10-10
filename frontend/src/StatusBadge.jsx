// Small presentational component — maps a status value to a label + theme colour.
// The vocabulary itself lives in ./statuses so it can be shared without
// breaking fast refresh here.

import { statusMeta } from "./statuses";

export default function StatusBadge({ status }) {
  const meta = statusMeta(status);
  // The per-status colour is bound by a `status-<value>` class, which resolves
  // to a token in index.css. An unknown status has no class and falls back to
  // the neutral .status-badge surface.
  return (
    <span className={`status-badge status-${status}`}>{meta.label}</span>
  );
}
