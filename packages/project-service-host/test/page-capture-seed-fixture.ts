// Disposable loopback fidelity host only. External observations are generated;
// the actual capture migration, queue, artifact verification, and document authority run unchanged.
import { randomBytes, randomUUID } from "node:crypto";
import { PNG } from "pngjs";
import { ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { ProjectDocumentService } from "@vera/project-documents";
import { applyPublicCaptureMigration, CapabilitySigner, CaptureService, MemoryImmutableObjectStore,
  PooledCaptureDatabase, RestrictedRequestCipher } from "@vera/public-page-capture";
import { createPageAuthoringReferencePort, type PageAuthoringInfrastructure } from "../src/page-authoring.js";
import type { QaPgPool } from "../src/pg-pool.js";
import { raster, stageForCommit } from "./page-capture-worker-fixture.js";

/** A drawn page, so a person can tell the pictures apart. Every second one has an extra block. */
function pagePicture(count: number): Buffer {
  const png = PNG.sync.read(raster(count % 2 === 0 ? 255 : 220));
  const fill = (x: number, y: number, width: number, height: number, shade: number) => {
    for (let row = y; row < y + height; row++) png.data.fill(shade, (row * png.width + x) * 4, (row * png.width + x + width) * 4);
    for (let row = y; row < y + height; row++) for (let at = x; at < x + width; at++) png.data[(row * png.width + at) * 4 + 3] = 255;
  };
  fill(0, 60, png.width, 130, 30);
  fill(240, 300, 2200, 110, 40);
  fill(240, 480, 1500, 640, 205);
  for (let line = 0; line < 7; line++) fill(1860, 500 + line * 90, line === 6 ? 900 : 1700, 36, 170);
  if (count % 2 === 1) fill(240, 1200, 3320, 220, 235);
  for (let line = 0; line < 5; line++) fill(240, (count % 2 === 1 ? 1500 : 1240) + line * 90, line === 4 ? 1800 : 3300, 36, 170);
  return PNG.sync.write(png, { colorType: 6 });
}

export function createPageCaptureSeed(pool: QaPgPool) {
  const auth = new ProjectAuthorizationService(pool);
  const documents = new ProjectDocumentService(pool, auth);
  const workerId = randomUUID();
  const service = new CaptureService({ authorization: auth, database: new PooledCaptureDatabase(pool),
    objects: new MemoryImmutableObjectStore(), capabilities: new CapabilitySigner(randomBytes(32)),
    cipher: new RestrictedRequestCipher(randomBytes(32)), denialFingerprintKey: randomBytes(32),
    references: createPageAuthoringReferencePort(documents),
    workerAuthorization: { authorize: id => id === workerId ? Promise.resolve() : Promise.reject(new Error("Unknown fixture worker")) },
    now: () => new Date("2026-09-08T16:00:05.000Z"),
  });
  const infrastructure: PageAuthoringInfrastructure = { capture: service };
  let completed = 0;
  return {
    infrastructure,
    async migrate(db: SqlClient) {
      await applyPublicCaptureMigration(db);
      await db.query("UPDATE public_page_capture_settings SET enabled=true WHERE setting_name='public_page_capture_execution'");
    },
    async complete(jobId: string) {
      const bytes = pagePicture(completed++);
      const staged = await stageForCommit(service, bytes, workerId, jobId);
      await service.commitAttempt(staged.request);
    },
  };
}
