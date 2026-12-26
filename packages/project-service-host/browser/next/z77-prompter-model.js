// The saved exporter, not browser script text, is the authority for both the
// preview and the prepared files. Never reuse a response for a different head.
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
export const defaultPrompterOptions = () => ({
  includeSectionNavigation: false, includeNonSpokenAnnotations: true,
});

export function savedPrompterHead(saved, edits) {
  const head = edits?.state?.() ?? saved?.head;
  if (!head || (head.save !== undefined && head.save !== "saved") ||
      head.restoreLocked || head.refused || head.sorting ||
      edits?.hasRetainedInput?.() || edits?.pendingWriting?.() ||
      !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      !digestPattern.test(head.digest ?? "") || !saved?.project?.projectId) return null;
  return { projectId: saved.project.projectId, revision: head.revision, digest: head.digest };
}

export function samePrompterHead(a, b) {
  return !!a && !!b && a.projectId === b.projectId && a.revision === b.revision && a.digest === b.digest;
}

export function prompterRequest(head, options) {
  return { expectedRevision: head.revision, expectedDigest: head.digest, settings: {
    includeSectionNavigation: options.includeSectionNavigation,
    includeBeatNumbers: false,
    includeNonSpokenAnnotations: options.includeNonSpokenAnnotations,
  } };
}

export function checkedPrompterPair(pair, head) {
  if (!samePrompterHead(pair, head) || typeof pair.text !== "string" ||
      typeof pair.sidecarJson !== "string" || !digestPattern.test(pair.textSha256 ?? "") ||
      !digestPattern.test(pair.sidecarSha256 ?? "") || !Array.isArray(pair.warnings) ||
      pair.warnings.some(w => !w || typeof w.code !== "string" || typeof w.message !== "string" ||
        typeof w.blockId !== "string" || (w.passage !== undefined &&
          (!w.passage || typeof w.passage.text !== "string" || typeof w.passage.startTokenId !== "string" ||
            typeof w.passage.endTokenId !== "string")))) throw Error("Invalid saved prompter export response");
  return pair;
}

export function missingCameraWarnings(pair) {
  return pair.warnings.filter(w => w.code === "PROMPTER_HOST_VISIBILITY_UNRESOLVED");
}

/** The passage's first words, as r3 names it above the script. */
export function passageName(text, words = 5) {
  const all = text.trim().split(/\s+/u);
  return all.length > words ? all.slice(0, words).join(" ") + " …" : all.join(" ");
}

const cuePattern = /\[(?:\\.|[^[\]\\])*\]/gu;
const cueKind = cue => cue === "[OC]" || cue === "[VO]" ? "camera" : cue.startsWith("[SECTION: ") ? "section" : "direction";
const bare = text => text.replace(/\s+/gu, " ").trim();

/**
 * The exported text as the page draws it: rows, each a list of spoken words and
 * bracketed cues. Joining every part gives the row back unchanged, so the page
 * never shows words the presenter's file doesn't have. A camera cue is
 * "unresolved" when a passage with no OC or VO starts there.
 */
export function prompterRows(text, missing = []) {
  const waiting = missing.map(item => bare(item.passage?.text ?? "")).filter(Boolean);
  return text.replace(/\n$/u, "").split("\n\n").filter(Boolean).map(row => {
    const parts = [];
    let at = 0;
    for (const match of row.matchAll(cuePattern)) {
      if (match.index > at) parts.push({ kind: "spoken", text: row.slice(at, match.index) });
      parts.push({ kind: cueKind(match[0]), text: match[0] });
      at = match.index + match[0].length;
    }
    if (at < row.length) parts.push({ kind: "spoken", text: row.slice(at) });
    for (const [index, part] of parts.entries()) {
      if (part.text !== "[OC]" || !waiting.length) continue;
      const after = bare(parts.slice(index + 1).filter(item => item.kind === "spoken").map(item => item.text).join(" "));
      // Compare only the opening words: a direction may sit inside the passage.
      if (!after.startsWith(waiting[0].split(" ").slice(0, 3).join(" "))) continue;
      part.unresolved = true;
      waiting.shift();
    }
    return parts;
  });
}

/** "13 Dec, 9:40 am", as r3 writes when a script was made. */
export function createdAt(date) {
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  const hours = date.getHours();
  return date.getDate() + " " + month + ", " + (hours % 12 || 12) + ":" + String(date.getMinutes()).padStart(2, "0") + (hours < 12 ? " am" : " pm");
}
