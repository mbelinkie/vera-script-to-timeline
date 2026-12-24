-- People can delete their own comments (#1351), and a deleted comment's text
-- must be gone. The event log stays append-only with one exception: the words
-- and mentions of a create, reply or edit can be removed, once, and the event
-- is then marked redacted. Nothing else about an event can change, no event
-- can be deleted, and a redacted event can never be written again.
CREATE FUNCTION stt_comment_event_guard() RETURNS trigger LANGUAGE plpgsql AS $body$
DECLARE
  -- Saved JSON may escape a NUL or half a surrogate pair, which jsonb refuses to read. Compare with
  -- those replaced, so a comment that contains one can still be deleted.
  unreadable constant text := '\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})';
  before jsonb;
  after jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    before := regexp_replace(OLD.operation_json, unreadable, '\\u0020', 'g')::jsonb;
    after := regexp_replace(NEW.operation_json, unreadable, '\\u0020', 'g')::jsonb;
    IF before->>'kind' IN ('create', 'reply', 'edit') AND NOT before ? 'redacted'
       AND after = (before - 'body' - 'mentionActorIds') || '{"redacted": true}'::jsonb
       AND to_jsonb(NEW) - 'operation_json' = to_jsonb(OLD) - 'operation_json' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'STT comment events are append-only';
END
$body$;

DROP TRIGGER tr_stt_comment_event_immutable ON stt_comment_events;
CREATE TRIGGER tr_stt_comment_event_immutable
  BEFORE UPDATE OR DELETE ON stt_comment_events
  FOR EACH ROW EXECUTE FUNCTION stt_comment_event_guard();
