// esbuild uses this browser-only entry; the host never imports this module.
import { findDraftRowText, type BrowserAccess, type CollaborationClient, type RetainedRestoreDraft,
  type RestoreDraftStore } from "@vera/project-collaboration/client";

export { CollaborationClient, captureLiveCommentAnchor, connectBrowserCollaboration, sameJson,
  CLOSE_ACCESS_REMOVED, CLOSE_ACCOUNT_SESSION_ENDED, CLOSE_MEMBERSHIP_CHANGED } from "@vera/project-collaboration/client";
export { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";

interface StoredRestoreDraft {
  actorId: string;
  projectId: string;
  draft: RetainedRestoreDraft;
}

async function restoreDraftTransaction<T>(
  mode: "readonly" | "readwrite", operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("vera-authoring-restore-drafts", 1);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore("drafts", { keyPath: ["actorId", "projectId", "draft.id"] });
      store.createIndex("scope", ["actorId", "projectId"]);
    };
    open.onerror = () => reject(new Error("Could not open Restore draft storage", { cause: open.error }));
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction("drafts", mode, { durability: "strict" });
      const request = operation(transaction.objectStore("drafts"));
      transaction.onabort = () => reject(new Error("Restore draft transaction aborted", { cause: transaction.error }));
      transaction.oncomplete = () => resolve(request.result);
    });
  } finally { db.close(); }
}

export function browserRestoreDraftStore({ actorId, projectId }: Pick<BrowserAccess, "actorId" | "projectId">): RestoreDraftStore {
  return {
    async load() {
      const records = await restoreDraftTransaction("readonly", (store) => store.index("scope").getAll([actorId, projectId]));
      return (records as StoredRestoreDraft[]).map(({ draft }) => draft);
    },
    async save(draft) {
      await restoreDraftTransaction("readwrite", (store) => store.put({ actorId, projectId, draft } satisfies StoredRestoreDraft));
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

/**
 * #1979: true when someone else's surviving change is inside this Draft row.
 * Undo of "Add row" or a split removes the row this person created, and with it
 * anything a collaborator has written there since.
 */
export function draftRowHasPeerContent(client: CollaborationClient, rowId: string): boolean {
  const text = findDraftRowText(client.doc, rowId);
  const mine = client.doc.clientID;
  interface Item { id: { client: number }; deleted: boolean; right: Item | null; content: { type?: Shared } }
  interface Shared { _start: Item | null; _map: Map<string, Item> }
  const visit = (shared: Shared): boolean => {
    const items = [...shared._map.values()];
    for (let item = shared._start; item; item = item.right) items.push(item);
    return items.some((item) => !item.deleted &&
      (item.id.client !== mine || item.content.type !== undefined && visit(item.content.type)));
  };
  return text?.parent ? visit(text.parent as unknown as Shared) : false;
}
