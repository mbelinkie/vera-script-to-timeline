import type { YouTubePresentationV2 } from "@vera/contracts/v2";
import type { ResearchPresentationTimeBase } from "@vera/contracts/research-presentation-timing";
import type { YouTubePresentationProjection } from "../../src/youtube-presentation-projection.js";
import type { CameraHold, CameraHoldLayout, CameraHoldEdge, CameraTransition } from "./youtube-camera-holds.js";
import type { CameraDragOptions, CameraPagePoint } from "./youtube-camera-crop.js";

type Frames = YouTubePresentationV2["frames"];
export function cameraLayout(saved: YouTubePresentationV2, base: ResearchPresentationTimeBase):
  CameraHoldLayout & { holds: CameraHold[] };
export function addCameraFrame(projection: YouTubePresentationProjection, wordId: string, id: string,
  preset?: { key: string; crop: Frames[number]["crop"] | null } | null): Frames | null;
export function changeCameraEdge(saved: YouTubePresentationV2, base: ResearchPresentationTimeBase, id: string,
  edge: CameraHoldEdge, position: number): Frames | null;
type CropSample = CameraDragOptions & {
  hit: { kind: string; id: string; role?: string | null } | null; start: CameraPagePoint; point: CameraPagePoint;
};
export function cameraCropProposal(saved: YouTubePresentationV2, id: string, sample: CropSample):
  { frames: Frames | null; guideX: number | null; guideY: number | null };
export function changeCameraCrop(saved: YouTubePresentationV2, id: string, sample: CropSample): Frames | null;
export function changeCameraTransition(saved: YouTubePresentationV2, base: ResearchPresentationTimeBase,
  from: string, to: string, outgoing: CameraTransition): Frames | null;
export function deleteCameraFrame(saved: YouTubePresentationV2, id: string): Frames | null;
