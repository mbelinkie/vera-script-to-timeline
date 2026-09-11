import assert from "node:assert/strict";
import test from "node:test";

import {
  compareRgba,
  validateArchiveEntries,
  validateSourceLock,
} from "./visual-fidelity.mjs";

test("archive validation rejects traversal, absolute paths, links, and duplicates", () => {
  assert.throws(
    () => validateArchiveEntries(["../escape"], new Map()),
    /unsafe archive path/,
  );
  assert.throws(
    () => validateArchiveEntries(["/escape"], new Map()),
    /unsafe archive path/,
  );
  assert.throws(
    () => validateArchiveEntries(["safe", "safe"], new Map()),
    /duplicate archive member/,
  );
  assert.throws(
    () => validateArchiveEntries(["safe"], new Map([["safe", "l"]])),
    /link archive member/,
  );
  assert.doesNotThrow(() =>
    validateArchiveEntries(
      ["safe/file.html", "assets/image.png"],
      new Map([
        ["safe/file.html", "-"],
        ["assets/image.png", "-"],
      ]),
    ),
  );
});

test("source lock requires lowercase SHA-256 and positive byte counts", () => {
  const valid = {
    archive: { name: "source.zip", size: 10, sha256: "a".repeat(64) },
    members: { "source.html": { size: 4, sha256: "b".repeat(64) } },
  };
  assert.doesNotThrow(() => validateSourceLock(valid));
  assert.throws(
    () => validateSourceLock({ ...valid, archive: { ...valid.archive, sha256: "ABC" } }),
    /archive SHA-256/,
  );
  assert.throws(
    () => validateSourceLock({ ...valid, members: { x: { size: 0, sha256: "b".repeat(64) } } }),
    /positive size/,
  );
});

test("RGBA comparison reports exact geometry and bounded channel deltas", () => {
  const source = { width: 2, height: 1, data: Uint8Array.from([0, 10, 20, 255, 40, 50, 60, 255]) };
  const same = { width: 2, height: 1, data: Uint8Array.from(source.data) };
  const changed = { width: 2, height: 1, data: Uint8Array.from([0, 10, 20, 255, 50, 45, 60, 255]) };

  assert.deepEqual(compareRgba(source, same), {
    geometryMatch: true,
    width: 2,
    height: 1,
    pixels: 2,
    changedPixels: 0,
    changedPercent: 0,
    meanAbsoluteChannelDelta: 0,
    maxChannelDelta: 0,
    pixelIdentical: true,
  });
  assert.deepEqual(compareRgba(source, changed), {
    geometryMatch: true,
    width: 2,
    height: 1,
    pixels: 2,
    changedPixels: 1,
    changedPercent: 50,
    meanAbsoluteChannelDelta: 2.5,
    maxChannelDelta: 10,
    pixelIdentical: false,
  });
  assert.equal(compareRgba(source, { ...same, width: 1 }).geometryMatch, false);
});
