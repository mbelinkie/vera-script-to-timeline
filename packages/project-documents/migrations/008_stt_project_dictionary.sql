-- Project dictionary sidecar; no document or settings revisions are changed.
CREATE TABLE stt_project_dictionary_words (
  project_id uuid NOT NULL REFERENCES stt_projects(id),
  word_key text COLLATE "C" NOT NULL CHECK (char_length(word_key) BETWEEN 1 AND 192),
  word text NOT NULL CHECK (char_length(word) BETWEEN 1 AND 64),
  PRIMARY KEY (project_id, word_key)
);
