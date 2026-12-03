/** Pure countdown geometry in half-open project-rate frame intervals. */
export interface FrameInterval {
  startFrame: number;
  endFrame: number;
}

export interface CountdownPlacement {
  recordRange: FrameInterval;
  sourceRange: FrameInterval;
}

function validRange(r: FrameInterval): boolean {
  return (
    Number.isSafeInteger(r.startFrame) &&
    r.startFrame >= 0 &&
    Number.isSafeInteger(r.endFrame) &&
    r.endFrame > r.startFrame
  );
}

export function countdownPlacementV2(
  clip: FrameInterval | null,
  wallStart: number,
  assetFrames: number,
): CountdownPlacement | null {
  if (
    !Number.isSafeInteger(wallStart) ||
    wallStart < 0 ||
    !Number.isSafeInteger(assetFrames) ||
    assetFrames <= 0
  ) {
    throw new RangeError("Invalid wall cut or countdown asset duration");
  }
  if (clip === null) return null;
  if (!validRange(clip)) throw new RangeError("Invalid preceding clip interval");
  if (clip.endFrame !== wallStart) return null;
  const duration = Math.min(clip.endFrame - clip.startFrame, assetFrames);
  return {
    recordRange: { startFrame: wallStart - duration, endFrame: wallStart },
    sourceRange: { startFrame: assetFrames - duration, endFrame: assetFrames },
  };
}
