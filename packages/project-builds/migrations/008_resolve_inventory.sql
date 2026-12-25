-- What DaVinci Resolve on each paired computer offers (#1317). Additive.
-- 005-007 belong to #785 and #76; this file depends only on 001.
-- No file path, operating-system user or raw error text is stored here.

-- Every report the paired agent sent. A resend is recognised by its check id.
CREATE TABLE stt_resolve_checks (
  project_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  check_id uuid NOT NULL,
  outcome text NOT NULL CHECK (
    outcome IN ('checked','not_running','not_found','no_connection','busy')),
  report_digest text NOT NULL CHECK (report_digest ~ '^sha256:[a-f0-9]{64}$'),
  checked_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, agent_id, check_id),
  FOREIGN KEY (project_id, agent_id) REFERENCES stt_project_build_agents(project_id, id)
);
CREATE TRIGGER tr_stt_resolve_checks_immutable
  BEFORE UPDATE OR DELETE ON stt_resolve_checks
  FOR EACH ROW EXECUTE FUNCTION stt_build_record_immutable();

-- The last attempt and the last successful check are separate facts: Resolve
-- being closed changes the first and never the second.
CREATE TABLE stt_resolve_computers (
  project_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  last_attempt_at timestamptz NOT NULL,
  last_attempt_outcome text NOT NULL CHECK (
    last_attempt_outcome IN ('checked','not_running','not_found','no_connection','busy')),
  last_check_at timestamptz,
  edition text CHECK (edition IN ('studio','free')),
  resolve_version text CHECK (resolve_version ~ '^[0-9]+(\.[0-9]+){3}$'),
  lists jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(lists) = 'object'),
  PRIMARY KEY (project_id, agent_id),
  FOREIGN KEY (project_id, agent_id) REFERENCES stt_project_build_agents(project_id, id),
  CHECK ((last_check_at IS NULL) = (edition IS NULL)
    AND (last_check_at IS NULL) = (resolve_version IS NULL)),
  CHECK (last_check_at IS NULL OR last_check_at <= last_attempt_at)
);

CREATE TABLE stt_resolve_items (
  project_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  item_id text NOT NULL CHECK (length(item_id) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (
    kind IN ('builtin_transition','fusion_transition','title_template','render_preset')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  fingerprint text CHECK (fingerprint ~ '^sha256:[a-f0-9]{64}$'),
  -- Why VERA can't place or fill it: a fixed code and any missing field names.
  unsupported jsonb CHECK (jsonb_typeof(unsupported) = 'object'),
  last_test jsonb CHECK (jsonb_typeof(last_test) = 'object'),
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  -- The first complete reading that no longer had it.
  missing_since timestamptz,
  PRIMARY KEY (project_id, agent_id, item_id),
  FOREIGN KEY (project_id, agent_id) REFERENCES stt_resolve_computers(project_id, agent_id),
  CHECK (first_seen_at <= last_seen_at),
  CHECK (missing_since IS NULL OR missing_since > last_seen_at)
);
