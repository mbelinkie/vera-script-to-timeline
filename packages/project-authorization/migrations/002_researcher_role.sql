-- Extend the Authoring membership vocabulary without rewriting 001 or its rows.
ALTER TABLE vera_project_members
    DROP CONSTRAINT vera_project_members_role_check,
    ADD CONSTRAINT vera_project_members_role_check
        CHECK (role IN ('producer', 'editor', 'researcher', 'viewer'));
