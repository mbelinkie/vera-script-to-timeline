# Script preview media (local host, v1)

This is a read-only source-local preview service, separate from Library playback,
build media and live script edits. It never downloads a source or modifies the
saved script. The local host must be configured with the existing
`VERA_RESEARCH_MEDIA_PROJECT`, `VERA_RESEARCH_MEDIA_ROOT`,
`VERA_RESEARCH_MEDIA_PYTHON` and optional `VERA_RESEARCH_EXPORT_ROOT`. Copies are
kept beside the private identity file unless `VERA_SCRIPT_PREVIEW_CACHE_ROOT`
names an absolute, dedicated folder outside original media roots, whose parent
must already exist. Only the configured project is served.
Signed-in shared Authoring configures Preview from the existing private
`VERA_STT_SHARED_RESEARCH_ORIGIN`, `VERA_STT_SHARED_RESEARCH_MEDIA_ROOT`,
`VERA_STT_SHARED_RESEARCH_PYTHON` and optional export root. Its dedicated cache
defaults beside the private Authoring database password file, or can be named
with `VERA_STT_SHARED_RESEARCH_PREVIEW_CACHE_ROOT`. The cache must be separate
from originals. Shared mode authorizes each requested Timeline project and
Research source using the current signed-in account; the local single-project
configuration remains restricted to its named project.
Each request verifies the account; project and Research access, saved occurrence
and source are checked by the same port. Unconfigured account hosts remain closed.

For a host embedding a trusted local-import approval registry, the
`ScriptPreviewConfig.localApproval(projectId, mediaReferenceId, signal)` port
returns the server-owned existing approval (Python LocalImportApproval field
names, including nested ClipUse, with paths as absolute strings) and stateRoot.
Declare all original/project/state roots in protectedRoots. This is deliberately
not a browser-supplied path or a receipt lookup as permission. The environment
configuration above does not install a local approval registry; unregistered
local references and missing retained Research originals are unavailable.

## Command protocol

POST `/authoring/script-preview-media` with the ordinary enrolled authoring
headers (`x-vera-authoring: 1`, `x-vera-session`, same-origin Fetch Metadata)
or verified account session and CSRF headers, and JSON. This read-only route
does not acquire a script write lease. Prepare one placed payload at a time, nearest playhead first:

```json
{
  "action": "prepare",
  "timelineProjectId": "12345678-1234-1234-1234-123456789abc",
  "expectedRevision": 4,
  "expectedDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "expectedRowEditRevision": 2,
  "payloadId": "12345678-1234-1234-1234-123456789abd",
  "distanceFrames": 0
}
```

Only exact saved revision, digest, row-edit revision and unique active placed
payload ownership are accepted. A waiting, Stash or ambiguous payload is not
a source. Research membership and exact current clip/still snapshot are
checked before and after worker resolution. Local media require the independent
configured approval and fresh receipt/byte verification. No browser paths,
hashes as authority, source pins or worker receipts are accepted.

The initial response supplies a verified original if its format is supported
and schedules one background encode if needed. Illustrative photo response
(shortened handle for readability):

```json
{
  "handle": "opaque-handle",
  "status": "preparing",
  "originalUrl": "/authoring/script-preview-media/bytes/opaque-handle/original",
  "videoUrl": null,
  "photoUrl": "/authoring/script-preview-media/bytes/opaque-handle/original",
  "audioUrl": null,
  "sourceHash": "sha256:..."
}
```

Poll with `{"action":"describe","handle":"<handle>"}` using the same enrolled
headers and session cookie. On ready, video/photo URLs select the immutable
prepared representations; audioUrl selects the separate aligned 48 kHz WAV
(if present). Clips also return the decoded rational `sourceFrameRate`
(numerator, denominator) and `startSeconds` from the saved in-point and that
rate. Pending sound is null, never a different clip's audio. A failed
preparation returns status original and reason preparation-failed when
the original still verifies. A null original URL means the original's format
is not supported by this service, not a fabricated playable file.

Cancel with `{"action":"cancel","handle":"<handle>"}`. Cancellation stops that
consumer; shared preparation for other consumers continues. Cancel unused
handles rather than filling the finite queue. Serialize the first prepare
until the scoped cookie is set; subsequent prepares can run concurrently.
Handles expire ten minutes after issue. Renew by preparing against a fresh
saved head; do not reuse stale URLs after a document edit or host restart.

## Native media and ranges

The command response sets an opaque HttpOnly, SameSite=Strict cookie scoped to
`/authoring/script-preview-media` (Secure on HTTPS). It is distinct from the
existing enrolled header proof. Only an enrolled same-origin command can mint
a cookie and handle. Browser requests to the exact
`/authoring/script-preview-media/bytes/<64-hex-handle>/{original,video,sound,photo}`
GET/HEAD route must carry the matching cookie and same-origin Fetch Metadata
with video/audio/image/empty destination, never navigation. Other authoring
routes still require the normal header proof; the cookie is not a substitute.
No CORS, standalone bearer URL, public assets or raw filesystem endpoints.

Every delivery rechecks current project view permission, exact saved basis
and unique placed ownership, current Research membership/pin or local approval,
and verified source bytes. A previously decoded Research clock can be reused
only for the exact rehashed package and manifest. A ready proxy is pinned
against eviction while the host reads its exact descriptor. The descriptor
is opened no-follow and rehashed, checked again after asynchronous authority
checks, and streamed in bounded chunks; cancellation, EOF, error, HEAD and
unsatisfiable ranges release the descriptor and cache lease. A URL never
switches from proxy to original mid-resource.

Full GET returns 200, single byte range returns 206 with exact inclusive
Content-Range and Content-Length; open-ended and suffix ranges are supported.
Malformed, multiple or unsatisfiable ranges return 416 and
`Content-Range: bytes */<size>`. HEAD returns the same status/headers without
a body. All responses are no-store, with no-sniff and same-origin resource
policy on media. A missing, expired, changed or forbidden representation
is refused, never replaced with arbitrary bytes. Safe error codes include
preview_not_found, preview_document_changed, preview_source_changed,
preview_access_unavailable, preview_representation_expired and
preview_unavailable; re-prepare only on a current authorized saved head.

The private Python process exchanges bounded JSON metadata with the host,
not entire encoded media over stdout. It keeps an eviction lease until the
host closes its pipe; the host owns one bounded preparation queue and
cancels it on shutdown. The default 2 GiB cache budget counts completed
recipes and the single in-progress recipe's staged output bytes, including
its manifest. As staged files grow, the writer reserves their measured bytes
against the same budget,
evicting only unleased least-recently-used preview recipes or refusing the job.
FFmpeg output is checked every 100 ms and after encoding; photo output is
checked immediately after encoding. This is an application-level monitored
budget, not a filesystem quota: writes between checks may temporarily exceed
the reservation. The separately verified temporary source copy is not a cache
recipe. Disk, cancellation or encoding failure releases staging and preserves
originals.

The panel (`browser/next/script-preview-panel.js`, #1921) is the client. The
`/next/` page's CSP allows media from its own origin for it. Real Mac browser playback, verified
trimmed picture/sound and performance, and protected full validation are
final-phase acceptance, not established by the protocol tests.
