// The saved exporter, not browser script text, is the authority for both the
// preview and the prepared files. Never reuse a response for a different head.
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
export const defaultPrompterOptions = () => ({
  includeSectionNavigation: false, includeNonSpokenAnnotations: true, simplifyCameraChanges: false, includeContext: true,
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
    ...(options.simplifyCameraChanges ? { simplifyCameraChanges: true } : {}),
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

// A label (SECTION, SAY and so on) escapes "]" and "\" in its value; a direction holds no brackets.
const cuePattern = /\[(?:[A-Z]+: (?:\\.|[^\]\\\n])*|[^[\]\n]*)\]/gu;
const cueKind = cue => cue === "[OC]" || cue === "[VO]" ? "camera" : cue.startsWith("[SECTION: ") ? "section" : "direction";
const letters = text => text.replace(/\s+/gu, "");

/**
 * The exported text as the page draws it: rows, each a list of spoken words and
 * bracketed cues. Joining every part gives the row back unchanged, so the page
 * never shows words the presenter's file doesn't have. A camera cue is
 * "unresolved" when a passage with no OC or VO starts there. If the same words
 * also start an ordinary OC passage, neither is marked: the warning names it.
 */
export function prompterRows(text, missing = []) {
  const rows = text.replace(/\n$/u, "").split("\n\n").filter(Boolean).map(row => {
    const parts = [];
    let at = 0;
    for (const match of row.matchAll(cuePattern)) {
      if (match.index > at) parts.push({ kind: "spoken", text: row.slice(at, match.index) });
      parts.push({ kind: cueKind(match[0]), text: match[0] });
      at = match.index + match[0].length;
    }
    if (at < row.length) parts.push({ kind: "spoken", text: row.slice(at) });
    return parts;
  });
  const wanted = new Map();
  for (const item of missing) {
    const words = letters(item.passage?.text ?? "");
    if (words) wanted.set(words, (wanted.get(words) ?? 0) + 1);
  }
  if (!wanted.size) return rows;
  const starts = rows.flatMap(parts => parts.flatMap((part, index) => part.text === "[OC]" && part.kind === "camera" ?
    [{ part, words: letters(parts.slice(index + 1).filter(item => item.kind === "spoken").map(item => item.text).join("")) }] : []));
  for (const [words, count] of wanted) {
    const found = starts.filter(start => start.words.startsWith(words));
    if (found.length === count) for (const { part } of found) part.unresolved = true;
  }
  return rows;
}

/** "13 Dec, 9:40 am", as r3 writes when a script was made. */
export function createdAt(date) {
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  const hours = date.getHours();
  return date.getDate() + " " + month + ", " + (hours % 12 || 12) + ":" + String(date.getMinutes()).padStart(2, "0") + (hours < 12 ? " am" : " pm");
}

export const prompterChanges = count => count === 1 ? "1 line has changed" : count + " lines have changed";
