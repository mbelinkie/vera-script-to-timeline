# S17 single audio cue contract (#1035)

Status: plan only. The contract sections are filled in as the code lands.

Plan: keep every saved record and `place_row_audio` unchanged. Add one pure
module, `src/row-audio-cue.ts`, over the saved `rowAudioSpans`: source kind,
nominal level, overlap provenance, a direct logged-clip planner and a
validator. Fixtures first prove old records load and compile unchanged.
