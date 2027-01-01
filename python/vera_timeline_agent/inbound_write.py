"""Apply one completed inbound review to a frozen script, in card order."""

import json
import subprocess
from collections.abc import Mapping
from copy import deepcopy
from fractions import Fraction
from math import ceil
from pathlib import Path
from typing import Any, NamedTuple
from uuid import NAMESPACE_URL, uuid5

from .observe_timeline_cli import _source_length
from .review_gap_row import (
    GAP_ROW_CONFLICT,
    _clip,
    _wordless,
    gap_row_starts,
    gap_row_state,
)
from .review_target_rules import (
    _events_by_row,
    _kinds,
    _runs,
    inbound_review,
    resolve_changes,
    script_changes,
)
from .review_transitions import settle_transitions, write_transition
from .v2_package import _compiler_hash

Json = dict[str, Any]
_WORD_CUTS = (
    Path(__file__).resolve().parents[2]
    / "packages/contracts/src/review-word-cuts-cli.ts"
)
_BOUNDS = ("narrationSourceStartFrame", "narrationFrames", "narrationAudioHash")


def _clip_key(event: Json) -> str:
    # A still credit's event ID holds its absolute frames, so name its picture.
    credit = event.get("stillCredit")
    return f"credit:{credit['pictureEventId']}" if credit else str(event["eventId"])


def _clip_content(event: Json) -> tuple[Any, ...]:
    """What a native cut cannot carry: a clip's look, level and sound in point.

    The compiler gives source sound no delivered range, so its new in point
    cannot be placed in the file Resolve already has.
    """
    sound = event.get("audio") or {}
    return (
        event["kind"],
        event["provenance"].get("originalSourceHash"),
        (event.get("resolveClip") or {}).get("mediaId"),
        (event.get("stillCredit") or {}).get("text"),
        *(sound.get(k) for k in ("audioPolicy", "gainDb", "streamIndex")),
        (sound.get("sampleRange") or {}).get("startFrame"),
        *(
            repr(event.get(k))
            for k in (
                "pictureTreatment",
                "youtubePageComposite",
                "pageSpotlight",
                "lowerThird",
                "quoteBox",
                "table",
            )
        ),
    )


def _file_end(event: Json) -> int:
    """The last source frame known to exist in the file Resolve was given."""
    provenance = event["provenance"]
    original = provenance.get("originalSourceHash")
    if original and original == provenance.get("deliveredSourceHash"):
        # The original itself was delivered, not a file cut to this clip.
        frames = event["sourceTimeMapping"]["sourceFrameMap"]
        return int(frames["decodedPackageFrameCount"])
    return int(event["sourceRange"]["endFrame"])


def _placements(manifest: Json, row: str) -> dict[str, list[Json]]:
    """One row's clips by identity, placed relative to the row's narration."""
    events = _events_by_row(manifest).get(row, [])
    starts = [
        e["recordRange"]["startFrame"] for e in events if e["kind"] == "narration"
    ]
    start = min(starts or [e["recordRange"]["startFrame"] for e in events], default=0)
    tracks = {t["id"]: t.get("index") for t in manifest.get("tracks", [])}
    out: dict[str, list[Json]] = {}
    for event in events:
        if event["kind"] == "narration":
            continue
        span, source = event["recordRange"], event.get("sourceRange")
        mapping = event.get("sourceTimeMapping") or {}
        origin = mapping.get("sourceOrigin", {"numerator": 0, "denominator": 1})
        rate = mapping.get("deliveredRate", {"numerator": 0, "denominator": 1})
        out.setdefault(_clip_key(event), []).append(
            {
                "content": _clip_content(event),
                "offset": span["startFrame"] - start,
                "duration": span["endFrame"] - span["startFrame"],
                "track": (event["trackId"], tracks.get(event["trackId"])),
                "source": source and (source["startFrame"], source["endFrame"]),
                "fileEnd": source and _file_end(event),
                # Where frame 0 of the prepared file sits in its original.
                "origin": Fraction(origin["numerator"], origin["denominator"]),
                "rate": Fraction(rate["numerator"], rate["denominator"]),
            }
        )
    return out


def _retimed(item: Json, old: Json, new: Json) -> Json:
    """The saved native clip, moved and trimmed as the script now has it."""
    if old["content"] != new["content"] or bool(old["source"]) != bool(new["source"]):
        raise ValueError(
            "Cannot combine: the script changed a clip's look, sound or media"
        )
    longer = new["duration"] - old["duration"]
    edit = {
        "offset": new["offset"] - old["offset"],
        "durationFrames": item["durationFrames"] + longer,
    }
    if new["track"] != old["track"]:
        if new["track"][1] is None:
            raise ValueError("Cannot combine: a clip moved to an unknown track")
        edit["trackIndex"] = new["track"][1]
    if item.get("sourceStartFrame") is None or item.get("sourceEndFrame") is None:
        return edit
    head = more = 0
    if old["source"]:
        if old["rate"] != new["rate"]:
            raise ValueError("Cannot combine: a clip's prepared frame rate changed")
        # A new in point can also be a new prepared file. Resolve still has the
        # old one, so count in its frames, rounding up as the compiler does.
        head = ceil((new["origin"] - old["origin"]) * old["rate"])
        head += new["source"][0] - old["source"][0]
        used = new["source"][1] - new["source"][0]
        more = used - (old["source"][1] - old["source"][0])
        first = old["source"][0] + head
        if first < 0 or ((head or more) and first + used > old["fileEnd"]):
            raise ValueError(
                "Cannot combine: a clip needs more source than Resolve's file has"
            )
    length = _source_length(item)
    if not more and length == item["durationFrames"]:
        # Stills and slates have no authored source length to follow.
        more = longer
    if head or more:
        edit["sourceStartFrame"] = item["sourceStartFrame"] + head
        edit["sourceEndFrame"] = edit["sourceStartFrame"] + length + more
    return edit


