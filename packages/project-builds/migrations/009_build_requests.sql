CREATE TABLE stt_build_requests (
  project_id uuid NOT NULL,
  id uuid NOT NULL,
  producer_id uuid NOT NULL REFERENCES vera_identity_actors(id),
  editor_id uuid NOT NULL REFERENCES vera_identity_actors(id),
  kind text NOT NULL CHECK (kind IN ('rough_cut', 'finished_video')),
  note text NOT NULL CHECK (length(note) <= 8000),
  source_revision bigint NOT NULL,
  source_digest text NOT NULL,
  job_id uuid,
  reuse_job_id uuid,
  update_from_job_id uuid,
  sent_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  video_url text,
  outcome text CHECK (outcome IN ('taken_back', 'approved', 'needs_changes')),
  resolved_by uuid REFERENCES vera_identity_actors(id),
  editor_seen_at timestamptz,
  producer_seen_at timestamptz,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, job_id),
  FOREIGN KEY (project_id, id)
    REFERENCES stt_checkpoint_approvals(project_id, checkpoint_id),
  FOREIGN KEY (project_id, id, source_revision, source_digest)
    REFERENCES stt_document_checkpoints(project_id, checkpoint_id, source_revision, source_digest),
  FOREIGN KEY (project_id, job_id) REFERENCES stt_build_submissions(project_id, id),
  FOREIGN KEY (project_id, reuse_job_id) REFERENCES stt_build_submissions(project_id, id),
  FOREIGN KEY (project_id, update_from_job_id) REFERENCES stt_build_submissions(project_id, id),
  CHECK (reuse_job_id IS NULL OR update_from_job_id IS NULL),
  CHECK (job_id IS NULL OR (reuse_job_id IS NULL AND started_at IS NOT NULL)),
  CHECK (started_at IS NULL OR coalesce(job_id, reuse_job_id) IS NOT NULL),
  CHECK (video_url IS NULL OR started_at IS NOT NULL),
  CHECK ((outcome IS NULL) = (resolved_by IS NULL))
);

CREATE UNIQUE INDEX stt_one_open_build_request
  ON stt_build_requests (project_id) WHERE outcome IS NULL;
