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
            # A head trim moves the source in point as well as the length.
            # Keep both, or the build would replay the cut head.
            head = item.get("sourceStartFrame")
            if head is not None and head != before.get("sourceStartFrame", 0):
                cut["narrationSourceStartFrame"] = head
                cut["narrationFrames"] = item["durationFrames"]
            elif item["durationFrames"] != before["durationFrames"]:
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


def _wordless(case: Json, entries: list[Json]) -> Json:
    # Linked picture and sound in one gap are one new row with every clip.
    items = [e["item"] for e in entries]
    first = min(items, key=lambda i: (i["startFrame"], i["resolveItemId"]))
    start = first["startFrame"]
    end = max(i["startFrame"] + i["durationFrames"] for i in items)
    # The abbreviated harbour fixtures use a 24 fps spine.
    rate = (
        case["baselineManifest"]
        .get("timeline", {})
        .get("frameRate", {"numerator": 24, "denominator": 1})
    )
    duration = Fraction((end - start) * rate["denominator"], rate["numerator"])
    identity = f"{case['currentDocument']['id']}:{first['resolveItemId']}"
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
                "text": first.get("name") or "Resolve clip",
            },
            "audioPolicy": "mute",
            "framingPolicy": "contain",
        },
        "visualOnlyTiming": {
            "kind": "visual_only",
            "durationOverrideMs": int(duration * 1000),
        },
        "resolveCut": {"clips": [_clip(item, start) for item in items]},
    }


def _removed_beds(case: Json, rows: list[str], seen: Json) -> set[str]:
    """Authored music spans whose native bed left Resolve with these rows."""
    ids = {
        i["eventId"]: i["resolveItemId"]
        for r in case["baselineMap"]["rows"]
        for i in r["items"]
    }
    gone = set()
    for e in case["baselineManifest"]["events"]:
        if e["kind"] != "music" or "music" not in e:
            continue
        if e["provenance"]["blockId"] not in rows:
            continue
        now = seen.get(ids.get(e["eventId"], ""))
        if now is None or "removed" in now.get("status", ()):
            gone.add(e["music"]["spanId"])
    return gone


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
        card_kinds = set(card["kinds"])
        if card_kinds == {"new-row"}:
            entries = [e for e in changes["added"] if e["owner"] == keys[0]]
            block = _wordless(case, entries)
            start = min(e["item"]["startFrame"] for e in entries)
            _insert(blocks, [block], start, starts)
            starts[block["id"]] = start
            structural = True
            continue
        if card_kinds - {
            "row-edited",
            "inside",
            "merge",
            "music",
            "rows-moved",
            "rows-removed",
        }:
            raise ValueError("Unsupported inbound change")
        if "rows-removed" in card_kinds:
            blocks[:] = [b for b in blocks if b["id"] not in keys]
            structural = True
            # A bed the editor deleted with its row goes with the row.
            if "rowAudioSpans" in document:
                gone = _removed_beds(case, keys, seen)
                document["rowAudioSpans"] = [
                    s for s in document["rowAudioSpans"] if s["id"] not in gone
                ]
            continue
        if "rows-moved" in card_kinds:
            current = {b["id"]: b for b in blocks}
            # A row the script deleted is restored from the baseline.
            passage = [current.get(k) or deepcopy(baseline[k]) for k in keys]
            blocks[:] = [b for b in blocks if b["id"] not in keys]
            structural = True
            _insert(blocks, passage, starts[keys[0]], starts)
        for key in card["rows"]:
            index = next((i for i, b in enumerate(blocks) if b["id"] == key), None)
            if index is None:
                # The script deleted the row the editor changed. Accepting
                # Resolve restores it from the frozen baseline in place.
                _insert(blocks, [deepcopy(baseline[key])], starts[key], starts)
                structural = True
                index = next(i for i, b in enumerate(blocks) if b["id"] == key)
            elif card["decision"] == "Accept Resolve" and card["state"].startswith(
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