def _script_beds(case: Json, resolve_beds: Mapping[str, str]) -> set[str]:
    """Music the script changed, including a bed that only follows its rows."""
    beds = set(script_changes(case)["music"])

    def lengths(manifest: Json) -> dict[str, int]:
        return {
            e["eventId"]: e["recordRange"]["endFrame"] - e["recordRange"]["startFrame"]
            for e in manifest["events"]
            if e["kind"] == "music"
        }

    before = lengths(case["baselineManifest"])
    after = lengths(case["currentManifest"])
    beds |= {bed for bed in before if before[bed] != after.get(bed)}
    return beds - resolve_beds.keys()


def _narration_length(manifest: Json, row: str) -> int:
    return sum(
        e["recordRange"]["endFrame"] - e["recordRange"]["startFrame"]
        for e in _events_by_row(manifest).get(row, [])
        if e["kind"] == "narration"
    )


class _Recording(NamedTuple):
    """The narration audio one row plays in the build under review.

    By content, not by event or asset ID: each row revision gets new ones for
    the same audio.
    """

    audio: str | None = None
    start: int = 0
    # Older builds cut any recording with a trim that did not name its own.
    unsure: bool = False


def _recording(manifest: Json, row: str, built_from: Json) -> _Recording:
    cut = built_from.get("resolveCut", {})
    unsure = "narrationAudioHash" not in cut and bool(cut.keys() & set(_BOUNDS))
    for event in _events_by_row(manifest).get(row, []):
        if event["kind"] == "narration":
            source = event.get("sourceRange") or {"startFrame": 0}
            audio = event["provenance"].get("deliveredSourceHash")
            return _Recording(audio, source["startFrame"], unsure)
    return _Recording()


def _refuse_overlap(clips: list[Json]) -> None:
    """Two compatible changes can still put two clips in one place."""
    ends: dict[tuple[str, int], int] = {}
    for clip in sorted(clips, key=lambda c: int(c["offset"])):
        track = clip["trackKind"], clip["trackIndex"]
        if clip["offset"] < ends.get(track, clip["offset"]):
            raise ValueError("Cannot combine: two clips would overlap on one track")
        ends[track] = clip["offset"] + clip["durationFrames"]


def _script_edits(case: Json, row: str, saved: Json, changed_beds: set[str]) -> Json:
    """The script's own clip timing in one row, by Resolve item, for Combine.

    ``None`` drops the clip. Compiled event IDs are the identity: a clip that
    has none in common with the build, or shares one, is refused, not matched.
    """
    before = _placements(case["baselineManifest"], row)
    after = _placements(case["currentManifest"], row)
    if after.keys() - before.keys():
        raise ValueError(
            "Cannot combine: the script added a clip Resolve does not have"
        )
    keys = {e["eventId"]: _clip_key(e) for e in case["baselineManifest"]["events"]}
    kinds = _kinds(case["baselineManifest"])
    authored_beds = {
        e["eventId"] for e in case["baselineManifest"]["events"] if e["kind"] == "music"
    }
    edits: Json = {}
    for item in saved["items"]:
        event = item["eventId"]
        if event in changed_beds:
            if event not in authored_beds:
                raise ValueError("Cannot combine: the script changed a native bed")
            # Its authored span stays in the script and plays instead.
            edits[item["resolveItemId"]] = None
        if kinds[event] in ("music", "narration"):
            continue
        old, new = before[keys[event]], after.get(keys[event], [])
        if not new:
            edits[item["resolveItemId"]] = None
        elif len(old) == len(new) == 1:
            if old != new:
                edits[item["resolveItemId"]] = _retimed(item, old[0], new[0])
        elif sorted(map(repr, old)) != sorted(map(repr, new)):
            raise ValueError("Cannot combine: two clips share one identity")
    return edits


