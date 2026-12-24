// Example C05, "3 rows removed": r11 to r13 are gone, so r10 is followed directly by r14.
import { EVIDENCE, rows, script } from "./harbor.js";

const before = () => [rows[8](), rows[9](), EVIDENCE(), rows[10]()];
export const c05 = () => ({
  id: "C05", name: "3 rows removed",
  summary: "Status page, archival photograph and maintenance-video page removed · one atomic change",
  relation: "3 rows removed · one update", accept: "Script removes these 3 verified rows on Reconcile.",
  plan: "Planned for v4: remove these 3 rows. Verification is still required.", skipped: "Kept — skipped.",
  older: script([...before(), rows[11](), rows[12](), rows[13](), rows[14]()], { music: true }),
  newer: script([...before(), rows[14]()], { music: true }),
});
