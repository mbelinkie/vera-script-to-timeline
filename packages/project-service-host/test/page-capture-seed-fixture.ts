// Disposable loopback fidelity host only. External observations are generated;
// the actual capture migration, queue, artifact verification, and document authority run unchanged.
import { randomBytes, randomUUID } from "node:crypto";
import { ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { ProjectDocumentService } from "@vera/project-documents";
import { applyPublicCaptureMigration, CapabilitySigner, CaptureService, MemoryImmutableObjectStore,
  PooledCaptureDatabase, RestrictedRequestCipher } from "@vera/public-page-capture";
import { createPageAuthoringReferencePort, type PageAuthoringInfrastructure } from "../src/page-authoring.js";
import type { QaPgPool } from "../src/pg-pool.js";
import { raster, stageForCommit } from "./page-capture-worker-fixture.js";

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
      const bytes = raster(completed++ % 2 === 0 ? 255 : 220);
      const staged = await stageForCommit(service, bytes, workerId, jobId);
      await service.commitAttempt(staged.request);
    },
  };
}