def _cut(
    saved: Json,
    start: int,
    seen: Json,
    history: Json,
    kinds: Json,
    recording: _Recording,
    prior: Json | None = None,
    edits: Json | None = None,
) -> Json:
    """Rebuild one row's cut from the build, Resolve's changes and the script's.

    ``prior`` is the cut the row already had and ``recording`` what its build
    plays. Earlier narration bounds stay unless Resolve changed the narration,
    because the build alone cannot tell an accepted bound from the natural
    length. Bounds are always saved with the recording they were measured on,
    and the compiler applies them to no other. Bounds saved before that was
    recorded stay unnamed: naming one now would be a guess that could cut words.
    For the same reason a new trim over them keeps only the edges Resolve moved.
    """
    clips: list[Json] = []
    cut: Json = {"clips": clips}
    audio = recording.audio
    if prior and prior.get("narrationAudioHash", audio) == audio:
        cut.update({bound: prior[bound] for bound in _BOUNDS if bound in prior})
    for before in saved["items"]:
        key = before["resolveItemId"]
        delta = seen[key]
        edit = (edits or {}).get(key, {})
        if "removed" in delta["status"] or edit is None:
            continue
        item = dict(before)
        for field, change in delta.get("changes", {}).items():
            item[field] = change["after"]
        if key in history.get("framing", {}):
            item["framing"] = history["framing"][key]["after"]
        if edit:
            if delta.get("changes", {}).keys() - {"startFrame"}:
                raise ValueError("Cannot combine: both sides changed one clip")
            item.update(edit, startFrame=item["startFrame"] + edit["offset"])
        if kinds[before["eventId"]] == "narration":
            # A head trim moves the source in point as well as the length.
            # Keep both, or the build would replay the cut head.
            head = item.get("sourceStartFrame")
            slipped = head is not None and head != before.get("sourceStartFrame", 0)
            if slipped or item["durationFrames"] != before["durationFrames"]:
                for bound in _BOUNDS:
                    cut.pop(bound, None)
                first = head if slipped else recording.start
                end = first + item["durationFrames"]
                if slipped or (first and not recording.unsure):
                    cut["narrationSourceStartFrame"] = first
                else:
                    first = 0
                old_end = recording.start + before["durationFrames"]
                if end != old_end or not recording.unsure:
                    cut["narrationFrames"] = end - first
                if audio:
                    cut["narrationAudioHash"] = audio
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


def _shortened_wordless_frames(
    *, old_boundary: int, new_boundary: int, old_tail: int, new_tail: int
) -> int | None:
    """Return a proved shorter row duration, not merely a shorter clip."""
    if not (0 < new_tail < old_tail <= old_boundary):
        return None
    if not (new_tail <= new_boundary < old_boundary):
        return None
    if old_boundary - new_boundary > old_tail - new_tail:
        return None
    return new_boundary


def _wordless_duration_ms(frames: int, rate: Json) -> int:
    """Invert the compiler's ceil conversion for a positive record span."""
    n, d = rate.get("numerator"), rate.get("denominator")
    if type(frames) is not int or type(n) is not int or type(d) is not int:
        raise ValueError("Invalid wordless duration or frame rate")
    if not all(0 < v <= 2**53 - 1 for v in (frames, n, d)):
        raise ValueError("Invalid wordless duration or frame rate")
    denominator = 1000 * d
    ms: int = frames * denominator // n
    if not 0 < ms <= 2**53 - 1 or (ms * n + denominator - 1) // denominator != frames:
        raise ValueError("Wordless duration cannot be represented exactly")
    return ms


def _persist_wordless_boundary(
    case: Json,
    block: Json,
    prior: Json,
    blocks: list[Json],
    baseline: Json,
    saved: dict[str, Json],
    seen: Json,
    kinds: Json,
    changes: Json,
) -> None:
    """Shorten a simple native hold only when its surviving successor proves it."""
    key = block["id"]
    base = baseline.get(key, {})
    for candidate in (base, prior):
        timing = candidate.get("visualOnlyTiming") or {}
        if (
            candidate.get("type") != "visual_only"
            or candidate.get("payload", {}).get("pictureKind")
            != "intentional_placeholder"
            or candidate.get("additionalVisuals")
            or set(timing) != {"kind", "durationOverrideMs"}
            or timing["kind"] != "visual_only"
            or type(timing["durationOverrideMs"]) is not int
            or timing["durationOverrideMs"] <= 0
            or not candidate.get("resolveCut", {}).get("clips")
        ):
            return
    if (
        prior["visualOnlyTiming"] != base["visualOnlyTiming"]
        or prior["resolveCut"] != base["resolveCut"]
    ):
        return

    def successor(order: list[str]) -> str | None:
        if key not in order:
            return None
        i = order.index(key) + 1
        return order[i] if i < len(order) else None

    def program(rows: list[Json]) -> list[str]:
        return [b["id"] for b in rows if b["type"] != "section"]

    following = successor(changes["order"])
    if (
        following is None
        or following != successor(changes["nowOrder"])
        or following != successor(program(list(baseline.values())))
        or following != successor(program(blocks))
        or following
        != successor(program(case["currentDocument"]["activeDraft"]["blocks"]))
        or baseline.get(following, {}).get("type") != "narration"
        or next((b for b in blocks if b["id"] == following), None)
        != baseline[following]
        or following in changes["edited"]
        or key in changes["moved"]
        or following in changes["moved"]
        or any(
            e.get("after") == key and e["kind"] == "new-row" for e in changes["added"]
        )
    ):
        return

    def observed(item: Json, allowed: set[str]) -> Json | None:
        delta = seen.get(item["resolveItemId"])
        if (
            not delta
            or delta.get("eventId") != item["eventId"]
            or delta.get("offline")
            or delta.get("cannotRead")
            or delta.get("enabled", True) is not True
            or set(delta["status"]) - {"unchanged", "moved", "trimmed"}
            or set(delta.get("changes", {})) - allowed
        ):
            return None
        result = dict(item)
        for field, change in delta.get("changes", {}).items():
            if change["before"] != item.get(field):
                return None
            result[field] = change["after"]
        return result

    # One unchanged narration anchor, not the extent of an overhanging picture.
    words = [
        i for i in saved[following]["items"] if kinds.get(i["eventId"]) == "narration"
    ]
    if len(words) != 1:
        return
    voice = words[0]
    now_voice = observed(voice, {"startFrame"})
    if now_voice is None or now_voice["startFrame"] != changes["starts"].get(following):
        return

    items = saved[key]["items"]
    if not items or any(kinds.get(i["eventId"]) != "resolve_clip" for i in items):
        return
    old_origin = saved[key]["startFrame"]
    new_origin = changes["starts"][key]
    if min(i["startFrame"] for i in items) != old_origin:
        return
    old_boundary = voice["startFrame"] - old_origin
    new_boundary = now_voice["startFrame"] - new_origin

    # Match the saved and final physical clips to the selected prior cut. A
    # linked audio/video pair contributes its maximum end, never its sum.
    def geometry(clip: Json) -> tuple[Any, ...]:
        return tuple(
            clip.get(f)
            for f in ("mediaId", "trackKind", "trackIndex", "offset", "durationFrames")
        )

    old_clips = [_clip(i, old_origin) for i in items]
    if sorted(map(geometry, old_clips), key=repr) != sorted(
        map(geometry, prior["resolveCut"]["clips"]), key=repr
    ):
        return
    new_clips: list[Json] = []
    for item in items:
        after = observed(item, {"startFrame", "durationFrames", "sourceEndFrame"})
        if (
            after is None
            or after["startFrame"] - new_origin != item["startFrame"] - old_origin
            or not 0 < after["durationFrames"] <= item["durationFrames"]
            or item["durationFrames"] - after["durationFrames"]
            != _source_length(item) - _source_length(after)
        ):
            return
        new_clips.append(_clip(after, new_origin))
    final = block["resolveCut"]["clips"]
    if sorted(map(geometry, new_clips), key=repr) != sorted(
        map(geometry, final), key=repr
    ):
        return
    old_tail = max(c["offset"] + c["durationFrames"] for c in old_clips)
    new_tail = max(c["offset"] + c["durationFrames"] for c in final)
    frames = _shortened_wordless_frames(
        old_boundary=old_boundary,
        new_boundary=new_boundary,
        old_tail=old_tail,
        new_tail=new_tail,
    )
    if frames is None:
        return
    rate = (
        case["baselineManifest"]
        .get("timeline", {})
        .get("frameRate", {"numerator": 24, "denominator": 1})
    )
    try:
        ms = _wordless_duration_ms(frames, rate)
    except ValueError:
        return  # An unrepresentable boundary must not silently round.
    old_ms = prior["visualOnlyTiming"]["durationOverrideMs"]
    if (
        ceil(Fraction(old_ms * rate["numerator"], 1000 * rate["denominator"]))
        != old_boundary
    ):
        return
    block["visualOnlyTiming"]["durationOverrideMs"] = ms


