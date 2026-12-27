ALTER TABLE stt_build_submissions
  ADD COLUMN designated_agent_id uuid,
  ADD FOREIGN KEY (project_id, designated_agent_id)
    REFERENCES stt_project_build_agents(project_id, id);
