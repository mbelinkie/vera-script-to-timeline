"""Small scripts built by the real compiler, to check #593's projection against.

A row is (number, frames) or (number, frames, "quote"); an "own page" row is a
quote over a picture no other row uses. The timeline runs at ten
frames a second, so a row's frames are tenths of a second.
"""

from __future__ import annotations

import copy
import hashlib
import json
import shutil
import subprocess
from collections.abc import Mapping, Sequence
from fractions import Fraction
from functools import cache
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from vera_timeline_agent.v2_package import _delivery_view

ROOT = Path(__file__).resolve().parents[1]
RATE = {"numerator": 10, "denominator": 1}
QUOTE_BOX = "sha256:b089282e6ccab68426eb5f0b39168cb11c051e6798cbe08230b41bf640ff3754"
_COMPILE = """
import { registerHooks } from "node:module";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
const source = pathToFileURL(process.argv[1] + "/packages/contracts/src/").href;
registerHooks({ resolve(specifier, context, next) {
  return next(context.parentURL?.startsWith(source) && specifier.startsWith("./")
    && specifier.endsWith(".js") ? specifier.slice(0, -3) + ".ts" : specifier, context);
} });
const { compileTimelineV2 } = await import(new URL("compiler-core-v2.ts", source));
for await (const line of createInterface({ input: process.stdin })) {
  const { document, dependencies } = JSON.parse(line);
  console.log(JSON.stringify(compileTimelineV2(document, dependencies)));
}
"""

Row = tuple[int, int] | tuple[int, int, str]


def uid(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012x}"


def row_id(number: int) -> str:
    return uid(number * 100)


def _digest(text: str) -> str:
    return f"sha256:{hashlib.sha256(text.encode()).hexdigest()}"


def _seconds(frames: int) -> dict[str, int]:
    value = Fraction(frames, 10)
    return {"numerator": value.numerator, "denominator": value.denominator}


def _slate(number: int, frames: int) -> dict[str, Any]:
    return {
        "type": "visual_only",
        "id": row_id(number),
        "orderKey": f"a{number}",
        "version": 1,
        "payload": {
            "kind": "visual",
            "payloadId": uid(number * 100 + 1),
            "pictureKind": "intentional_placeholder",
            "source": {"kind": "intentional_placeholder", "text": f"Slate {number}"},
            "audioPolicy": "mute",
            "framingPolicy": "contain",
        },
        "visualOnlyTiming": {
            "kind": "visual_only",
            "durationOverrideMs": frames * 100,
        },
    }


