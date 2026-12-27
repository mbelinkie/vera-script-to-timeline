# Research exact PDF Page reader (Timeline #1868)

This is the Timeline-owned reader contract for the synthetic producer and
Research #744. No existing raster-only document or endpoint changes. The
new reader is opt-in through a trusted Prep Media host, not enabled by
default, and does not perform rendering or change authoring/editor controls.

## Negotiated exact read

The host supplies an immutable `ResearchPdfPagePinV1` for the selected
occurrence. The pin contains the complete existing Research Page source
identity, manifest digest, registered PNG artifact ID, original PDF artifact
ID and digest, and one-based page index. Never construct the pin from a
different or latest revision after a read fails.

Use the existing authenticated exact Page revision and `/raster` requests,
followed by the following GETs under the same project/page/revision path:

* `/pdf-representation?revisionHash=…&manifestDigest=…` — JSON matching
  `contracts/research-pdf-page-manifest-v1.schema.json`.
* `/pdf-representation/artifacts/{opaquePdfArtifactId}?revisionHash=…&manifestDigest=…`
  — `application/pdf`, original bytes, at most 16 MiB.

Both endpoints must independently authorize the exact source project, Page,
revision, representation, and original artifact. The server must not expose
an original document containing pages the reader is not authorized to read.
The response must not include an object URL or credential; redirects are
refused. The manifest is validated against the pin before any advertised PDF
artifact is requested. Canonical UTF-8 sorted-key SHA-256 is used for metadata;
byte digests and lengths are independently checked, as is actual PNG decoding.

Only qualified full, unrotated zero-origin pages with equivalent media and
crop boxes, default user unit, uniform positive registration and exact
geometry are admitted initially. Multi-page originals (at most 100 pages)
are retained intact with the exact selected page index. Other boxes, rotation,
rounded registration and unknown geometry are not qualified. An independent
isolated inspector must report the selected page and actual geometry; the
reader refuses mismatches. The synthetic fixture supplies a known geometry
oracle; this is not a general-purpose parser or native acceptance.

## Attachment and offline access

The trusted host selects online or offline mode explicitly. The supplied
authority must enforce destination project write and occurrence access and
source read/original-artifact access or a valid retained offline grant, with
the existing revocation and sign-out rules. It is called before any read and
again before exposing a cached result or atomically publishing a new package.
Online refusal, timeout or corruption never grants offline access.

`Media/Pinned Research PDF Pages/<project-and-pin digest>/` contains the
registered `capture.png`, `original.pdf` and exact `receipt.json`. Files are
staged privately, verified, and promoted together; a competing publication
must match the same pin. Offline lookup revalidates scope, receipt, original
bytes, registered PNG and independent geometry. A missing package requires
reconnecting and explicitly attaching that revision. No file or manifest is
an access grant. No authored document is changed by Prep Media.

The Prep Media result carries the verified PDF path and manifest separately
from the registered PNG identity. The old PNG-only binding refuses this
result so a downstream PDF pin cannot silently render the PNG. PDF rendering,
production host/inspector admission and native Resolve acceptance remain
with the dependent owners. Existing PNG-only placements make no new
representation request and use the same legacy path.
