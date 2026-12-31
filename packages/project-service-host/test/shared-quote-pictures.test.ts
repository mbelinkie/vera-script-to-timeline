import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SqlPool } from "@vera/project-authorization";
import type { ResearchQuotePassageV2, ResearchQuotePictureV2 } from "@vera/contracts/v2";
import { expect, it, vi } from "vitest";
import { prepareSharedStart } from "../src/serve-shared.js";
import { createSharedResearchAccess } from "../src/shared-research.js";

const reads = vi.hoisted(() => ({
  readQuotePicture: vi.fn(),
  readQuotePassage: vi.fn(),
}));

vi.mock("@vera/contracts/research-clip-client", async importOriginal => ({
  ...await importOriginal<typeof import("@vera/contracts/research-clip-client")>(),
  createResearchClient: () => reads,
}));

it("uses the opened release for recovered pictures and both new kinds of retained pictures", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "vera-1295-pictures-"));
  const home = join(scratch, "home");
  const candidate = join(scratch, "candidate", "pictures");
  const personal = join(home, ".local", "state", "vera", "research-quote-pictures");
  const project = randomUUID();
  const quote = { researchProjectId: project, sourceId: randomUUID(), itemId: randomUUID(), itemVersion: 1,
    text: "Fixture quote", displayText: "Fixture quote", citationText: "Fixture", italicSpan: null };
  const fixture = (name: string) => {
    const bytes = Buffer.from(name);
    const picture: ResearchQuotePictureV2 = {
      researchProjectId: project, ownerKind: "quote", ownerId: quote.itemId, revisionId: randomUUID(),
      original: { versionId: randomUUID(), sha256: createHash("sha256").update(bytes).digest("hex"),
        byteCount: bytes.length, mimeType: "image/png", width: 1, height: 1 },
    };
    return { bytes, picture };
  };
  const path = (root: string, picture: ResearchQuotePictureV2) =>
    join(root, project, picture.revisionId, picture.original.sha256);
  const recovered = fixture("recovered"), added = fixture("new picture"), excerpt = fixture("new passage");
  const passage: ResearchQuotePassageV2 = {
    picture: excerpt.picture, rectangles: [{ x: 0, y: 0, width: 1, height: 1 }],
  };
  const pool: SqlPool = { connect: () => Promise.resolve({
    query: <Row>() => Promise.resolve({ rows: [{ generation: "0" } as Row] }),
  }) };
  const principal = { principalKind: "user" as const, principalId: randomUUID() };
  const catalog = (root?: string) =>
    createSharedResearchAccess(pool, "http://127.0.0.1:43581", Buffer.from("synthetic"), root).researchFor(principal);
  try {
    vi.stubEnv("HOME", home);
    await mkdir(home, { mode: 0o700 });
    const recoveredFile = path(candidate, recovered.picture);
    await mkdir(dirname(recoveredFile), { recursive: true, mode: 0o700 });
    await writeFile(recoveredFile, recovered.bytes, { mode: 0o600 });
    const shared = await catalog(candidate);
    await expect(shared.retainedQuotePicture(recovered.picture)).resolves.toEqual(recovered.bytes);
    reads.readQuotePicture.mockResolvedValue(added);
    reads.readQuotePassage.mockResolvedValue({ passage, bytes: excerpt.bytes });
    await expect(shared.quotePicture(project, quote)).resolves.toEqual(added.picture);
    await expect(shared.quotePassage(project, quote)).resolves.toEqual(passage);
    for (const { picture, bytes } of [added, excerpt]) {
      await expect(readFile(path(candidate, picture))).resolves.toEqual(bytes);
      await expect(readFile(path(personal, picture))).rejects.toMatchObject({ code: "ENOENT" });
    }
    const olderLauncher = await catalog();
    await expect(olderLauncher.quotePicture(project, quote)).resolves.toEqual(added.picture);
    await expect(readFile(path(personal, added.picture))).resolves.toEqual(added.bytes);
  } finally {
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
});

it("refuses a relative, missing, public or symlinked shared picture root before connecting", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "vera-1295-picture-config-"));
  try {
    const publicRoot = join(scratch, "public");
    const linked = join(scratch, "linked");
    await mkdir(publicRoot, { mode: 0o755 });
    await symlink(scratch, linked);
    for (const root of ["relative", join(scratch, "missing"), publicRoot, linked]) {
      await expect(prepareSharedStart({ VERA_STT_SHARED_PICTURES_ROOT: root }))
        .rejects.toThrow("the retained pictures folder must be an absolute, private directory");
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
