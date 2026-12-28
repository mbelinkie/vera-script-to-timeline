ALTER TABLE stt_build_requests
  ADD COLUMN request_email text CHECK (request_email IN ('pending', 'attempted', 'sent')),
  ADD COLUMN video_email text CHECK (video_email IN ('pending', 'attempted', 'sent'));
