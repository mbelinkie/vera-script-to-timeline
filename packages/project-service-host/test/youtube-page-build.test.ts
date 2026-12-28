import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROJECT_SETTINGS_DEFAULTS } from "@vera/project-documents";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { expect, it, vi } from "vitest";

import { frozenPageInputPreparer } from "../src/page-authoring.js";
import { readYouTubePresentationEvidence } from "../src/research-media-authoring.js";
import { frozenWatchPagePreparer } from "../src/youtube-page-build.js";
import type { PresentationReadPort } from "../src/youtube-presentation-projection.js";
import { captureFixture, fixture, hash, pins } from "./youtube-presentation-fixture.js";
import { researchCandidate } from "../../contracts/test/issue-367-fixture.js";

vi.mock("../src/research-media-authoring.js", () => ({ readYouTubePresentationEvidence: vi.fn() }));

it.each(["saved", "missing", "denied", "off"] as const)("prepares the %s watch page on the frozen page route", async scenario => {
  const { head, row } = fixture();
  const raster = captureFixture(64, 144);
  row.payload.youtubePresentation = {
    ...pins(), capture: raster.pin, enabled: scenario !== "off", frames: [], groups: [],
  };
  const frameRate = { numerator: 24000, denominator: 1001 };
  const media = vi.mocked(readYouTubePresentationEvidence);
  media.mockReset();
  if (scenario === "denied") media.mockRejectedValue(new ResearchReadError(403, "Denied"));
  else media.mockResolvedValue({ timing: { status: "cue_only" }, footage: null,
    clip: { size: { width: 640, height: 480 }, frameRate } });
  const before = structuredClone(head.document);
  const readCapture = vi.fn<NonNullable<PresentationReadPort["readCapture"]>>()
    .mockResolvedValue(scenario === "missing" ? undefined : raster);
  const root = await mkdtemp(join(tmpdir(), "vera-watch-build-test-"));
  const principal = { principalKind: "user", principalId: head.document.id } as const;
  const researchFor = vi.fn(() => Promise.resolve({
    catalog: { projects: () => Promise.resolve([]), clips: () => Promise.resolve([]),
      clip: () => Promise.resolve(researchCandidate()) },
    authorizeTimelineProject: () => Promise.resolve(),
  }));
  const prepare = frozenPageInputPreparer({}, () => Promise.resolve(root), frozenWatchPagePreparer({
    researchFor, readCapture,
    mediaFor: projectId => ({ projectId, mediaRoot: root, python: "", cwd: root }),
  }));
  const signal = new AbortController().signal;
  try {
    const result = await prepare({ ...head, projectId: head.document.projectId, principal, payloadId: row.payload.payloadId,
      signal, settings: { schemaVersion: "authoring-project-settings/v2", id: head.document.id, projectId: head.document.projectId,
        version: 1, settingsHash: hash, videoFormat: PROJECT_SETTINGS_DEFAULTS.videoFormat } });
    expect(head.document).toEqual(before);
    if (scenario === "off") {
      expect(result).toBeUndefined();
      expect(researchFor).not.toHaveBeenCalled();
      expect(readCapture).not.toHaveBeenCalled();
      return;
    }
    expect(researchFor).toHaveBeenCalledExactlyOnceWith(principal);
    if (scenario === "saved" || scenario === "missing")
      expect(readCapture).toHaveBeenCalledExactlyOnceWith(head.document, row.id, row.payload.payloadId, raster.pin, signal);
    else expect(readCapture).not.toHaveBeenCalled();
    if (scenario === "saved") {
      const handoff = result?.handoff as { rasterPath: string; youtubePage: { capture: typeof raster.pin } };
      expect(handoff.youtubePage.capture).toEqual(raster.pin);
      expect(await readFile(handoff.rasterPath)).toEqual(raster.png);
    } else {
      const description = scenario === "missing" ? "the YouTube page picture is unavailable" : "the clip is unavailable";
      expect(result?.handoff).toMatchObject({ youtubeSlate: { payload: { source: {
        kind: "intentional_placeholder", text: `${row.researchClip!.video.title}: ${description}`,
      } } } });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
