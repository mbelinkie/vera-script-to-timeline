"""Can VERA tell whether the presenter is on screen after an editor's change? (C14)

Resolve reports which clips a row shows, never who is in them. So it is known
only for media the build used, or media somebody has looked at. That answer is
kept by media ID: True when the presenter is in it, False when not. A row that
swaps its whole picture, or loses the presenter's own clip, for any other media
is Blocked.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

PRESENTER_UNCLEAR = "Presenter visibility cannot be verified."


def on_camera(event: Mapping[str, Any]) -> bool:
    """The presenter's own clip, or the still that stands in for it (On Camera)."""
    look = event.get("pictureTreatment") or {}
    framing = (look.get("composition") or {}).get("framingPolicy")
    stand_in = event["kind"] == "placeholder" and look.get("kind") == "still"
    return stand_in or framing in ("wide", "tight")


def presenter_visibility(
    case: Mapping[str, Any],
    alive: Mapping[str, Any],
    seen: Mapping[str, Mapping[str, Any]],
    added: Sequence[Mapping[str, Any]],
    known: Mapping[str, bool],
    graphics: tuple[str, ...],
) -> dict[str, bool | None]:
    """Rows whose main picture is now other media: seen, not seen, or None."""
    events = {e["eventId"]: e for e in case["baselineManifest"]["events"]}
    media: dict[str, bool] = {}
    for row in case["baselineMap"]["rows"]:
        for item in row["items"]:
            if item["trackKind"] == "video" and item.get("mediaId"):
                shown = on_camera(events[item["eventId"]])
                media[item["mediaId"]] = media.get(item["mediaId"], False) or shown
    media.update(known)
    out: dict[str, bool | None] = {}

    def judge(row: str, media_id: Any) -> None:
        shown = media.get(media_id)
        # One unknown picture leaves the row unknown. One sighting settles the rest.
        if shown is None or out.get(row, shown) is None:
            out[row] = None
        else:
            out[row] = shown or bool(out.get(row))

    for row in case["baselineMap"]["rows"]:
        key = row["rowId"]
        kinds = [events[i["eventId"]] for i in row["items"]]
        if key not in alive or not any(e["kind"] == "narration" for e in kinds):
            continue
        pictures = [i for i in row["items"] if i["trackKind"] == "video"]
        base = min((i["trackIndex"] for i in pictures), default=None)
        main = [i for i in pictures if i["trackIndex"] == base]
        gone = [
            i
            for i in main
            if "removed" in seen.get(i["resolveItemId"], {}).get("status", [])
        ]
        new = [
            e
            for e in added
            if e["owner"] == key
            and e["item"].get("trackKind") == "video"
            and not str(e["item"].get("name", "")).startswith(graphics)
        ]
        for entry in new:
            covers = [i for i in pictures if i["resolveItemId"] in entry["hides"]]
            if (gone and len(gone) == len(main)) or any(
                on_camera(events[i["eventId"]]) for i in covers
            ):
                judge(key, entry["item"].get("mediaId"))
        for item in pictures:
            change = seen.get(item["resolveItemId"], {}).get("changes", {})
            if "mediaId" in change and on_camera(events[item["eventId"]]):
                judge(key, change["mediaId"]["after"])
    return out
