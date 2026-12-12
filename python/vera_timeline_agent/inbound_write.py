"""Apply one completed inbound review to a frozen script, in card order."""

import json
from collections.abc import Mapping
from copy import deepcopy
from fractions import Fraction
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from .review_target_rules import _kinds, inbound_review, resolve_changes
from .v2_package import _compiler_hash

Json = dict[str, Any]


def _clip(item: Json, start: int) -> Json:
    fields = (
        "mediaId",
        "name",
        "sourceStartFrame",
        "sourceEndFrame",
        "trackKind",
        "trackIndex",
        "durationFrames",
        "framing",
    )
    result = {k: item[k] for k in fields if item.get(k) is not None}
    if not result.get("mediaId"):
        raise ValueError("Cannot bind a Resolve cut without a media ID")
    result["offset"] = item["startFrame"] - start
    return result


def _cut(saved: Json, start: int, seen: Json, history: Json, kinds: Json) -> Json:
    clips: list[Json] = []
    cut: Json = {"clips": clips}
    for before in saved["items"]:
        key = before["resolveItemId"]
        delta = seen[key]
        if "removed" in delta["status"]:
            continue
        item = dict(before)
        for field, change in delta.get("changes", {}).items():
            item[field] = change["after"]
        if key in history.get("framing", {}):
            item["framing"] = history["framing"][key]["after"]
        if kinds[before["eventId"]] == "narration":
            if item["durationFrames"] != before["durationFrames"]:
                cut["narrationFrames"] = item["durationFrames"]
        else:
            clips.append(_clip(item, start))
    return cut


def _insert(blocks: list[Json], passage: list[Json], start: int, starts: Json) -> None:
    prior = [
        i for i, b in enumerate(blocks) if b["id"] in starts and starts[b["id"]] < start
    ]
    index = (
        max(prior) + 1
        if prior
        else next((i for i, b in enumerate(blocks) if b["id"] in starts), len(blocks))
    )
    blocks[index:index] = passage


def _wordless(case: Json, entry: Json) -> Json:
    item = entry["item"]
    # The abbreviated harbour fixtures use a 24 fps spine.
    rate = (
        case["baselineManifest"]
        .get("timeline", {})
        .get("frameRate", {"numerator": 24, "denominator": 1})
    )
    duration = Fraction(item["durationFrames"] * rate["denominator"], rate["numerator"])
    identity = f"{case['currentDocument']['id']}:{item['resolveItemId']}"
    return {
        "type": "visual_only",
        "id": str(uuid5(NAMESPACE_URL, identity)),
        "version": 1,
        "payload": {
            "kind": "visual",
            "payloadId": str(uuid5(NAMESPACE_URL, identity + ":payload")),
            "pictureKind": "intentional_placeholder",
            "source": {
                "kind": "intentional_placeholder",
                "text": item.get("name") or "Resolve clip",
            },
            "audioPolicy": "mute",
            "framingPolicy": "contain",
        },
        "visualOnlyTiming": {
            "kind": "visual_only",
            "durationOverrideMs": int(duration * 1000),
        },
        "resolveCut": {"clips": [_clip(item, item["startFrame"])]},
    }


def reconcile_script(
    original: bytes, case: Json, answers: Mapping[str, str], history: Json | None = None
) -> bytes:
    """Return replacement bytes for the caller's script transaction."""
    history = history or {}
    review = inbound_review(case, history, answers)
    if not review["canReconcile"]:
        raise ValueError("Answer every decidable card before reconciling")
    writes = [
        c
        for c in review["cards"]
        if c["decision"] in ("Accept Resolve", "Combine both changes")
    ]
    if not writes:
        return original
    document = json.loads(original)
    if document != case["currentDocument"]:
        raise ValueError("The current script differs from the reviewed version")
    blocks = document["activeDraft"]["blocks"]
    baseline = {b["id"]: b for b in case["baselineDocument"]["activeDraft"]["blocks"]}
    saved = {r["rowId"]: r for r in case["baselineMap"]["rows"]}
    seen = {
        i["resolveItemId"]: i for r in case["observation"]["rows"] for i in r["items"]
    }
    kinds = _kinds(case["baselineManifest"])
    changes = resolve_changes(case, history)
    starts = changes["starts"]
    structural = False
    for card in writes:
        keys = card["rows"]
        if card["kinds"] == ["new-row"]:
            entry = next(e for e in changes["added"] if e["owner"] == keys[0])
            block = _wordless(case, entry)
            start = entry["item"]["startFrame"]
            _insert(blocks, [block], start, starts)
            starts[block["id"]] = start
            structural = True
            continue
        if card["kinds"] in (["rows-removed"], ["rows-moved"]):
            passage = [b for b in blocks if b["id"] in keys]
            blocks[:] = [b for b in blocks if b["id"] not in keys]
            structural = True
            if "rows-removed" in card["kinds"]:
                continue
            _insert(blocks, passage, starts[keys[0]], starts)
        elif set(card["kinds"]) - {"row-edited", "inside", "merge", "music"}:
            raise ValueError("Unsupported inbound change")
        for key in card["rows"]:
            index = next(i for i, b in enumerate(blocks) if b["id"] == key)
            if card["decision"] == "Accept Resolve" and card["state"].startswith(
                "both_"
            ):
                blocks[index] = deepcopy(baseline[key])
            block = blocks[index]
            # A native bed supersedes its old authored span. Remove that
            # binding too, otherwise the compiler would play both.
            if "rowAudioSpans" in document:
                replaced = {
                    e["music"]["spanId"]
                    for e in case["baselineManifest"]["events"]
                    if e["kind"] == "music"
                    and e["provenance"]["blockId"] == key
                    and "music" in e
                }
                document["rowAudioSpans"] = [
                    span
                    for span in document["rowAudioSpans"]
                    if span["id"] not in replaced
                ]
            block["resolveCut"] = _cut(
                saved[key], changes["starts"][key], seen, history, kinds
            )
            cut = block["resolveCut"]
            for entry in changes["added"]:
                if entry["owner"] != key:
                    continue
                top = entry["item"]
                if entry.get("dormant"):
                    for clip in cut["clips"]:
                        if (
                            clip["trackKind"] == "video"
                            and clip["trackIndex"] < top["trackIndex"]
                        ):
                            clip["dormant"] = True
                if entry.get("fulfils"):
                    # Preserve the physical underlay while closing the request.
                    cut["fulfilsRequest"] = True
                cut["clips"].append(_clip(top, starts[key]))
    if structural:
        for index, block in enumerate(blocks):
            block["orderKey"] = f"a{index:08d}"
    if "liveContentHash" in document:
        del document["liveContentHash"]
        document["liveContentHash"] = _compiler_hash(document)
    return (
        json.dumps(document, sort_keys=True, ensure_ascii=False, indent=2).encode()
        + b"\n"
    )
