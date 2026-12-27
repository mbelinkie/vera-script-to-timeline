"""Project a new Resolve gap row and classify its deterministic identity."""

from collections.abc import Mapping, Sequence
from fractions import Fraction
from typing import Any, Literal
from uuid import NAMESPACE_URL, uuid5

Json = dict[str, Any]
GapState = Literal["missing", "same", "conflict"]
GAP_ROW_CONFLICT = (
    "This Resolve clip already has a row in the script, "
    "but that row has changed or its identity is ambiguous."
)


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


def _wordless(case: Mapping[str, Any], entries: list[Json]) -> Json:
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


def gap_row_state(blocks: Sequence[Json], proposed: Json) -> GapState:
    matches = [block for block in blocks if block["id"] == proposed["id"]]
    if not matches:
        return "missing"
    if len(matches) != 1:
        return "conflict"

    def content(block: Json) -> Json:
        return {k: v for k, v in block.items() if k not in {"orderKey", "version"}}

    return "same" if content(matches[0]) == content(proposed) else "conflict"
