const labels = Object.freeze({
  MUSIC_SOURCE_SHORTER: "Sound ends early",
  MUSIC_FILE_MISSING: "Sound file missing",
  MUSIC_SPAN_INVALID: "Sound can’t be placed",
  MUSIC_SETTINGS_UNSUPPORTED: "Sound settings aren’t supported",
  SPEECH_OVER_NARRATION: "Speech over narration",
  MORE_MUSIC_WARNINGS: "Additional warnings",
});
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;

// This is the completed-build projection, not the current build job or draft.
export function parseMusicWarnings(body) {
  if (!object(body) || !Object.hasOwn(body, "report")) throw Error("Missing build report");
  const report = body.report;
  if (report === null) return null;
  if (!object(report) || typeof report.buildId !== "string" || !uuid.test(report.buildId) ||
      typeof report.documentId !== "string" || !uuid.test(report.documentId) ||
      !revision(report.documentRevision) || !Array.isArray(report.musicWarnings) ||
      report.musicWarnings.length > 32) throw Error("Invalid build report");
  const musicWarnings = report.musicWarnings.map(warning => {
    if (!object(warning) || typeof warning.code !== "string" || !warning.code ||
        typeof warning.message !== "string" || !warning.message.length || warning.message.length > 1000 ||
        Array.from(warning.message).some(character => character.codePointAt(0) < 32 || character.codePointAt(0) === 127)) {
      throw Error("Invalid build warning");
    }
    return { code: warning.code, message: warning.message };
  });
  return { buildId: report.buildId, documentId: report.documentId,
    documentRevision: report.documentRevision, musicWarnings };
}

export function describeMusicWarnings(report, saved) {
  if (report === null) return {
    status: "No completed build report is available for this project yet.",
    warnings: [],
  };
  const sameDocument = saved?.documentId === report.documentId && revision(saved.revision);
  const version = sameDocument && report.documentRevision === saved.revision ? "saved script" :
    sameDocument && report.documentRevision < saved.revision ? "earlier script version" :
      "saved script version could not be confirmed";
  const warnings = report.musicWarnings;
  const overflow = warnings.some(warning => warning.code === "MORE_MUSIC_WARNINGS");
  const count = overflow ? "sound warnings." :
    warnings.length ? warnings.length + " sound warning" + (warnings.length === 1 ? "." : "s.") : "no sound warnings.";
  return {
    status: "Build " + report.buildId.slice(0, 8) + " · " + version + " · " + count,
    warnings: warnings.map(warning => ({
      label: Object.hasOwn(labels, warning.code) ? labels[warning.code] : "Sound warning",
      message: warning.message,
    })),
  };
}
