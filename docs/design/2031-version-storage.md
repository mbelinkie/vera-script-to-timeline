# Storing saved script versions as differences (#2031)

Status: design, attacked by an independent reviewer before any code was written; see the last section. The Producer decided on #540 to keep every saved version. This only
changes how much disk each new one takes.

**The rule above all others:** any version, old or new, opens byte for byte as it was saved, with the same
digest. Nothing already saved is rewritten or removed.

## Options measured

Every version from two runs of `packages/project-service-host/test/history-size-simulation.ts` (PostgreSQL 16,
Node 24.19, Linux, 3,000 words) was packed, unpacked and matched to its stored digest. `/next`: 429 versions,
378 KB of text each. Live editor, two people: 151 versions, 392 KB each. "Save" and "open" are the typical
packing and unpacking time only.

| How a version is stored | `/next` | Live | Save | Open the farthest version |
|---|---:|---:|---:|---|
| Today: full text, PostgreSQL compression | 182.9 KB | 192.3 KB | 0 | itself |
| Full copy, zstd level 3 | 113.9 KB | 118.7 KB | 2 to 3 ms | 1 row, 0.6 ms |
| Full copy, zstd level 15 | 104.5 KB | 109.3 KB | 31 to 34 ms | 1 row, 0.6 ms |
| Same start and end cut off by hand, full copy every 50 | 103.9 KB | 108.0 KB | 2 ms | 2 rows |
| **Difference from an ordinary full copy every 50** | **4.1 KB** | **8.6 KB** | **2 ms** | **2 rows, 0.3 ms** |
| Same, with the full copies in zstd too | 2.6 KB | 6.6 KB | 2 ms | 2 rows, 0.3 ms |
| Difference from an ordinary full copy every 100 | 2.5 KB | 8.4 KB | 2 ms | 2 rows, 0.3 ms |
| Difference from the version just before | 0.5 KB | 1.5 KB | 2 ms | 429 rows, 142 ms and growing |

**Chosen: a difference from an ordinary full copy, with a new full copy every 50 versions.**

- Stronger compression of full copies is the least change but saves only about 40%, and needs the same new
  column, readers and searches.
- It differs from the ticket's proposal in one way: **full copies keep today's form.** That costs about 2 KB a
  version and removes a second new format. A difference can start from a row saved years ago, and every full
  copy stays readable with plain SQL.
- There are no chains. A difference always points at a full copy, never at another difference.

## What is stored

Migration `stt_version_storage_009` changes only the table definition of `stt_document_revisions`. It writes to no
existing row.

- `document_json` may now be empty.
- `document_delta bytea`: a standard zstd frame whose dictionary is the full copy's UTF-8 text.
- `base_revision bigint`: the full copy it starts from, in the same project, held by a foreign key.
- `zstd`'s search tables are sized to the text. With its default settings the saving disappears above about 1.2 MB.
- A check allows exactly two shapes: text and nothing else, or a difference and an earlier base.

The digest, author, time and request columns do not change. `content_digest` is still the SHA-256 of the full text.
`stt_document_heads` still holds the current script in full, so opening it never depends on this. Three things
around editing do read older versions, as they did before: live editing after a save made outside its room,
putting back a deleted page or video whose ID was used before, and Extras undo. If the version they need is damaged, they refuse.

## Saving

Inside the existing save transaction, after the head row is locked and checked:

1. Read the full copy that the previous version uses (or the previous version itself, if it is one).
2. Store the new version **as full text, as today**, when that copy is 50 or more versions back, is missing or
   does not match its digest, when packing fails, or when the difference is over 1/16 of the text.
3. Otherwise unpack the difference that was just made and compare it with the text. Any mismatch stores full text.

The read in step 1 sits behind a savepoint. A damaged disk page makes PostgreSQL raise an error, which would
otherwise abort the save. With the savepoint, the save goes on with full text. So a damaged full copy stops
being used at the next save, and neither it nor packing can make an ordinary save fail.

## Opening

One class, `SavedVersions`, turns rows into text for every reader:

- A row with text is returned untouched. Its caller checks the digest, as today.
- For a difference: read the full copy, check **its** digest, unpack, and check the **version's** digest.
- Anything wrong (base missing, base not a full copy, a bad digest, a bad frame) is `service_unavailable` with
  `operationCode: SAVED_VERSION_DAMAGED`. It never returns text that does not match.
- Rows are opened one at a time, about 1 ms each, and rows sharing a full copy read it once.
- Unpacked text is limited to 32 MB. Anything larger is stored in full.
- The digest is the protection: zstd itself accepts most damaged frames and returns wrong text without an error.

A reader that forgets it gets an empty `document_json`. Readers that check the digest then refuse. Live editing's
merge did not check it, and an empty starting point there would delete live words, so it now refuses.

