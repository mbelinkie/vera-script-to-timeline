"""What an editor's change to a row's narration does to its words (C02).

Only the narration clip itself is evidence. A shorter picture never proves that
words were cut (#145). A word counts as cut only when its recorded timing lies in
the part of the recording that is gone. If VERA can't tell which words are left,
the row is Blocked and says so.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from fractions import Fraction
from math import ceil
from typing import Any

from .observe_timeline_cli import _source_length

Json = dict[str, Any]
Range = tuple[int, int]
# The #137 design's words for a change to the program audio VERA can't verify.
UNVERIFIED_AUDIO = (
    "Narration removal is not verified. A picture trim alone is not deletion evidence."
)
# Frames a hand cut may miss a word's edge by and still count as that word (#519).
EDGE = 2


def word_frames(
    timing: Mapping[str, Any] | None, rate: Fraction
) -> list[tuple[str, str, int, int | None]]:
    """Each spoken word's ID, text and frames in its recording. None if one is untimed.

    The end is absent when only the next word's start bounds it.
    """

    def frame(at: Mapping[str, int]) -> int:
        return ceil(Fraction(at["numerator"], at["denominator"]) * rate)

    out = []
    for token in (timing or {}).get("tokens", []):
        onset = token.get("startTime") or token.get("onset")
        if onset is None:
            return []
        end = token.get("audibleEnd")
        out.append(
            (
                token["tokenId"],
                token["quotedText"],
                frame(onset),
                frame(end) if end else None,
            )
        )
    return out


def _lost(before: Range, now: Range) -> list[Range]:
    """The parts of the recording that played before and don't now."""
    if now[1] <= before[0] or before[1] <= now[0]:
        return [before]
    parts = [(before[0], now[0]), (now[1], before[1])]
    return [(a, b) for a, b in parts if a < b]


def _changed(
    item: Json, seen: Mapping[str, Any], start: int, timing: Any, rate: Fraction
) -> Json | None:
    """None when unchanged, else the cut words or that they can't be verified."""
    unverified = {"verified": False}
    if "removed" in seen["status"] or seen.get("enabled", True) is not True:
        return unverified  # A clip turned off keeps its frames but isn't heard.
    changes = {k: v["after"] for k, v in seen.get("changes", {}).items()}
    # A field an older build never recorded was no evidence then either.
    blind = {f for f in seen.get("cannotRead", []) if item.get(f) is not None}
    if "mediaId" in changes or blind & {
        "mediaId",
        "durationFrames",
        "sourceStartFrame",
        "sourceEndFrame",
    }:
        return unverified
    if not changes.keys() & {"durationFrames", "sourceStartFrame", "sourceEndFrame"}:
        return None
    if item.get("sourceStartFrame") is None or item.get("sourceEndFrame") is None:
        return unverified
    now = {**item, **changes}
    if _source_length(now) - now["durationFrames"] != (
        _source_length(item) - item["durationFrames"]
    ):
        return unverified  # Its speed changed, so its frames are not its words.
    first = start + now["sourceStartFrame"] - item["sourceStartFrame"]
    before = (start, start + item["durationFrames"])
    lost = _lost(before, (first, first + now["durationFrames"]))
    if not lost:
        return {"verified": True, "tokenIds": [], "text": ""}
    words = word_frames(timing, rate)
    if not words:
        return unverified
    gone = []
    for index, (token, text, begin, known_end) in enumerate(words):
        following = words[index + 1][2] if index + 1 < len(words) else before[1]
        a, b = max(begin, before[0]), min(known_end or following, before[1])
        if b <= a:
            continue  # An earlier accepted cut already left this word out.
        cut = sum(max(0, min(b, y) - max(a, x)) for x, y in lost)
        kept = b - a - cut
        if kept <= EDGE and kept < cut:
            gone.append((token, text))
        elif cut > EDGE or cut >= kept:
            return unverified  # Part of this word still plays.
    return {
        "verified": True,
        "tokenIds": [token for token, _ in gone],
        "text": " ".join(text for _, text in gone),
    }