def _removed_beds(case: Json, rows: list[str], seen: Json) -> set[str]:
    """Authored music spans whose native bed left Resolve with these rows."""
    ids = {
        i["eventId"]: i["resolveItemId"]
        for r in case["baselineMap"]["rows"]
        for i in r["items"]
    }
    gone = set()
    for e in case["baselineManifest"]["events"]:
        if e["kind"] not in {"music", "row_audio"} or "music" not in e:
            continue
        if e["provenance"]["blockId"] not in rows:
            continue
        now = seen.get(ids.get(e["eventId"], ""))
        if now is None or "removed" in now.get("status", ()):
            gone.add(e["music"]["spanId"])
    return gone


_ROW_LINK_KEYS = {
    "afterBlockId",
    "afterRowId",
    "beforeBlockId",
    "beforeRowId",
    "blockId",
    "endRowId",
    "fromRowId",
    "previousEndRowId",
    "rowId",
    "sequenceId",
    "startRowId",
    "toRowId",
}


def _retarget_row_links(value: Any, replacements: Mapping[str, str]) -> None:
    """Keep word anchors and row-level links attached after a row is absorbed."""
    if isinstance(value, list):
        for child in value:
            _retarget_row_links(child, replacements)
    elif isinstance(value, dict):
        for key, child in list(value.items()):
            if key in _ROW_LINK_KEYS and isinstance(child, str):
                value[key] = replacements.get(child, child)
            elif key == "rowIds" and isinstance(child, list):
                value[key] = [replacements.get(row, row) for row in child]
            else:
                _retarget_row_links(child, replacements)


def _spoken_token(row: Json) -> Json | None:
    return next(
        (token for token in row.get("tokens", []) if token.get("spoken") is not False),
        None,
    )


# What the editor chose about presenter takes, saved on narration rows. A
# Resolve edit says nothing about these, so accepting one never changes them.
_PRESENTER_FIELDS = (
    "presenterReadings",
    "presenterPickups",
    "presenterCuts",
    "presenterShortlist",
    "presenterRemoved",
)


def _append_presenter_choices(owner: Json, source: Json) -> None:
    """Add the choices ``owner`` does not hold yet; an empty list is never written."""
    for field in _PRESENTER_FIELDS:
        held = {item["id"] for item in owner.get(field, [])}
        added = [item for item in source.get(field, []) if item["id"] not in held]
        if added:
            owner.setdefault(field, []).extend(deepcopy(added))


def _baseline_row(baseline: Json, current: Json, document: Json) -> Json:
    """The frozen row Resolve was built from, with the take choices of today."""
    _assert_restore_words_available(baseline, document)
    row: Json = deepcopy(baseline)
    for field in _PRESENTER_FIELDS:
        row.pop(field, None)
    _append_presenter_choices(row, current)
    return row


