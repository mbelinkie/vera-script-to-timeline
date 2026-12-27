import type { SqlPool } from "@vera/project-authorization";

/**
 * Research #1058: does any script on this server use this Library item? Research asks before it
 * deletes one. A script may use another project's Library, so every project is searched.
 *
 * An item's ID is a UUID, so finding its text finds every kind of reference, also ones added
 * later: in the saved script with its Stash, in Ideas, and in live edits that are not saved yet.
 * Yjs keeps a string's own bytes together, and `escape` leaves those letters as they are.
 */
export async function libraryItemIsUsed(pool: SqlPool, itemId: string): Promise<boolean> {
  const db = await pool.connect();
  try {
    const { rows } = await db.query<{ used: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM stt_document_heads WHERE position($1 in lower(document_json)) > 0)" +
      " OR EXISTS (SELECT 1 FROM stt_idea_heads WHERE position($1 in lower(ideas_json)) > 0)" +
      " OR EXISTS (SELECT 1 FROM stt_live_heads" +
      " WHERE position($1 in lower(encode(decode(state_base64, 'base64'), 'escape'))) > 0) AS used", [itemId.toLowerCase()]);
    const used = rows[0]?.used;
    if (typeof used !== "boolean") throw new Error("library_item_use_unknown");
    return used;
  } finally { db.release?.(); }
}