def older_read(observation: Mapping[str, Any]) -> Json:
    """A saved read, with what one made before #2067 can't show marked unreadable.

    It never recorded whether a clip is turned on, so it can't prove that what is
    left of a trimmed clip still plays. ``enabledUnread`` says so for the whole read.
    """
    trims = {"durationFrames", "sourceStartFrame", "sourceEndFrame"}
    items = [i for row in observation["rows"] for i in row["items"]]
    unread = any("enabled" not in i and "removed" not in i["status"] for i in items)
    return {
        **observation,
        **({"enabledUnread": True} if unread else {}),
        "rows": [
            {
                **row,
                "items": [
                    {**item, "enabled": None}
                    if "enabled" not in item and trims & item.get("changes", {}).keys()
                    else item
                    for item in row["items"]
                ],
            }
            for row in observation["rows"]
        ],
    }


def narration_changes(
    case: Mapping[str, Any],
    seen: Mapping[str, Mapping[str, Any]],
    alive: Sequence[str],
) -> dict[str, Json]:
    """Rows whose narration changed in Resolve, and which words went with it."""
    events = {
        e["eventId"]: e
        for e in case["baselineManifest"]["events"]
        if e["kind"] == "narration"
    }
    timing = case.get("baselineWordTiming", {})
    # The abbreviated harbour fixtures use a 24 fps spine.
    spine = case["baselineManifest"].get("timeline", {})
    fps = spine.get("frameRate", {"numerator": 24, "denominator": 1})
    rate = Fraction(fps["numerator"], fps["denominator"])
    out: dict[str, Json] = {}
    for row in case["baselineMap"]["rows"]:
        key = row["rowId"]
        for item in row["items"]:
            event = events.get(item["eventId"])
            if event is None or key not in alive:
                continue
            source = event.get("sourceRange") or {"startFrame": 0}
            change = _changed(
                item,
                seen.get(item["resolveItemId"], {"status": ["unchanged"]}),
                source["startFrame"],
                timing.get(key),
                rate,
            )
            if change:
                out[key] = change
    return out


def still_playing(
    case: Mapping[str, Any], cut: Sequence[str], added: Sequence[Mapping[str, Any]]
) -> set[str]:
    """Rows whose cut words may still be heard in a piece placed elsewhere."""
    narration = {
        e["eventId"]
        for e in case["baselineManifest"]["events"]
        if e["kind"] == "narration"
    }
    sounds = [e["item"] for e in added if e["item"].get("trackKind") == "audio"]
    return {
        row["rowId"]
        for row in case["baselineMap"]["rows"]
        for item in row["items"]
        if row["rowId"] in cut
        and item["eventId"] in narration
        # Either ID missing means nobody can say it isn't the same recording.
        and any(
            not item.get("mediaId") or s.get("mediaId") in (None, item["mediaId"])
            for s in sounds
        )
    }


def unexplained_speech(
    case: Mapping[str, Any], added: Sequence[Mapping[str, Any]]
) -> list[Mapping[str, Any]]:
    """Sound added on the narration track that isn't a new picture's own sound."""
    narration = {
        e["eventId"]
        for e in case["baselineManifest"]["events"]
        if e["kind"] == "narration"
    }
    tracks = {
        i["trackIndex"]
        for r in case["baselineMap"]["rows"]
        for i in r["items"]
        if i["eventId"] in narration
    }
    pictures = {
        (e["item"].get("mediaId"), e["item"]["startFrame"])
        for e in added
        if e["item"].get("trackKind") == "video" and e["item"].get("mediaId")
    }
    return [
        e
        for e in added
        if e["item"].get("trackKind") == "audio"
        and e["item"].get("trackIndex") in tracks
        and (e["item"].get("mediaId"), e["item"]["startFrame"]) not in pictures
    ]
