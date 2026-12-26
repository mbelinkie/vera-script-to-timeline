import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { sha256 } from "./crypto.js";
import { MemoryImmutableObjectStore, ObjectStoreError, type ImmutableObjectStorePort, type PromotedObject,
  type StagedObject, type VerifiedStagingGrant } from "./object-store.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

/**
 * Kept captures as files in one private folder. A picture still being made stays in memory: if
 * the host stops first, its lease runs out and the queue captures the page again.
 */
export class FileImmutableObjectStore implements ImmutableObjectStorePort {
  private readonly root: string;
  private readonly staging = new Map<string, MemoryImmutableObjectStore>();
  private readonly promoted = new Map<string, PromotedObject>();

  constructor(root: string, protectedRoots: readonly string[] = []) {
    const refused = () => new ObjectStoreError("object_store_unavailable");
    if (!isAbsolute(root)) throw refused();
    let info;
    try { info = lstatSync(root); } catch { throw refused(); }
    if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 ||
        (process.getuid !== undefined && info.uid !== process.getuid())) throw refused();
    this.root = realpathSync(root);
    for (const checkout of protectedRoots) {
      const rel = relative(realpathSync(checkout), this.root);
      if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) throw refused();
    }
  }

  async stage(grant: VerifiedStagingGrant, bytes: Buffer, now: Date): Promise<StagedObject> {
    const store = new MemoryImmutableObjectStore();
    const staged = await store.stage(grant, bytes, now);
    this.staging.set(staged.stagingObjectId, store);
    // The oldest are from attempts that ended without being kept.
    while (this.staging.size > 16) this.staging.delete(this.staging.keys().next().value!);
    return staged;
  }

  private held(stagingObjectId: string): MemoryImmutableObjectStore {
    const store = this.staging.get(stagingObjectId);
    if (!store) throw new ObjectStoreError("staged_object_not_found");
    return store;
  }
  async describeStaged(id: string): Promise<StagedObject> { return await this.held(id).describeStaged(id); }
  async readStaged(id: string): Promise<Buffer> { return await this.held(id).readStaged(id); }

  async promote(stagingObjectId: string, projectId: string, kind: PromotedObject["kind"]): Promise<PromotedObject> {
    const store = this.held(stagingObjectId);
    // The memory store checks the project and purpose, and gives a repeat the same answer.
    const kept = await store.promote(stagingObjectId, projectId, kind);
    if (this.promoted.get(stagingObjectId)) return kept;
    const path = this.path(kept.objectStoreId), partial = path + "." + randomUUID() + ".partial";
    try {
      const file = await open(partial, "wx", 0o600);
      try {
        await file.writeFile(await store.read(kept.objectStoreId));
        await file.sync();
      } finally { await file.close(); }
      await rename(partial, path);
      const folder = await open(this.root, "r");
      try { await folder.sync(); } finally { await folder.close(); }
    } catch {
      await rm(partial, { force: true }).catch(() => undefined);
      throw new ObjectStoreError("object_store_unavailable");
    }
    if (sha256(await this.read(kept.objectStoreId)) !== kept.digest) throw new ObjectStoreError("object_store_unavailable");
    this.promoted.set(stagingObjectId, kept);
    while (this.promoted.size > 64) this.promoted.delete(this.promoted.keys().next().value!);
    return kept;
  }

  private path(objectStoreId: string): string {
    if (!uuid.test(objectStoreId)) throw new ObjectStoreError("object_not_found");
    return join(this.root, objectStoreId);
  }
  async read(objectStoreId: string): Promise<Buffer> {
    try { return await readFile(this.path(objectStoreId)); }
    catch { throw new ObjectStoreError("object_not_found"); }
  }
  async bytesEqual(objectStoreId: string, bytes: Buffer): Promise<boolean> {
    return (await this.read(objectStoreId)).equals(bytes);
  }
}
