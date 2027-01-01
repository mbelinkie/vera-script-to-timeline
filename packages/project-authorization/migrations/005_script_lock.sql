-- #2046: a Producer's lock on one script. No row means the script was never
-- locked. 004 is taken by the shared project dictionary (#2065).
-- project_id stays an external UUID, as in 001.
CREATE TABLE vera_script_locks (
  project_id uuid PRIMARY KEY,
  locked boolean NOT NULL,
  changed_by uuid NOT NULL REFERENCES vera_identity_actors(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0)
);