| Who reads a stored version | How |
|---|---|
| History list, one version, compare, Extras undo, page undo and restore, save receipts | `SavedVersions` |
| Create a checkpoint | same; the checkpoint keeps its own full copy, as today |
| List, open, approve and restore a checkpoint | the checkpoint's own copy must match its digest, and that digest must equal its source version's. The source is not unpacked. Where the source is a full copy, the texts are still compared too |
| Idea promotion receipts, live editing's merge from an older version | same (the live merge now checks the digest too) |
| Presenter recordings, contribution evidence | same; damage in evidence is reported as a gap, as today |
| The four searches of old versions | full rows are still filtered in SQL; differences are opened and filtered in Node |
| Builds and Release | read the head and keep their own full copy; unchanged. #2027 reads a checkpoint: see below |
| `history:size` | adds up the stored size of every version. Samples would be badly wrong when one row in 50 is far larger. For the shared database, set `VERA_STT_SHARED_DATABASE_URL` to the address the shared service uses, and not `VERA_STT_QA_DATABASE_URL`; it only reads |
| Backup, restore, archive move | whole rows; unchanged |

## What can go wrong

- **A full copy is missing or damaged.** The foreign key and the append-only trigger stop VERA doing this. If the disk
  does, up to 49 later versions cannot be opened and say so. Every other version and the current script still
  open, and so do checkpoints of those 49, which hold their own copy. A History page that includes a damaged version fails as a whole, as today. Today the same damage loses one version. That is the price of the saving.
  Recovery is from a backup.
- **A difference is damaged.** Only that version is lost.
- **Two people save at once.** The head row lock already orders saves, and the revision number is unique. The full
  copy is chosen inside that lock, and full copies never change.
- **A crash halfway.** The version and the head are written in one transaction, so both or neither exist.
- **A very large edit or a restore.** Over 1/16 of the text means a new full copy, which later versions then use.
- **Backup and restore.** One table holds both parts, so one `pg_dump` snapshot has both. The backup's own
  digest covers the new columns. The foreign key is added after the rows load, so order does not matter.
- **An older VERA on a newer database.** It refuses to start, because it requires exactly the migrations it knows.
  It changes nothing. **An older VERA left running is dangerous once differences are written:**
  its live merge could drop words. Stop every older process before the writing release, as step 1 below ensures.
- **A zstd change in Node.** The frame format is a published standard (RFC 8878) and any zstd can open it with the
  full copy as its dictionary. Node marks its zstd functions experimental, so the calls are in one file, and an
  update that broke them would fail the tests, not change a script.

## Releasing and going back

1. **Reading release:** the migration and every reader. It writes full copies only. Merge it as its own pull
   request, and restart every VERA on it.
2. **Writing release:** a second pull request that starts writing differences.

Going back from 2 to 1 needs no data change: 1 can read everything. Going back to before 1 means restoring the
backup taken before it, as with every migration.

The writing release adds no migration on purpose: a new one would make the reading release refuse to start, and going
back to it would then need a backup. So the database cannot tell whether every VERA has the reading release. Whoever
releases it must make sure of that.

## Merging with other branches

`claude/2027-build-request-no-save` reads checkpoints for a Release through the same columns and check used here, so it
needs no change for this.

## What the independent review found, and what was done

| Finding | Settled by |
|---|---|
| A damaged full copy can raise an error and block every later save | Savepoint around that read, with a test on a really damaged disk page |
| A missed reader or an older process can silently drop live words | The live merge refuses empty or wrong text; stopping older processes is a release step |
| No saving above about 1.2 MB of text | Search tables sized to the text; tested at over 2 MB |
| Checkpoints depended on the damaged copy | They now compare digests, not unpacked source text |
| Editing can depend on older versions | Said plainly above; refusing is right, skipping is not |
| Contribution evidence would report wrong reasons or fail whole | One result per row: damage is `invalid_history`, over 2 MB is `payload_limit` |
| `history:size` samples would be wrong | Every version's stored size is added up |
| zstd rarely reports damage; no size limit; NULL in the check; search paging | Digest always checked, 32 MB limit, `IS NOT NULL` spelled out, paging counts the rows SQL returned |
| A search for an ID never used opens every version | Measured on the ticket. Opened one row at a time, about 16 ms between database reads, stopping at the first match |
| "Two releases" were two commits | Two pull requests, from the two commits named on the ticket |
| Hosts that apply only some migrations | 009 runs inside `applyProjectDocumentsMigration` |
| Saves to different projects often conflict and retry | Already so today, not made worse; left for its own ticket |
| The foreign key marks the full copy's row header as locked | True of every foreign key; the saved content does not change |
