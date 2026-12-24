-- Opt-in ordinary-engine provenance; keep the existing PDF representation and old migration bytes.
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
                AND provenance_schema IN ('public-page-capture-provenance/v1', 'public-page-capture-provenance/v2', 'public-page-capture-provenance/v3')
            )
        );

ALTER TABLE capture_provenance_manifests DROP CONSTRAINT ck_capture_provenance_schema, ADD CONSTRAINT ck_capture_provenance_schema CHECK (
            schema_version IN ('public-page-capture-provenance/v1', 'public-page-capture-provenance/v2', 'public-page-capture-provenance/v3')
            AND redaction_version = 'vera-url-redaction-v1'
        );