def _quote(
    number: int,
    frames: int,
    frozen: Mapping[str, Any],
    deps: dict[str, Any],
    revision: str,
) -> dict[str, Any]:
    """A spoken row whose whole length is a quote over the shared page picture."""
    base = number * 100
    row, token, sequence, slot, payload, media = (uid(base + n) for n in range(6))
    word = {"blockId": row, "tokenId": token, "quotedWord": "hello", "anchorVersion": 1}
    timing = copy.deepcopy(frozen["narrationTimingMaps"][0])
    asset = uid(base + 10)
    timing.update(
        blockId=row,
        textHash=_digest("hello"),
        tokenizationVersion="script-document/v2-frozen-tokens",
        narrationAssetId=asset,
        timingHash=_digest(f"timing {number} {frames}"),
        audioHash=_digest(f"voice {number} {frames}"),
    )
    timing["tokens"][0].update(tokenId=token, audibleEnd=_seconds(frames))
    timing["audio"] = {
        "narrationAssetId": asset,
        "audioHash": timing["audioHash"],
        "timingHash": timing["timingHash"],
        "cacheAssetId": "a" * 64,
        "locator": "Builds/narration/hello.wav",
        "durationSamples": 4800 * frames,
        "sampleRate": 48000,
        "channels": 1,
    }
    resolution = copy.deepcopy(frozen["occurrenceResolutions"][0])
    key = f"prep:{number}"
    resolution.update(
        payloadId=payload,
        owner={"kind": "primary_slot", "sequenceId": sequence, "slotId": slot},
        mediaReferenceId=media,
        selectedSourceRange=None,
        preparedMediaRequirementKey=key,
    )
    prepared = copy.deepcopy(frozen["preparedMedia"][0])
    prepared.update(
        requirementKey=key,
        mode="derived_cfr",
        targetRate=RATE,
        requestedRange={
            "sourceInFrame": 0,
            "duration": {"numerator": 1, "denominator": 30},
            "preHandle": _seconds(0),
            "postHandle": _seconds(0),
        },
        derivation={
            "method": "cfr_sample/v1",
            "sourceHash": prepared["originalSource"]["contentHash"],
            "outputHash": prepared["verification"]["deliveredHash"],
            "toolHash": prepared["profile"]["toolHash"],
            "profileHash": prepared["profile"]["profileHash"],
            "commandHash": _digest("synthetic preparation command"),
        },
    )
    prepared["originalSource"]["mediaReferenceId"] = media
    prepared["timeMapping"]["deliveredRate"] = RATE
    prepared["verification"].update(decodedFrameCount=1, decodedFrameRate=RATE)
    prepared["verification"]["videoTimeBase"] = _seconds(1)
    deps["narrationTimingMaps"].append(timing)
    deps["occurrenceResolutions"].append(resolution)
    deps["preparedMedia"].append(prepared)
    picture = {
        "kind": "visual",
        "payloadId": payload,
        "pictureKind": "image",
        "source": {"kind": "media_reference", "mediaReferenceId": media},
        "sourceUsage": None,
        "audioPolicy": "mute",
        "framingPolicy": "contain",
        "researchQuotePicture": {
            "researchProjectId": uid(80),
            "ownerKind": "web_capture",
            "ownerId": uid(81),
            "revisionId": revision,
            "original": {
                "versionId": "retained-v1",
                "sha256": "a" * 64,
                "byteCount": 100,
                "mimeType": "image/png",
                "width": 10,
                "height": 10,
            },
        },
    }
    return {
        "type": "narration",
        "id": row,
        "orderKey": f"a{number}",
        "text": "hello",
        "tokens": [{"id": token, "value": "hello", "startOffset": 0, "endOffset": 5}],
        "primaryVisualSequence": {
            "id": sequence,
            "version": 1,
            "slots": [
                {
                    "id": slot,
                    "kind": "content",
                    "relation": {"kind": "base"},
                    "boundaryBefore": {"kind": "row_start"},
                    "payload": picture,
                    "playoutPolicy": "match_structural_interval",
                    "version": 1,
                }
            ],
        },
        "overlayEvents": [
            {
                "id": uid(base + 6),
                "payload": {
                    "kind": "visual",
                    "payloadId": uid(base + 7),
                    "pictureKind": "graphic",
                    "source": {
                        "kind": "graphic_revision",
                        "graphicId": uid(32),
                        "revisionId": uid(33),
                    },
                    "sourceUsage": None,
                    "audioPolicy": "mute",
                    "framingPolicy": "contain",
                },
                "timing": {
                    "kind": "timed",
                    "start": {"kind": "word", "anchor": {**word, "affinity": "before"}},
                    "end": {
                        "kind": "audible_word_end",
                        "anchor": {**word, "affinity": "after"},
                    },
                },
                "quoteBox": {
                    "researchQuoteId": uid(base + 8),
                    "displayText": "A quote",
                    "speakerName": "Ada Lovelace",
                    "speakerTitle": "Mathematician",
                    "citationText": "Source, p. 1",
                    "italicSpan": {"start": 0, "end": 6},
                    "templateRevision": QUOTE_BOX,
                    "backgroundPayloadId": payload,
                    "researchProjectId": uid(80),
                    "researchSourceId": uid(83),
                    "researchQuoteUseId": uid(base + 9),
                    "researchQuoteVersion": 1,
                },
                "version": 1,
            }
        ],
        "timingPolicy": "narration_spine",
        "state": "active",
        "notes": [],
        "version": 1,
    }


def compile_script(
    rows: Sequence[Row],
    *,
    bed: tuple[int, int, int] | None = None,
    trim: int | None = None,
    pinned_out: int | None = None,
    cue: bool | int = False,
    note: tuple[int, int] | None = None,
    headings: Mapping[int, str] | None = None,
) -> tuple[Any, Any]:
    """The compiler's manifest and the delivery view built from it.

    ``bed`` is a song's first row, last row and length in frames; ``trim`` is
    where it starts in its file and ``pinned_out`` where it must end there
    instead. A ``cue`` plays the song's own length, wherever that ends, or as
    many frames as it is given. ``note``
    sits on the cut between two rows. ``headings`` go before the numbered rows.
    """
    request = (tuple(rows), bed, trim, pinned_out, cue, note, *(headings or {}).items())
    manifest, view = _compiled(request)
    return copy.deepcopy(manifest), copy.deepcopy(view)


