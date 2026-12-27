import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { ScriptSegment } from "./clip-breaker-model.js";

/** Extract a new read-only-in-intent projection of a saved active draft. */
export function scriptSegments(document: ScriptDocumentV2): ScriptSegment[];
