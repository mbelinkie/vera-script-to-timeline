import type { SqlPool } from "@vera/project-authorization";

export interface LastChange { projectId: string; actorId: string; at: Date }

/**
 * Research #1103: who last changed each script this person may see, and when, for their Home.
 * Research names the people; a project that is absent has a script nobody has changed yet.
 *
 * A change is a live edit, a script or Ideas saved another way, or a comment that is still there.
 * Opening a script writes `seed` and `document_save` rows, and the server writes live edits into the
 * saved script a little later. Neither is a change, so neither gives its own time or person.
 * Settings, spelling words, locks, builds and recordings are not changes to the script.
 *
 * Each part reads the newest rows by sequence, which is indexed. By time it would read every edit.
 */
export async function lastChangesFor(pool: SqlPool, personId: string): Promise<LastChange[]> {
  const db = await pool.connect();
  try {
    const { rows } = await db.query<{ project_id: string; actor_id: string; at: Date }>(
      `SELECT p.id AS project_id, latest.actor_id, latest.at
       FROM public.project_members m
       JOIN public.users u ON u.id=m.user_id AND u.admission_disabled=false
       JOIN public.projects p ON p.id=m.project_id AND p.state='active'
       CROSS JOIN LATERAL (
         SELECT changed.actor_id, changed.at FROM (
           (SELECT actor_id, created_at AS at FROM stt_live_updates
             WHERE project_id=p.id AND origin='client' ORDER BY live_sequence DESC LIMIT 1)
           UNION ALL
           (SELECT updated_by, updated_at FROM stt_document_heads
             WHERE project_id=p.id AND revision>0 AND revision IS DISTINCT FROM (
               SELECT document_revision FROM stt_live_materializations
               WHERE project_id=p.id AND document_revision IS NOT NULL ORDER BY live_sequence DESC LIMIT 1))
           UNION ALL
           (SELECT updated_by, updated_at FROM stt_idea_heads
             WHERE project_id=p.id AND revision IS DISTINCT FROM (
               SELECT ideas_revision FROM stt_live_materializations
               WHERE project_id=p.id AND ideas_revision IS NOT NULL ORDER BY live_sequence DESC LIMIT 1))
           UNION ALL
           (SELECT actor_id, created_at FROM stt_comment_events
             WHERE project_id=p.id AND position('"kind":"delete"' in operation_json)=0
               AND position('"redacted":true' in operation_json)=0
             ORDER BY comment_revision DESC LIMIT 1)
         ) changed ORDER BY changed.at DESC LIMIT 1
       ) latest
       WHERE m.user_id=$1 ORDER BY p.id`, [personId]);
    return rows.map(row => ({ projectId: row.project_id, actorId: row.actor_id, at: row.at }));
  } finally { db.release?.(); }
}
