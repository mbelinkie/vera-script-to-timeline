-- Record the membership a build was submitted under, so someone removed from
-- the project cannot get old builds back by being invited again.
-- Rows written before this migration keep NULL: it was never recorded, so it
-- is not guessed here. The admission generation exists only in shared mode.
ALTER TABLE stt_build_submissions
  ADD COLUMN submitter_membership_version integer,
  ADD COLUMN submitter_admission_generation bigint,
  ADD CONSTRAINT stt_build_submitter_access CHECK (
    (submitter_membership_version IS NULL AND submitter_admission_generation IS NULL) OR
    (submitter_membership_version IS NOT NULL AND submitter_membership_version > 0 AND
      (submitter_admission_generation IS NULL OR submitter_admission_generation >= 0)));
