import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";
import { CountdownStore, COUNTDOWN_CHUNK_BYTES } from "../src/countdown-store.js";

const target = { width: 1920, height: 1080 };
const project = randomUUID();
const actor = randomUUID();
const roots: string[] = [];
function setup() {
  const root = mkdtempSync(join(tmpdir(), "countdown-store-"));
  roots.push(root);
  return { root, store: new CountdownStore(root) };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function frame(alpha: number, width = 16, height = 9) {
  const png = new PNG({ width, height });
  png.data.fill(255);
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = alpha;
  return PNG.sync.write(png);
}
function send(store: CountdownStore, assetId: string, ordinal: number, name: string, bytes: Buffer) {
  return store.append(project, actor, assetId, ordinal, name, bytes.length, 0, bytes);
}

describe("private immutable countdown storage", () => {
  it("refuses public, symlinked and checkout-local roots without changing permissions", () => {
    const { root } = setup();
    const candidate = join(root, "assets");
    mkdirSync(candidate, { mode: 0o700 });
    chmodSync(candidate, 0o755);
    expect(() => new CountdownStore(candidate)).toThrow("invalid_request");
    chmodSync(candidate, 0o700);
    expect(() => new CountdownStore(candidate, [root])).toThrow("invalid_request");
    const link = join(root, "link");
    symlinkSync(candidate, link);
    expect(() => new CountdownStore(link)).toThrow("invalid_request");
    expect(() => new CountdownStore(candidate)).not.toThrow();
  });

  it("copies original bytes in numeric order, binds the descriptor and persists over restart", () => {
    const { root, store } = setup();
    const { assetId } = store.begin(project, actor, "count down", 2);
    const first = frame(0);
    const last = frame(255);
    send(store, assetId, 1, "f10.png", last);
    const half = Math.floor(first.length / 2);
    expect(store.append(project, actor, assetId, 2, "f09.png", first.length, 0, first.subarray(0, half)))
      .toEqual({ nextOffset: half });
    expect(() => store.finish(project, actor, assetId, target)).toThrow("countdown_upload_conflict");
    const resumed = new CountdownStore(root);
    expect(() => resumed.append(project, actor, assetId, 2, "f09.png", first.length, 0, first.subarray(0, half)))
      .toThrow("countdown_upload_conflict");
    expect(() => resumed.preview(project, assetId, 1)).toThrow("countdown_not_found");
    resumed.append(project, actor, assetId, 2, "f09.png", first.length, half, first.subarray(half));
    const ref = resumed.finish(project, actor, assetId, target);
    expect(ref).toMatchObject({ assetId, folderName: "count down", frameCount: 2, width: 16, height: 9,
      projectRelativeLocator: "countdowns/" + assetId });
    const reopened = new CountdownStore(root);
    expect(reopened.verify(project, actor, ref)).toBe(true);
    expect(reopened.verify(project, undefined, { ...ref, thumbnailFrame: 2 })).toBe(true);
    for (const forged of [{ ...ref, contentHash: "sha256:" + "a".repeat(64) },
      { ...ref, width: 32, height: 18 }, { ...ref, projectRelativeLocator: "elsewhere" },
      { ...ref, frameCount: 3 }, { ...ref, folderName: "other" }, { ...ref, thumbnailFrame: 3 }]) {
      expect(reopened.verify(project, actor, forged)).toBe(false);
    }
    expect(reopened.verify(randomUUID(), actor, ref)).toBe(false);
    expect(reopened.verify(project, randomUUID(), ref)).toBe(false);
    expect(reopened.preview(project, assetId, 1)).toEqual(first);
    expect(reopened.preview(project, assetId, 2)).toEqual(last);
    expect(reopened.finish(project, actor, assetId, target)).toEqual(ref);
    expect(() => send(reopened, assetId, 1, "f10.png", last)).toThrow("countdown_upload_conflict");
    expect(() => reopened.finish(project, randomUUID(), assetId, target)).toThrow("countdown_not_found");
    const manifestPath = join(root, project, ref.projectRelativeLocator, "manifest.json");
    expect(readFileSync(manifestPath, "utf8")).toContain("f09.png");
    const next = reopened.begin(project, actor, "replacement", 1);
    send(reopened, next.assetId, 1, "f1.png", first);
    reopened.finish(project, actor, next.assetId, target);
    expect(reopened.preview(project, assetId, 1)).toEqual(first);
    const file = join(root, project, ref.projectRelativeLocator, "0000000000000001.png");
    writeFileSync(file, Buffer.alloc(first.length));
    expect(reopened.verify(project, actor, ref)).toBe(false);
    expect(() => reopened.preview(project, assetId, 1)).toThrow("countdown_not_found");
    unlinkSync(file);
    expect(reopened.verify(project, actor, ref)).toBe(false);
  });

  it("refuses foreign staged operations, invalid chunk bounds and unpublishable selections", () => {
    const { store } = setup();
    const { assetId } = store.begin(project, actor, "selection", 1);
    const bytes = frame(0);
    expect(() => store.append(randomUUID(), actor, assetId, 1, "f1.png", bytes.length, 0, bytes)).toThrow("countdown_not_found");
    expect(() => store.append(project, randomUUID(), assetId, 1, "f1.png", bytes.length, 0, bytes)).toThrow("countdown_not_found");
    expect(() => send(store, assetId, 1, "../f1.png", bytes)).toThrow("invalid_request");
    expect(() => send(store, assetId, 1, "f1.png", Buffer.alloc(COUNTDOWN_CHUNK_BYTES + 1))).toThrow("invalid_request");
    expect(() => send(store, assetId, 2, "f2.png", bytes)).toThrow("invalid_request");
    send(store, assetId, 1, "f1.png", Buffer.from("invalid png"));
    expect(() => store.finish(project, actor, assetId, target)).toThrow("malformed");
    expect(() => store.preview(project, assetId, 1)).toThrow("countdown_not_found");
    expect(() => store.begin(project, actor, "empty", 0)).toThrow("no_pngs");
    const gap = store.begin(project, actor, "gap", 2);
    send(store, gap.assetId, 1, "f1.png", bytes);
    send(store, gap.assetId, 2, "f3.png", bytes);
    expect(() => store.finish(project, actor, gap.assetId, target)).toThrow("numbering_gap");
  });
});