def _stashed_rows(document: Json) -> list[Json]:
    return [row for bundle in document.get("stash", []) for row in bundle["rows"]]


def _token_ids(row: Json) -> set[str]:
    return {token["id"] for token in row.get("tokens", [])}


def _assert_restore_words_available(baseline: Json, document: Json) -> None:
    """A frozen row may replace itself, but not reclaim another row's words."""
    words = _token_ids(baseline)
    for row in document["activeDraft"]["blocks"]:
        if row["id"] != baseline["id"] and words & _token_ids(row):
            raise ValueError(
                "Cannot restore this row: its words are already in another script row"
            )
    for row in _stashed_rows(document):
        if row["id"] == baseline["id"] or words & _token_ids(row):
            raise ValueError("Cannot restore this row: it or its words are in Stash")


def _assert_unique_row_words(document: Json) -> None:
    """Check owned identities, not historical presenter anchors or references."""
    seen: set[str] = set()
    for row in document["activeDraft"]["blocks"] + _stashed_rows(document):
        for identity in [row["id"], *(token["id"] for token in row.get("tokens", []))]:
            if identity in seen:
                raise ValueError(
                    f"Cannot reconcile duplicate row/token identity: {identity}"
                )
            seen.add(identity)


def _restored_row(case: Json, document: Json, key: str) -> Json:
    """The frozen row of one the script deleted, with the take choices of today.

    Deleting the row, or clearing it down to its pictures, moved its choices to
    ``presenterRemoved`` of a row nearby. Those can be newer than the build's, so
    they come back instead of the build's. The build's shortlist stays: a deleted
    row's is not kept anywhere.
    """
    baseline = next(
        b for b in case["baselineDocument"]["activeDraft"]["blocks"] if b["id"] == key
    )
    _assert_restore_words_available(baseline, document)
    row: Json = deepcopy(baseline)
    if not any(
        b.get("type") == "narration"
        for b in case["currentDocument"]["activeDraft"]["blocks"]
    ):
        # No row was left to keep them, so the build has the only copy.
        return row
    lists = {
        "readings": "presenterReadings",
        "pickups": "presenterPickups",
        "cuts": "presenterCuts",
    }

    def anchors(item: Json) -> set[str]:
        if "at" in item:
            return {item["at"]["tokenId"]}
        return {item["words"]["startTokenId"], item["words"]["endTokenId"]}

    words = {token["id"] for token in baseline.get("tokens", [])}
    for field in lists.values():
        words.update(*(anchors(item) for item in row.pop(field, [])))
    row.pop("presenterRemoved", None)

    holders = document["activeDraft"]["blocks"] + [
        saved for bundle in document.get("stash", []) for saved in bundle["rows"]
    ]
    for holder in holders:
        kept = []
        for entry in holder.get("presenterRemoved", []):
            rest = dict(entry)
            for name, field in lists.items():
                items = entry.get(name, [])
                back = [item for item in items if anchors(item) & words]
                if not back:
                    continue
                rest[name] = [item for item in items if item not in back]
                if not rest[name] and name != "readings":
                    del rest[name]
                own = row.setdefault(field, [])
                for item in deepcopy(back):
                    # Two kept sentences can hold parts with one ID; keep both.
                    while any(item["id"] == other["id"] for other in own):
                        item["id"] = str(uuid5(NAMESPACE_URL, item["id"] + ":again"))
                    own.append(item)
            if rest == entry or any(rest.get(name) for name in lists):
                kept.append(rest)
        if kept:
            holder["presenterRemoved"] = kept
        elif "presenterRemoved" in holder:
            del holder["presenterRemoved"]
    return row


def _keep_removed_choices(blocks: list[Json], removed: set[str]) -> None:
    """Hand the choices of rows deleted in Resolve to the nearest row that stays."""
    for index, row in enumerate(blocks):
        if row["id"] not in removed or not any(row.get(f) for f in _PRESENTER_FIELDS):
            continue

        def stays(block: Json) -> bool:
            return block.get("type") == "narration" and block["id"] not in removed

        above = next((b for b in reversed(blocks[:index]) if stays(b)), None)
        holder = above or next((b for b in blocks[index + 1 :] if stays(b)), None)
        if holder is None:
            continue
        tokens = holder.get("tokens", [])
        entry: Json = {
            "id": str(uuid5(NAMESPACE_URL, f"{row['id']}:presenter-removed")),
            "text": row.get("text", ""),
            # A row deleted in Resolve is not retyped word by word, so its
            # sentences are kept together and matched by their readings.
            "wordMarks": "----",
            "place": {
                "afterTokenId": tokens[-1]["id"] if above and tokens else None,
                "beforeTokenId": tokens[0]["id"] if not above and tokens else None,
            },
            "readings": deepcopy(row.get("presenterReadings", [])),
        }
        for field, name in (("presenterPickups", "pickups"), ("presenterCuts", "cuts")):
            if row.get(field):
                entry[name] = deepcopy(row[field])
        kept: Json = {"presenterRemoved": list(row.get("presenterRemoved", []))}
        if len(entry) > 5 or entry["readings"]:
            kept["presenterRemoved"].append(entry)
        _append_presenter_choices(holder, kept)


