"""Apply one completed inbound review to a frozen script, in card order."""

import json
from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from .review_target_rules import inbound_review, resolve_changes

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
    kinds = {e["eventId"]: e["kind"] for e in case["baselineManifest"]["events"]}
    changes = resolve_changes(case, history)
    for card in writes:
        if card["kinds"] != ["row-edited"]:
            raise ValueError("Unsupported inbound change")
        for key in card["rows"]:
            index = next(i for i, b in enumerate(blocks) if b["id"] == key)
            if card["decision"] == "Accept Resolve" and card["state"].startswith(
                "both_"
            ):
                blocks[index] = deepcopy(baseline[key])
            block = blocks[index]
            block["resolveCut"] = _cut(
                saved[key], changes["starts"][key], seen, history, kinds
            )
    return (
        json.dumps(document, sort_keys=True, ensure_ascii=False, indent=2).encode()
        + b"\n"
    )
