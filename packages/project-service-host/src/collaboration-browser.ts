// esbuild uses this browser-only entry; the host never imports this module.
import { findDraftRowText, type BrowserAccess, type CollaborationClient, type RetainedRestoreDraft,
  type RestoreDraftStore } from "@vera/project-collaboration/client";

export { CollaborationClient, captureLiveCommentAnchor, connectBrowserCollaboration,
  CLOSE_ACCESS_REMOVED, CLOSE_ACCOUNT_SESSION_ENDED, CLOSE_MEMBERSHIP_CHANGED } from "@vera/project-collaboration/client";
export { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";

export function browserRestoreDraftStore({ actorId, projectId }: Pick<BrowserAccess, "actorId" | "projectId">): RestoreDraftStore {
  const prefix = `vera.authoring.restore-draft.${actorId}.${projectId}.`;
  return {
    load() {
      const drafts: RetainedRestoreDraft[] = [];
      try {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith(prefix)) continue;
          const item = localStorage.getItem(key);
          if (!item) continue;
          try {
            const draft = JSON.parse(item) as RetainedRestoreDraft;
            if (draft?.id === key.slice(prefix.length) && draft.root) drafts.push(draft);
          } catch { /* A corrupt record does not hide other drafts. */ }
        }
      } catch { /* Storage may be disabled by the browser. Saving reports failures. */ }
      return drafts;
    },
    save(draft) {
      // Each draft has its own key so two tabs can retain edits independently.
      localStorage.setItem(prefix + draft.id, JSON.stringify(draft));
    },
  };
}

/** Track the exact shared-text changes since this editor displayed the row. */
export function watchDraftRowText(client: CollaborationClient, rowId: string, basis: string) {
  const text = findDraftRowText(client.doc, rowId);
  if (!text || text.toJSON() !== basis) return null;
  const edits: { at: number; end: number; inserted: number }[] = [];
  const observe: Parameters<typeof text.observe>[0] = ({ delta }) => {
    let at = 0;
    for (const change of delta) {
      if (change.retain) at += change.retain;
      else if (change.delete) edits.push({ at, end: at + change.delete, inserted: 0 });
      else if (typeof change.insert === "string") {
        edits.push({ at, end: at, inserted: change.insert.length });
        at += change.insert.length;
      }
    }
  };
  text.observe(observe);
  return {
    basis,
    get changed() { return edits.length > 0; },
    map(start: number, end: number, editing: boolean) {
      if (findDraftRowText(client.doc, rowId) !== text) return null;
      for (const edit of edits) {
        const { at, end: removedEnd, inserted } = edit;
        // An edit may only replace the same characters from its displayed
        // basis. A peer's insertion inside that range also makes it stale.
        if (editing && at < end && removedEnd > start) return null;
        const collapsed = start === end;
        const map = (offset: number, after: boolean) => {
          if (offset < at || offset === at && !after) return offset;
          if (offset <= removedEnd) return at + inserted;
          return offset + inserted - (removedEnd - at);
        };
        start = map(start, editing || !collapsed);
        end = collapsed ? start : Math.max(start, map(end, false));
      }
      return { start, end };
    },
    close() { text.unobserve(observe); },
  };
}