def _append_merged_row(
    owner: Json, source: Json, replacements: Mapping[str, str]
) -> None:
    """Append one source row's words, identities and visuals to the survivor."""
    original_text = owner.get("text", "")
    source_text = source.get("text", "")
    separator = (
        " "
        if original_text
        and source_text
        and not original_text[-1].isspace()
        and not source_text[0].isspace()
        else ""
    )
    token_shift = len((original_text + separator).encode("utf-16-le")) // 2
    owner["text"] = original_text + separator + source_text
    owner.setdefault("tokens", []).extend(
        dict(
            token,
            startOffset=token["startOffset"] + token_shift,
            endOffset=token["endOffset"] + token_shift,
        )
        for token in source.get("tokens", [])
    )

    for field in (
        "annotations",
        "performanceBeats",
        "overlayEvents",
        "unattachedVisuals",
        "notes",
    ):
        if field in source:
            owner.setdefault(field, []).extend(deepcopy(source[field]))
    _append_presenter_choices(owner, source)

    source_sequence = source.get("primaryVisualSequence")
    if source_sequence:
        source_slots = deepcopy(source_sequence["slots"])
        target_sequence = owner.get("primaryVisualSequence")
        if target_sequence:
            first_slot = next(
                (slot for slot in source_slots if slot.get("kind") == "content"), None
            )
            if first_slot and first_slot.get("relation", {}).get("kind") == "base":
                first_slot["relation"] = {"kind": "sequential"}
                boundary = first_slot.get("boundaryBefore", {})
                if boundary.get("kind") == "row_start":
                    token = _spoken_token(source)
                    if token is None:
                        raise ValueError(
                            "Cannot anchor a merged visual sequence "
                            "without spoken words"
                        )
                    first_slot["boundaryBefore"] = {
                        "kind": "spoken_word",
                        "anchor": {
                            "blockId": owner["id"],
                            "tokenId": token["id"],
                            "affinity": "before",
                            "quotedWord": token["value"],
                            "anchorVersion": 1,
                        },
                    }
                first_slot["version"] = first_slot.get("version", 1) + 1
            _retarget_row_links(source_slots, replacements)
            target_sequence["slots"].extend(source_slots)
            target_sequence["version"] += 1
        else:
            owner["primaryVisualSequence"] = deepcopy(source_sequence)
            _retarget_row_links(owner["primaryVisualSequence"], replacements)
            owner["primaryVisualSequence"]["version"] += 1

    _retarget_row_links(owner, replacements)
    owner["version"] = owner.get("version", 0) + 1


def _as_held(
    rows: Mapping[str, Json], handed: Mapping[str, str], given: Mapping[str, Any]
) -> dict[str, Json]:
    """The build's rows, with each clip a trade dragged across in its new row.

    A clip ``given`` away one way only leaves its row. The new row gets it with
    the clips added there.
    """
    arrived: dict[str, list[Json]] = {}
    for row in rows.values():
        for item in row["items"]:
            if item["resolveItemId"] in handed:
                arrived.setdefault(handed[item["resolveItemId"]], []).append(item)
    return {
        key: {
            **row,
            "items": [
                i
                for i in row["items"]
                if i["resolveItemId"] not in handed and i["resolveItemId"] not in given
            ]
            + arrived.get(key, []),
        }
        for key, row in rows.items()
    }


def _merged_bed_ownership(
    document: Json,
    case: Json,
    covered: list[str],
    held: Mapping[str, Json],
    resolve_beds: Mapping[str, str],
    script_beds: set[str],
    edits: Json,
) -> Json:
    """Keep one representation of each authored bed in the joined cut."""
    spans = {span["id"] for span in document.get("rowAudioSpans", [])}
    if not spans:
        return edits
    # Accept takes Resolve's version of a script-changed bed; Combine
    # preserves the script's bed when Resolve has not also changed it.
    script_changed = _script_beds(case, {})
    owners = set(covered)
    authored: dict[str, str] = {}
    replaced: set[str] = set()
    for event in case["baselineManifest"]["events"]:
        if (
            event["kind"] not in {"music", "row_audio"}
            or "music" not in event
            or event["provenance"]["blockId"] not in owners
        ):
            continue
        event_id = event["eventId"]
        span_id = event["music"]["spanId"]
        if span_id not in spans:
            continue  # No authored occurrence: the native cut is its only copy.
        authored[event_id] = span_id
        if event_id not in script_beds and (
            event_id in resolve_beds or event_id in script_changed
        ):
            replaced.add(span_id)
    if replaced:
        document["rowAudioSpans"] = [
            span for span in document["rowAudioSpans"] if span["id"] not in replaced
        ]
    # Ownership-only omissions must not trigger the Combine overlap guard.
    merged_edits = dict(edits)
    for row in covered:
        for item in held[row]["items"]:
            if (span_id := authored.get(item["eventId"])) and span_id not in replaced:
                merged_edits[item["resolveItemId"]] = None
    return merged_edits


def _merged_cut(
    rows: list[str],
    owner: str,
    saved: Mapping[str, Json],
    changes: Json,
    seen: Json,
    history: Json,
    kinds: Json,
    edits: Json,
) -> tuple[Json, dict[str, list[Json]]]:
    """Keep each source row's exact Resolve cut timing in the surviving row."""
    start = changes["starts"][owner]
    merged: Json = {"clips": []}
    source_clips: dict[str, list[Json]] = {}
    for row in rows:
        row_start = changes["starts"][row]
        # The joined row gets new narration, so no earlier bounds apply to it.
        source = _cut(
            saved[row],
            row_start,
            seen,
            history,
            kinds,
            _Recording(),
            edits=edits,
        )
        shift = row_start - start
        for clip in source["clips"]:
            clip["offset"] += shift
            merged["clips"].append(clip)
            source_clips.setdefault(row, []).append(clip)
        if source.get("fulfilsRequest"):
            merged["fulfilsRequest"] = True
    return merged, source_clips


