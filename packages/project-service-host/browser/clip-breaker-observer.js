import { advanceOffer, matchingBuild, stageDisplay } from "./clip-breaker-model.js";

export function buildIdentity(build) {
  return JSON.stringify([build.projectId, build.jobId, build.leaseEpoch, build.revision, build.documentDigest, build.mode]);
}
// A single observation stream; only accepted, current responses can drive UI.
// Failure, hidden tabs and changed saved snapshots reset continuity.
export function observeBuild(previous, build, head, now) {
  if (!matchingBuild(build, head)) return null;
  const display = stageDisplay(build);
  if (!display) return null;
  const identity = buildIdentity(build);
  if (previous?.identity === identity && previous.display.ready && !display.ready) return null;
  return { build, identity, display, offer: advanceOffer(previous?.offer, build, head, now) };
}
