-- Additive catalogue of presenter recordings, published analyses, takes and
-- readings. It holds what was found in the footage, never choices, suggestions,
-- media bytes or local paths. Every row is permanent: nothing here is updated
-- or deleted. Requires identity and project-document migration 001.

-- One row per distinct main file in a project. The bytes are the identity.
CREATE TABLE stt_presenter_recordings (
  project_id uuid NOT NULL REFERENCES stt_projects(id),
  recording_id uuid NOT NULL,
  import_order bigint NOT NULL CHECK (import_order > 0),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^sha256:[a-f0-9]{64}$'),
  created_by uuid NOT NULL REFERENCES vera_identity_actors(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, recording_id),
  UNIQUE (project_id, source_sha256),
  UNIQUE (project_id, import_order)
);

CREATE TABLE stt_presenter_analyses (
  project_id uuid NOT NULL REFERENCES stt_projects(id),
  analysis_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  script_document_id uuid NOT NULL,
  script_revision bigint NOT NULL,
  script_digest text NOT NULL CHECK (script_digest ~ '^sha256:[a-f0-9]{64}$'),
  -- Publishing the same content again finds this row instead of adding one.
  submission_digest text NOT NULL CHECK (submission_digest ~ '^sha256:[a-f0-9]{64}$'),
  analysis_json text NOT NULL CHECK (octet_length(analysis_json) BETWEEN 2 AND 33554432),
  content_digest text NOT NULL CHECK (content_digest ~ '^sha256:[a-f0-9]{64}$'),
  published_by uuid NOT NULL REFERENCES vera_identity_actors(id),
  published_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, analysis_id),
  UNIQUE (project_id, sequence),
  UNIQUE (project_id, submission_digest),
  FOREIGN KEY (project_id, script_revision) REFERENCES stt_document_revisions(project_id, revision)
);

-- What was known about each recording when it was analysed (names, sync, dates).
CREATE TABLE stt_presenter_analysis_recordings (
  project_id uuid NOT NULL,
  analysis_id uuid NOT NULL,
  recording_id uuid NOT NULL,
  facts_json text NOT NULL CHECK (octet_length(facts_json) BETWEEN 2 AND 65536),
  PRIMARY KEY (project_id, analysis_id, recording_id),
  FOREIGN KEY (project_id, analysis_id) REFERENCES stt_presenter_analyses(project_id, analysis_id),
  FOREIGN KEY (project_id, recording_id) REFERENCES stt_presenter_recordings(project_id, recording_id)
);

-- A take number, once given in a row, is held forever.
CREATE TABLE stt_presenter_takes (
  project_id uuid NOT NULL,
  take_id uuid NOT NULL,
  row_id uuid NOT NULL,
  take_number bigint NOT NULL CHECK (take_number > 0),
  recording_id uuid NOT NULL,
  first_analysis_id uuid NOT NULL,
  start_frame bigint NOT NULL CHECK (start_frame >= 0),
  end_frame bigint NOT NULL,
  PRIMARY KEY (project_id, take_id),
  UNIQUE (project_id, row_id, take_number),
  CHECK (end_frame > start_frame),
  FOREIGN KEY (project_id, first_analysis_id) REFERENCES stt_presenter_analyses(project_id, analysis_id),
  FOREIGN KEY (project_id, recording_id) REFERENCES stt_presenter_recordings(project_id, recording_id)
);

-- Each reading as first published. Later analyses are matched against this
-- first record only, so small timing differences can never add up.
CREATE TABLE stt_presenter_readings (
  project_id uuid NOT NULL,
  reading_id uuid NOT NULL,
  recording_id uuid NOT NULL,
  take_id uuid NOT NULL,
  first_analysis_id uuid NOT NULL,
  words_digest text NOT NULL CHECK (words_digest ~ '^sha256:[a-f0-9]{64}$'),
  position_json text NOT NULL CHECK (octet_length(position_json) BETWEEN 2 AND 1024),
  record_json text NOT NULL CHECK (octet_length(record_json) BETWEEN 2 AND 33554432),
  PRIMARY KEY (project_id, reading_id),
  FOREIGN KEY (project_id, take_id) REFERENCES stt_presenter_takes(project_id, take_id),
  FOREIGN KEY (project_id, first_analysis_id) REFERENCES stt_presenter_analyses(project_id, analysis_id),
  FOREIGN KEY (project_id, recording_id) REFERENCES stt_presenter_recordings(project_id, recording_id)
);
CREATE INDEX ix_stt_presenter_readings_recording ON stt_presenter_readings(project_id, recording_id);

CREATE TRIGGER tr_stt_presenter_recording_immutable
  BEFORE UPDATE OR DELETE ON stt_presenter_recordings
  FOR EACH ROW EXECUTE FUNCTION stt_revision_immutable();
CREATE TRIGGER tr_stt_presenter_analysis_immutable
  BEFORE UPDATE OR DELETE ON stt_presenter_analyses
  FOR EACH ROW EXECUTE FUNCTION stt_revision_immutable();
CREATE TRIGGER tr_stt_presenter_analysis_recording_immutable
  BEFORE UPDATE OR DELETE ON stt_presenter_analysis_recordings
  FOR EACH ROW EXECUTE FUNCTION stt_revision_immutable();
CREATE TRIGGER tr_stt_presenter_take_immutable
  BEFORE UPDATE OR DELETE ON stt_presenter_takes
  FOR EACH ROW EXECUTE FUNCTION stt_revision_immutable();
CREATE TRIGGER tr_stt_presenter_reading_immutable
  BEFORE UPDATE OR DELETE ON stt_presenter_readings
  FOR EACH ROW EXECUTE FUNCTION stt_revision_immutable();
