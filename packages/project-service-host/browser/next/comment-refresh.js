// #1075: comments on /next/ stay current while the page is open, so an edit or a
// deletion reaches everyone who can see the thread without a reload. Comments have
// their own revision: this never reads or changes the script.
import { commentsClient, projectComments } from "./z58-discussion-state.js";
import { matchingCommentView } from "./z22-data.js";
import { commentPanelView } from "./z45-comments-model.js";

export const REFRESH_MS = 2_500;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = view => view && {...view, commentRevision: 0};

/** Take one read, if it is newer. True when something a reader can see has changed. */
export function adoptComments(saved, fresh) {
  const known = saved.commentDiscussions?.view ?? saved.commentView;
  if (!fresh || fresh.projectId !== saved.head.projectId || !(fresh.commentRevision > (known?.commentRevision ?? -1))) return false;
  if (saved.commentDiscussions) {
    const next = projectComments(fresh, saved);
    if (!next) return false;
    const changed = !same(shown(saved.commentDiscussions.view), shown(next.view));
    saved.commentDiscussions = next.discussions;
    saved.commentPanelView = next.panelView;
    saved.commentView = matchingCommentView(next.view, saved.head);
    return changed;
  }
  // Another sidebar tab is showing: only the marked words and the count need refreshing.
  const evidence = matchingCommentView(fresh, saved.head);
  if (!evidence) return false;
  // The count alone, as Z45 reads it for a hidden panel: no snippets are kept.
  const counts = commentPanelView(fresh, saved.head, false) ?? saved.commentPanelView;
  const changed = !same(shown(saved.commentView), shown(evidence)) || !same(saved.commentPanelView?.groups, counts?.groups);
  saved.commentView = evidence;
  saved.commentPanelView = counts;
  return changed;
}

/** Poll while the page is visible, one read at a time. Returns its stop function. */
export function refreshComments({document, frame, savedProject: saved}, request = fetch) {
  const stopped = new AbortController();
  // The headers of a refused read. A changed membership brings new ones; until then, asking again is no use.
  let timer, composing = false, refused;
  const compose = event => { composing = event.type === "compositionstart"; };
  // Never replace what someone is in the middle of: an unsettled save, or text being composed.
  const occupied = () => document.hidden || composing || saved.commentsBusy?.();
  const next = () => { if (!stopped.signal.aborted) timer = setTimeout(tick, REFRESH_MS); };
  async function tick() {
    const headers = saved.requestHeaders ?? {};
    if (occupied() || headers === refused) return next();
    try {
      const fresh = await commentsClient(headers, request).read(saved.head.projectId, AbortSignal.any([stopped.signal, AbortSignal.timeout(12_000)]));
      if (stopped.signal.aborted) return;
      if (!occupied() && adoptComments(saved, fresh)) frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
    } catch (error) {
      if (stopped.signal.aborted) return;
      if (error?.status === 401 || error?.status === 403) refused = headers;
    }
    next();
  }
  for (const type of ["compositionstart", "compositionend"]) frame.addEventListener(type, compose);
  next();
  return () => {
    stopped.abort();
    clearTimeout(timer);
    for (const type of ["compositionstart", "compositionend"]) frame.removeEventListener(type, compose);
  };
}
