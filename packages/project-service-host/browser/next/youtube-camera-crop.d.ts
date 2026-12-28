export interface CameraCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

export interface CameraPagePoint {
  readonly x: number;
  readonly y: number;
}

export type CameraDragRole = "body" | "nw" | "ne" | "sw" | "se";

export interface CameraDragOptions {
  readonly pageWidth?: number;
  readonly pageHeight?: number;
  readonly maxCameraWidth?: number;
  readonly scale?: number;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  /** Middle of the video, in page units. Without it only left to right catches. */
  readonly videoCenterY?: number | null;
}

/** Guide is ephemeral; a caught but unchanged crop can still show a guide. */
export function cropProposal(crop: CameraCrop, role: string | null | undefined,
  start: CameraPagePoint, point: CameraPagePoint, options?: CameraDragOptions):
  { crop: CameraCrop | null; guideX: number | null; guideY: number | null };

/** Propose a change from the original crop and logical page points, or null for no edit. */
export function proposedCrop(crop: CameraCrop, role: string | null | undefined,
  start: CameraPagePoint, point: CameraPagePoint, options?: CameraDragOptions): CameraCrop | null;
