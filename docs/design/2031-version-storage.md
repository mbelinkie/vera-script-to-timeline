# Storing saved script versions as differences (#2031)

Status: design, checked before code. The Producer decided on #540 to keep every saved version. This only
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

Migration `stt_version_storage_008` changes only the table definition of `stt_document_revisions`. It writes to no
existing row.

- `document_json` may now be empty.
- `document_delta bytea`: a standard zstd frame whose dictionary is the full copy's UTF-8 text.
- `base_revision bigint`: the full copy it starts from, in the same project, held by a foreign key.
- A check allows exactly two shapes: text and nothing else, or a difference and an earlier base.

The digest, author, time and request columns do not change. `content_digest` is still the SHA-256 of the full text.
`stt_document_heads` still holds the current script in full, so opening and editing the current script never
depends on this.

## Saving

Inside the existing save transaction, after the head row is locked and checked:

1. Read the full copy that the previous version uses (or the previous version itself, if it is one).
2. Store the new version **as full text, as today**, when that copy is 50 or more versions back, is missing or
   does not match its digest, when packing fails, or when the difference is over 1/16 of the text.
3. Otherwise unpack the difference that was just made and compare it with the text. Any mismatch stores full text.

So a damaged full copy stops being used at the next save, and packing can never make a save fail.

## Opening

One function, `openSavedVersions`, turns rows into text for every reader:

- A row with text is returned untouched. Its caller checks the digest, as today.
- For a difference: read the full copy, check **its** digest, unpack, and check the **version's** digest.
- Anything wrong (base missing, base not a full copy, a bad digest, a bad frame) is `service_unavailable` with
  `operationCode: SAVED_VERSION_DAMAGED`. It never returns text that does not match.
- Several rows sharing a full copy read it once.

A reader that forgets this function gets an empty `document_json`, not an old or partial script.

| Who reads a stored version | How |
|---|---|
| History list, one version, compare, Extras undo, save receipts | `openSavedVersions` |
| Create, open, approve and restore a checkpoint | same; the checkpoint keeps its own full copy, as today |
| Idea promotion receipts, live editing's merge from an older version | same (the live merge now checks the digest too) |
| Presenter recordings, contribution evidence | same; damage in evidence is reported as a gap, as today |
| The four searches of old versions | full rows are still filtered in SQL; differences are opened and filtered in Node |
| Builds and Release | read the head and keep their own full copy; unchanged. #2027 reads a checkpoint: see below |
| `history:size` | adds both columns, and samples runs of 50 versions, because one row in 50 is far larger |
| Backup, restore, archive move | whole rows; unchanged |

## What can go wrong

- **A full copy is missing or damaged.** The foreign key and the append-only trigger stop VERA doing this. If the disk
  does, up to 49 later versions cannot be opened and say so. Every other version, the current script, and
  every checkpoint still open. Today the same damage loses one version. That is the price of the saving.
  Recovery is from a backup.
- **A difference is damaged.** Only that version is lost.
- **Two people save at once.** The head row lock already orders saves, and the revision number is unique. The full
  copy is chosen inside that lock, and full copies never change.
- **A crash halfway.** The version and the head are written in one transaction, so both or neither exist.
- **A very large edit or a restore.** Over 1/16 of the text means a new full copy, which later versions then use.
- **Backup and restore.** One table holds both parts, so one `pg_dump` snapshot has both. The backup's own
  digest covers the new columns. The foreign key is added after the rows load, so order does not matter.
- **An older VERA on a newer database.** It refuses to start, because it requires exactly the migrations it knows.
  It changes nothing. An older VERA left running during the upgrade still works until differences are written.
- **A zstd change in Node.** The frame format is a published standard (RFC 8878) and any zstd can open it with the
  full copy as its dictionary. Node marks its zstd functions experimental, so the calls are in one file, and an
  update that broke them would fail the tests, not change a script.

## Releasing and going back

1. **Reading release:** the migration and every reader. It writes full copies only.
2. **Writing release:** starts writing differences.

Going back from 2 to 1 needs no data change: 1 can read everything. Going back to before 1 means restoring the
backup taken before it, as with every migration. The two parts are separate commits on the branch.

## Merging with other branches

`claude/2027-build-request-no-save` moves the checkpoint query into its own function. After merging, that function must
pass its rows through `openCheckpoints`. If it is forgotten, a checkpoint of a packed version is
refused; it is never wrong.
