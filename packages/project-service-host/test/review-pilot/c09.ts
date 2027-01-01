// Example C09, "Opaque cutaway inserted": r5 gains a cutaway inside its first visual.
import { base, clip, cutaway, ferry, five, housing, HOUSING, id, narration, rows, script, follow } from "./harbor.js";

export const SLOTS = { cutaway: id(53) };
const cut = () => narration(5, HOUSING, at => [base(51, housing()),
  ...cutaway(53, 51, at("Salt and"), at("which changes"), clip(53, "salt-crystal-cu_0915.mov")), follow(52, at("A ferry"), ferry())]);

export const c09 = () => ({
  id: "C09", rowId: id(5), name: "Opaque cutaway inserted", summary: "Opaque Footage cutaway added within existing Footage 1",
  accept: "Script records the cutaway and the Footage 1 return.",
  plan: "Planned for v4: add the cutaway while keeping Footage 1 underneath and resuming it. Verification is still required.",
  older: script([rows[4](), five(), rows[6]()]), newer: script([rows[4](), cut(), rows[6]()]),
});
