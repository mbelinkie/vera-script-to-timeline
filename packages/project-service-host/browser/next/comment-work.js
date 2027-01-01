// What a signed-in reader has written in Comments and not posted, for the discussion and for the page around it.

const kept = new WeakMap();
/**
 * What one signed-in reader has written on this page: drafts, replies that failed, an edit in
 * progress, a deletion being confirmed. A redraw replaces the discussion, and must not take any of it.
 */
export function discussionWork(account) {
  let work = account ? kept.get(account) : undefined;
  if (!work) {
    work = {drafts: new Map(), failedReplies: new Map(), versions: new Set(), unsaved: new Map(), editing: null, deleting: null, sending: false, reattach: null};
    if (account) kept.set(account, work);
  }
  return work;
}

/** Whether this reader wrote something here that was never saved. */
export function hasUnsentComments(account, view) {
  const work = account && kept.get(account);
  if (!work) return false;
  const {drafts, failedReplies, unsaved, editing} = work;
  const body = editing && view?.threads.find(({id}) => id === editing.threadId)?.messages.find(({id}) => id === editing.messageId)?.body;
  return [...drafts.values()].some(({text}) => text.trim()) || failedReplies.size > 0 || unsaved.size > 0 ||
    !!editing?.text.trim() && editing.text.trim() !== body;
}

/** Warn before navigation would discard work kept only by this page. */
export function warnForUnsentComments(event, account, view) {
  if (hasUnsentComments(account, view)) {
    event.preventDefault();
    event.returnValue = "";
  }
}