def _retarget_active_references(
    document: Json, replacements: Mapping[str, str]
) -> None:
    """Retarget only live references; parked Stash history keeps its own IDs."""
    for field in ("rowAudioSpans", "rowReferences", "rowTransitions"):
        for reference in document.get(field, []):
            _retarget_row_links(reference, replacements)
    for item in document.get("activeDraft", {}).get("supportingItems", []):
        for field in ("placement", "displayAttachment"):
            if field in item:
                _retarget_row_links(item[field], replacements)


def _cut_words(document: Json, cards: list[Json]) -> Json:
    """Take the words Resolve no longer plays out of the accepted rows.

    The script page's own text edit does it, so every highlight, cue and picture
    held by a word is settled or refused by the same rules as an ordinary edit.
    """
    cuts = [
        {
            # A merge has already put every covered row's words in the survivor.
            "rowId": card["rows"][0] if "merge" in card["kinds"] else cut["rowId"],
            "tokenIds": cut["tokenIds"],
            "editId": str(uuid5(NAMESPACE_URL, ":".join(["cut", *cut["tokenIds"]]))),
        }
        for card in cards
        for cut in card.get("cutWords", [])
    ]
    if not cuts:
        return document
    for block in document["activeDraft"]["blocks"]:
        if block["id"] in {cut["rowId"] for cut in cuts}:
            # The words are gone, so the row needs a new recording. A trim of
            # the old one would only say what the text now says.
            for bound in _BOUNDS:
                block.get("resolveCut", {}).pop(bound, None)
    done = subprocess.run(
        ["node", str(_WORD_CUTS)],
        input=json.dumps({"document": document, "cuts": cuts}),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if done.returncode != 0:
        raise ValueError("Cannot take the cut words out: the script editor stopped")
    result = json.loads(done.stdout)
    if not result["ok"]:
        raise ValueError(f"Cannot take the cut words out: {result['message']}")
    edited: Json = result["document"]
    return edited


def reconcile_script(
    original: bytes, case: Json, answers: Mapping[str, str], history: Json | None = None
) -> bytes:
    """Return replacement bytes for the caller's script transaction."""
    history = history or {}
    review = inbound_review(case, history, answers)
    if review["cannotTell"]:
        raise ValueError("Cannot reconcile a clip whose timing Resolve could not read")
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
    # Later clips in a gap go after the rows accepted from it earlier.
    starts.update(gap_row_starts(case, changes["added"], blocks))
    held = _as_held(saved, changes["handed"], changes["given"])
    structural = False
    replayed = 0
    transitions = [c for c in writes if "boundaryRows" in c]
    for card in (c for c in writes if "boundaryRows" not in c):
        keys = card["rows"]
        card_kinds = set(card["kinds"])
        edits: Json = {}  # By Resolve item, for every row of the card.
        script_beds: set[str] = set()
        if card["decision"] == "Combine both changes":
            covered = list(card.get("coveredRows", keys))
            if any(
                _narration_length(case["baselineManifest"], row)
                != _narration_length(case["currentManifest"], row)
                for row in covered[:-1]
                if "merge" in card_kinds
            ):
                # Later rows would no longer start where Resolve left them.
                raise ValueError("Cannot combine: a joined row changed length")
            script_beds = _script_beds(case, changes["music"])
            for row in covered:
                edits |= _script_edits(case, row, saved[row], script_beds)
        if card_kinds == {"new-row"}:
            entries = [e for e in changes["added"] if e["owner"] == keys[0]]
            block = _wordless(case, entries)
            start = min(e["item"]["startFrame"] for e in entries)
            state = gap_row_state(blocks, block)
            if state == "conflict":
                raise ValueError(GAP_ROW_CONFLICT)
            if state == "same":
                replayed += 1
                continue
            _insert(blocks, [block], start, starts)
            starts[block["id"]] = start
            structural = True
            continue
        if card_kinds - {
            "clips-traded",
            "row-edited",
            "inside",
            "merge",
            "music",
            "rows-moved",
            "rows-removed",
        }:
            raise ValueError("Unsupported inbound change")
        if "merge" in card_kinds:
            covered = list(card.get("coveredRows", keys))
            owner_key = keys[0]
            if owner_key not in covered:
                raise ValueError("The merge card lost its surviving row identity")
            covered = [owner_key, *(row for row in covered if row != owner_key)]
            if len(covered) < 2:
                raise ValueError("A merge requires at least two covered rows")

            current = {b["id"]: b for b in blocks}
            use_baseline = card["decision"] == "Accept Resolve" and card[
                "state"
            ].startswith("both_")
            # First, because a covered row can be the one keeping their choices.
            restored = {
                row: _restored_row(case, document, row)
                for row in covered
                if row not in current
                or (use_baseline and current[row].get("type") != "narration")
            }
            source_blocks = [
                restored[row]
                if row in restored
                else _baseline_row(baseline[row], current[row], document)
                if use_baseline
                else deepcopy(current[row])
                for row in covered
            ]
            if any(row not in saved or row not in changes["starts"] for row in covered):
                raise ValueError(
                    "A covered Resolve row is missing its saved timing map"
                )
            if any(source.get("type") != "narration" for source in source_blocks):
                raise ValueError("Only narration rows can be joined by a merge card")

            replacements = {row: owner_key for row in covered if row != owner_key}
            target_sequence_id = next(
                (
                    source["primaryVisualSequence"]["id"]
                    for source in source_blocks
                    if source.get("primaryVisualSequence")
                ),
                None,
            )
            if target_sequence_id:
                for source in source_blocks:
                    sequence = source.get("primaryVisualSequence")
                    if sequence and sequence["id"] != target_sequence_id:
                        replacements[sequence["id"]] = target_sequence_id
            owner = source_blocks[0]
            for source in source_blocks[1:]:
                _append_merged_row(owner, source, replacements)
            merged_edits = _merged_bed_ownership(
                document, case, covered, held, changes["music"], script_beds, edits
            )
            owner["resolveCut"], source_clips = _merged_cut(
                covered, owner_key, held, changes, seen, history, kinds, merged_edits
            )
            start = starts[owner_key]
            for entry in changes["added"]:
                entry_owner = entry.get("owner")
                if entry_owner not in covered:
                    continue
                top = entry["item"]
                if entry.get("dormant"):
                    affected_rows = entry.get("covers") or [entry_owner]
                    for row in affected_rows:
                        for clip in source_clips.get(row, []):
                            if (
                                clip["trackKind"] == "video"
                                and clip["trackIndex"] < top["trackIndex"]
                            ):
                                clip["dormant"] = True
                if entry.get("fulfils"):
                    owner["resolveCut"]["fulfilsRequest"] = True
                owner["resolveCut"]["clips"].append(_clip(top, start))
            if edits:
                _refuse_overlap(owner["resolveCut"]["clips"])

            owner_index = next(
                (i for i, block in enumerate(blocks) if block["id"] == owner_key), None
            )
            if owner_index is None:
                _insert(blocks, [owner], start, starts)
            else:
                blocks[owner_index] = owner
            blocks[:] = [block for block in blocks if block["id"] not in replacements]
            _retarget_active_references(document, replacements)
            structural = True
            continue
        if "rows-removed" in card_kinds:
            _keep_removed_choices(blocks, set(keys))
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
            # A row that only traded a clip with a moved one stays where it is.
            moved = [k for k in keys if k in changes["moved"]]
            # A row the script deleted is restored from the baseline. This comes
            # first, because a moved row can be the one keeping their choices.
            passages = [
                [current.get(k) or _restored_row(case, document, k) for k in run]
                for run in _runs(moved, changes["nowOrder"])
            ]
            blocks[:] = [b for b in blocks if b["id"] not in moved]
            structural = True
            for passage in passages:
                _insert(blocks, passage, starts[passage[0]["id"]], starts)
        for key in card["rows"]:
            index = next((i for i, b in enumerate(blocks) if b["id"] == key), None)
            if index is None:
                # The script deleted the row the editor changed. Accepting
                # Resolve restores it from the frozen baseline in place.
                _insert(
                    blocks, [_restored_row(case, document, key)], starts[key], starts
                )
                structural = True
                index = next(i for i, b in enumerate(blocks) if b["id"] == key)
            elif card["decision"] == "Accept Resolve" and card["state"].startswith(
                "both_"
            ):
                blocks[index] = (
                    _baseline_row(baseline[key], blocks[index], document)
                    if blocks[index].get("type") == "narration"
                    else _restored_row(case, document, key)
                )
            block = blocks[index]
            # A native bed supersedes its old authored span. Remove that
            # binding too, otherwise the compiler would play both. A bed the
            # script changed stays authored, and its native clip is dropped.
            if "rowAudioSpans" in document:
                replaced = {
                    e["music"]["spanId"]
                    for e in case["baselineManifest"]["events"]
                    if e["kind"] in {"music", "row_audio"}
                    and e["provenance"]["blockId"] == key
                    and "music" in e
                    and e["eventId"] not in script_beds
                }
                document["rowAudioSpans"] = [
                    span
                    for span in document["rowAudioSpans"]
                    if span["id"] not in replaced
                ]
            prior = dict(block)
            block["resolveCut"] = _cut(
                held[key],
                changes["starts"][key],
                seen,
                history,
                kinds,
                _recording(case["baselineManifest"], key, baseline.get(key, {})),
                prior=block.get("resolveCut"),
                edits=edits,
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
            if edits:
                _refuse_overlap(cut["clips"])
            if card_kinds == {"row-edited"}:
                _persist_wordless_boundary(
                    case, block, prior, blocks, baseline, saved, seen, kinds, changes
                )
    if replayed == len(writes):
        return original
    for card in transitions:
        write_transition(document, card["rows"][0], card["after"])
    if structural or transitions:
        settle_transitions(document, {c["rows"][0] for c in transitions if c["after"]})
    if structural:
        for index, block in enumerate(blocks):
            block["orderKey"] = f"a{index:08d}"
    document = _cut_words(document, writes)
    _assert_unique_row_words(document)
    if "liveContentHash" in document:
        del document["liveContentHash"]
        document["liveContentHash"] = _compiler_hash(document)
    return (
        json.dumps(document, sort_keys=True, ensure_ascii=False, indent=2).encode()
        + b"\n"
    )
