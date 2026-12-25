// Example C07, "Row moved + Footage cut point moves": r5 moves from between r4 and r6 to
// between r7 and r8, and its cut from Footage 1 to Footage 2 comes earlier. One decision.
import { EVIDENCE, five, rows, script } from "./harbor.js";

const rest = () => [rows[8](), rows[9](), EVIDENCE(), rows[10]()];
export const c07 = () => ({
  id: "C07", name: "Row moved + Footage cut point moves", summary: "Row moved · Footage cut point moves",
  relation: "Same section · two rows apart · one move", edits: "Row updated · 2 edits",
  plan: "Planned for v4: move the row and move the Footage cut point as one indivisible update. Verification is still required.",
  older: script([rows[4](), five(), rows[6](), rows[7](), ...rest()], { music: true }),
  newer: script([rows[4](), rows[6](), rows[7](), five("which changes"), ...rest()], { music: true }),
});