@cache
def _compiled(request: tuple[Any, ...]) -> tuple[Any, Any]:
    rows, bed, trim, pinned_out, cue, note, *headings = request
    data = ROOT / "tests/data/authoring_v2/compiler-dependencies-v2.json"
    deps = json.loads(data.read_text())
    frozen = copy.deepcopy(deps)
    for key in ("narrationTimingMaps", "occurrenceResolutions", "preparedMedia"):
        deps[key] = []
    deps["timeline"]["frameRate"] = RATE
    deps["tracks"] += [
        {"id": "placeholder", "kind": "video", "index": 2, "name": "Placeholder"},
        {"id": "presenter", "kind": "video", "index": 3, "name": "Presenter"},
        {"id": "quotes", "kind": "video", "index": 4, "name": "Quotes"},
        {"id": "markers", "kind": "video", "index": 5, "name": "Markers"},
        {"id": "music", "kind": "audio", "index": 5, "name": "Music"},
    ]
    deps["roles"].update(overlayTrackIds=["quotes"], musicTrackId="music")
    deps["quoteBoxTemplateRevision"] = QUOTE_BOX
    blocks: list[dict[str, Any]] = []
    titles = dict(headings)
    for number, frames, *kind in rows:
        if number in titles:
            blocks.append(
                {
                    "type": "section",
                    "id": uid(number * 100 + 50),
                    "orderKey": f"a{number}",
                    "title": titles[number],
                    "version": 1,
                }
            )
        if not kind:
            blocks.append(_slate(number, frames))
            continue
        page = uid(number * 100 + 11 if kind == ["own page"] else 82)
        blocks.append(_quote(number, frames, frozen, deps, page))
    words = [block["text"] for block in blocks if block["type"] == "narration"]
    deps["document"]["textHash"] = _digest("\n".join(words))
    document: dict[str, Any] = {
        "schemaVersion": "script-document/v2",
        "id": uid(1),
        "projectId": uid(2),
        "title": "Mixed timeline",
        "activeDraft": {"blocks": blocks, "supportingItems": []},
        "ideaOutline": [],
        "extras": [],
        "liveHeadSequence": 0,
        "liveStateVector": "",
        "liveContentHash": f"sha256:{'a' * 64}",
    }
    if note:
        document["activeDraft"]["supportingItems"].append(
            {
                "id": uid(70),
                "orderKey": "a0",
                "version": 1,
                "role": "editor_note",
                "content": "Hold on this cut",
                "placement": {
                    "kind": "point",
                    "anchor": {
                        "kind": "between_blocks",
                        "beforeBlockId": row_id(note[0]),
                        "afterBlockId": row_id(note[1]),
                    },
                },
            }
        )
    if bed:
        first, last, frames = bed
        source = {
            "mediaReferenceId": uid(60),
            "artifactId": uid(61),
            "artifactVersion": 1,
            "contentHash": _digest("song"),
        }
        span: dict[str, Any] = {
            "id": uid(62),
            "startRowId": row_id(first),
            "endRowId": row_id(last),
            "source": source,
            "settings": {"gainDb": -12},
        }
        if trim is not None or pinned_out is not None:
            edges = (("In", "start", first), ("Out", "end", last))
            span["timing"] = {
                f"timeline{side}": {
                    "kind": "row_edge",
                    "blockId": row_id(row),
                    "edge": edge,
                }
                for side, edge, row in edges
            }
            pin = (
                ("sourceInFrame", trim)
                if trim is not None
                else (
                    "sourceOutFrame",
                    pinned_out,
                )
            )
            span["timing"][pin[0]] = pin[1]
        if cue:
            span["timing"] = {
                "timelineIn": {
                    "kind": "row_edge",
                    "blockId": row_id(first),
                    "edge": "start",
                },
                "sourceInFrame": 0,
                "sourceOutFrame": frames if cue is True else cue,
            }
        document["rowAudioSpans"] = [span]
        deps["musicBindings"] = [
            {
                "spanId": span["id"],
                "source": source,
                "displayFilename": "song.wav",
                "status": "ready",
                "sampleRate": 48000,
                "channels": 1,
                "durationSamples": 4800 * frames,
            }
        ]
    result = _run(document, deps)
    blocking = [
        item
        for item in result.get("diagnostics", [])
        or result.get("report", {}).get("diagnostics", [])
        if item.get("severity") != "warning"
    ]
    assert result["ok"] and not blocking, blocking
    manifest = result["manifest"]
    sound = {s["id"] for s in manifest["sources"] if "mediaReferenceId" not in s}
    # Stand-in media: every clip has a file, and none is read.
    files: Any = {}
    for event in manifest["events"]:
        source = event["provenance"]["sourceId"]
        kind = "audio" if source in sound else "video"
        for key in (f"source:{source}", f"event:{event['eventId']}"):
            files[key] = SimpleNamespace(
                kind=kind, relative_path=key, content_hash=_digest(key)
            )
    view = _delivery_view(
        manifest,
        deps,
        {},
        files,
        document=document,
        report=result["report"],
        validate=False,
    )
    return json.loads(json.dumps(manifest)), json.loads(json.dumps(view))


@cache
def _compiler() -> subprocess.Popen[str]:
    """One compiler for the whole test run; it ends when its input closes."""
    node = shutil.which("node")
    if node is None:
        pytest.fail("Node.js must be on PATH to run the timeline compiler")
    return subprocess.Popen(
        [node, "--input-type=module", "-e", _COMPILE, str(ROOT)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )


def _run(document: dict[str, Any], deps: dict[str, Any]) -> dict[str, Any]:
    compiler = _compiler()
    assert compiler.stdin is not None and compiler.stdout is not None
    compiler.stdin.write(json.dumps({"document": document, "dependencies": deps}))
    compiler.stdin.write("\n")
    compiler.stdin.flush()
    answer = compiler.stdout.readline()
    assert answer, "the timeline compiler stopped"
    result: dict[str, Any] = json.loads(answer)
    return result
