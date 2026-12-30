-- Separately versioned immutable representation, committed with the raster.
-- The original v1 expansion and its checksum remain unchanged.
ALTER TABLE capture_revisions ADD CONSTRAINT pdf_representation_revision_raster
    UNIQUE (project_id, revision_id, capture_id, raster_artifact_id);

CREATE TABLE capture_revision_pdf_representations (
    project_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    capture_id uuid NOT NULL,
    raster_artifact_id uuid NOT NULL,
    manifest jsonb NOT NULL,
    manifest_digest bytea NOT NULL CHECK (octet_length(manifest_digest) = 32),
    pdf_object_store_id uuid,
    -- What the optional PDF cost, and why it is absent. Diagnostic, not identity.
    resource_envelope jsonb NOT NULL CHECK (jsonb_typeof(resource_envelope) = 'object'),
    PRIMARY KEY (project_id, revision_id),
    UNIQUE (project_id, pdf_object_store_id),
    FOREIGN KEY (project_id, revision_id, capture_id, raster_artifact_id)
        REFERENCES capture_revisions (project_id, revision_id, capture_id, raster_artifact_id)
        DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (project_id, raster_artifact_id)
        REFERENCES capture_artifacts (project_id, artifact_id),
    CHECK (jsonb_typeof(manifest) = 'object' AND
        manifest->>'projectId' IS NOT NULL AND manifest->>'projectId' = project_id::text AND
        manifest->>'captureId' IS NOT NULL AND manifest->>'captureId' = capture_id::text AND
        manifest->>'revisionId' IS NOT NULL AND manifest->>'revisionId' = revision_id::text AND
        manifest->'raster'->>'artifactId' IS NOT NULL AND manifest->'raster'->>'artifactId' = raster_artifact_id::text AND
        manifest->>'outcome' IS NOT NULL AND
        ((manifest->>'outcome' = 'pdf' AND pdf_object_store_id IS NOT NULL)
          OR (manifest->>'outcome' = 'raster_only' AND pdf_object_store_id IS NULL)))
);

-- Insert the sidecar before its revision, in the SAME transaction. Existing
-- revisions cannot acquire a representation later, even with worker privileges.
CREATE FUNCTION deny_late_capture_representation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM capture_revisions
        WHERE project_id = NEW.project_id AND revision_id = NEW.revision_id) THEN
        RAISE EXCEPTION 'capture representation must precede its revision'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER pdf_representation_before_revision
    BEFORE INSERT ON capture_revision_pdf_representations
    FOR EACH ROW EXECUTE FUNCTION deny_late_capture_representation();
CREATE TRIGGER pdf_representation_immutable
    BEFORE UPDATE OR DELETE ON capture_revision_pdf_representations
    FOR EACH ROW EXECUTE FUNCTION deny_capture_immutable_change();

REVOKE ALL ON capture_revision_pdf_representations
    FROM PUBLIC, vera_capture_reader, vera_capture_api, vera_capture_worker;
GRANT SELECT ON capture_revision_pdf_representations TO vera_capture_api, vera_capture_worker;
GRANT INSERT ON capture_revision_pdf_representations TO vera_capture_worker;

ALTER TABLE capture_artifacts DROP CONSTRAINT ck_capture_artifact_kind, ADD CONSTRAINT ck_capture_artifact_kind CHECK (
            (
                kind = 'capture_raster'
                AND access_class = 'project_visual'
                AND mime_type = 'image/png'
                AND width > 0
                AND height > 0
                AND encoding = 'png'
                AND color = 'srgb'
                AND alpha IN ('opaque', 'present')
                AND provenance_schema IS NULL
            )
            OR (
                kind = 'capture_provenance'
                AND access_class = 'restricted_provenance'
                AND mime_type = 'application/json'
                AND width IS NULL
                AND height IS NULL
                AND encoding = 'json'
                AND color = 'not_applicable'
                AND alpha = 'not_applicable'
                AND provenance_schema IN ('public-page-capture-provenance/v1', 'public-page-capture-provenance/v2')
            )
        );

ALTER TABLE capture_provenance_manifests DROP CONSTRAINT ck_capture_provenance_schema, ADD CONSTRAINT ck_capture_provenance_schema CHECK (
            schema_version IN ('public-page-capture-provenance/v1', 'public-page-capture-provenance/v2')
            AND redaction_version = 'vera-url-redaction-v1'
        );
