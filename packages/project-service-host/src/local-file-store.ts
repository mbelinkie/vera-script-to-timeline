import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { LocalFileFacts } from "./local-file-check.js";

/** Private to this Mac: `path` and `statKey` must never leave the host. */
export interface LocalFileRecord extends LocalFileFacts {
  schemaVersion: 1;
  /** Also the `mediaReferenceId` a placed copy carries in the script. */
  fileId: string;
  projectId: string;
  researchProjectId: string;
  researchSourceId: string;
  name: string;
  path: string;
  statKey: string;
  addedAt: string;
  /** Where the file was before the last Find original, for its one Undo. As private as `path`. */
  previous?: { undo: string; path: string; statKey: string; name: string };
}

const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

/** One small private record per added file, beside the host's identity file. Holds no originals. */
export class LocalFileStore {
  private readonly root: string;

  constructor(root: string, protectedRoots: readonly string[] = []) {
    const info = lstatSync(root);
    if (!isAbsolute(root) || !info.isDirectory() || (info.mode & 0o777) !== 0o700 ||
        (process.getuid !== undefined && info.uid !== process.getuid())) throw new Error("Unsafe local file folder.");
    this.root = realpathSync(root);
    for (const checkout of protectedRoots) {
      const inside = relative(realpathSync(checkout), this.root);
      if (inside === "" || (inside !== ".." && !inside.startsWith(".." + sep) && !isAbsolute(inside))) {
        throw new Error("Unsafe local file folder.");
      }
    }
  }

  private file(projectId: string, fileId: string, extension: "json" | "png"): string {
    if (!ID.test(projectId) || !ID.test(fileId)) throw new Error("Invalid local file identity.");
    return join(this.root, projectId, `${fileId}.${extension}`);
  }

  async get(projectId: string, fileId: string): Promise<LocalFileRecord | null> {
    let record: LocalFileRecord;
    try { record = JSON.parse(await readFile(this.file(projectId, fileId, "json"), "utf8")) as LocalFileRecord; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (record.schemaVersion !== 1 || record.projectId !== projectId || record.fileId !== fileId) {
      throw new Error("Invalid local file record.");
    }
    return record;
  }

  /** Newest first. */
  async list(projectId: string): Promise<LocalFileRecord[]> {
    if (!ID.test(projectId)) throw new Error("Invalid local file identity.");
    let names: string[];
    try { names = await readdir(join(this.root, projectId)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const ids = names.filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5))).map((name) => name.slice(0, -5));
    const records = await Promise.all(ids.map((id) => this.get(projectId, id)));
    return records.filter((record) => record !== null)
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt) || a.fileId.localeCompare(b.fileId));
  }

  async save(record: LocalFileRecord, thumbnail?: Buffer): Promise<void> {
    await mkdir(join(this.root, record.projectId), { recursive: true, mode: 0o700 });
    // The picture first: a record is only visible once it is complete.
    if (thumbnail) await this.replace(this.file(record.projectId, record.fileId, "png"), thumbnail);
    await this.replace(this.file(record.projectId, record.fileId, "json"), JSON.stringify(record));
  }

  async thumbnail(projectId: string, fileId: string): Promise<Buffer | null> {
    return await readFile(this.file(projectId, fileId, "png")).catch(() => null);
  }

  private async replace(path: string, data: Buffer | string): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  }
}
