// #1075: comments on /next/ stay current while the page is open, so an edit or a
// deletion reaches everyone who can see the thread without a reload. Comments have
// their own revision: this never reads or changes the script.
import { commentsClient, projectComments, viewForHead } from "./z58-discussion-state.js";
import { matchingCommentView } from "./z22-data.js";
import { commentPanelView } from "./z45-comments-model.js";

export const REFRESH_MS = 2_500;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = view => view && {...view, commentRevision: 0, waiting: undefined};

/** Take one read, if it is newer. True when something a reader can see has changed. */
export function adoptComments(saved, fresh) {
  const known = saved.commentDiscussions?.view ?? saved.commentView, revision = fresh?.commentRevision;
  if (fresh?.projectId !== saved.head.projectId) return false;
  saved.keepComments?.(fresh);
  // The same comments again are only of use to a page that could not show all of them last time.
  const unseen = known?.waiting || saved.commentView === null || saved.commentPanelView === null;
  if (!(revision > (known?.commentRevision ?? -1) || unseen && revision === known?.commentRevision) ||
      revision < (saved.commentDiscussions?.confirmedRevision ?? 0)) return false;
  if (saved.commentDiscussions) {
    const next = projectComments(fresh, saved);
    if (!next) return false;
    const evidence = matchingCommentView(next.view, saved.head);
    const changed = !same(shown(saved.commentDiscussions.view), shown(next.view)) || !!saved.commentDiscussions.confirmed ||
      saved.commentView === null || saved.commentPanelView === null;
    saved.commentDiscussions = next.discussions;
    saved.commentPanelView = next.panelView;
    saved.commentView = evidence;
    return changed;
  }
  // Another sidebar tab is showing: only the marked words and the count need refreshing.
  const view = viewForHead(fresh, saved, saved.commentView), evidence = matchingCommentView(view, saved.head);
  if (!evidence) return false;
  // The count alone, as Z45 reads it for a hidden panel: no snippets are kept.
  const counts = !view.waiting && commentPanelView(view, saved.head, false) || saved.commentPanelView;
  const changed = !same(shown(saved.commentView), shown(evidence)) || !same(saved.commentPanelView?.groups, counts?.groups);
  saved.commentView = view.waiting ? {...evidence, waiting: true} : evidence;
  saved.commentPanelView = counts;
  return changed;
}

/**
 * Poll while the page is visible, one read at a time. Returns its stop function. `due` is when the
 * last mount would have read next: a script redrawn again and again must not keep putting that off.
 */
export function refreshComments({document, frame, savedProject: saved}, request = fetch, due = performance.now() + REFRESH_MS) {
  const stopped = new AbortController();
  // The headers of a refused read. A changed membership brings new ones; until then, asking again is no use.
  let timer, composing = false, refused;
  const compose = event => { composing = event.type === "compositionstart"; };
  // Never replace what someone is in the middle of: an unsettled save, or text being composed.
  const occupied = () => document.hidden || composing || saved.commentsBusy?.();
  const next = (at = performance.now() + REFRESH_MS) => {
    due = at;
    if (!stopped.signal.aborted) timer = setTimeout(tick, Math.max(0, at - performance.now()));
  };
  async function tick() {
    const accessHeaders = saved.requestHeaders ?? {};
    if (occupied() || accessHeaders === refused) return next();
    const observeBuild = saved.observeBuild?.();
    const headers = observeBuild ? { ...accessHeaders, "X-VERA-Include-Build-Request": "1" } : accessHeaders;
    try {
      const { buildHandoff, ...fresh } = await commentsClient(headers, request)
        .read(saved.head.projectId, AbortSignal.any([stopped.signal, AbortSignal.timeout(12_000)]));
      if (stopped.signal.aborted) return;
      observeBuild?.(buildHandoff);
      if (!occupied() && adoptComments(saved, fresh)) frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
    } catch (error) {
      if (stopped.signal.aborted) return;
      if (error?.status === 401 || error?.status === 403) refused = accessHeaders;
    }
    next();
  }
  for (const type of ["compositionstart", "compositionend"]) frame.addEventListener(type, compose);
  next(due);
  return Object.assign(() => {
    stopped.abort();
    clearTimeout(timer);
    for (const type of ["compositionstart", "compositionend"]) frame.removeEventListener(type, compose);
  }, {due: () => due});
}
