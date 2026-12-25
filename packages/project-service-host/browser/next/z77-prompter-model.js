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
