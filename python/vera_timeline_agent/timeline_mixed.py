"""The timeline a partial update of a length change leaves behind (#593).

Pure and SDK-free. When some changed rows are applied and others are not, the
finished timeline is neither the earlier build nor the current script: the
chosen rows have their new clips, every other row keeps its earlier clips, and
the rows after a changed length are laid out again by the chosen changes
alone. Rows can also be added, removed or moved. This module builds that
"mixed" manifest and delivery view from the earlier baseline, the current build
and the chosen rows.

The same function plans the update and reloads the baseline the update leaves,
so a later update compares against what Resolve actually holds.
"""

from __future__ import annotations

import copy
import re
from collections.abc import Collection, Iterator, Mapping, Sequence
from fractions import Fraction
from itertools import pairwise
from typing import Any, NamedTuple

from .presenter_warning_validation import _stable_compiler_id

MARKER_KIND = "script_marker"
_ENDS_EARLY = re.compile(r"ends early at timeline frame \d+; \d+ frames are uncovered")
Extents = Mapping[str, tuple[int, int]]


class MixedLayoutError(ValueError):
    """The mixed timeline cannot be described exactly. Nothing is guessed."""


class FixedFrameError(MixedLayoutError):
    """Something placed by frame belongs to no row, so it cannot follow one."""


class _Build(NamedTuple):
    """One of the two builds, and whether its rows are the chosen ones."""

    manifest: Mapping[str, Any]
    view: Mapping[str, Any]
    extents: Extents
    order: Sequence[str]
    chosen: bool
    # Music the scripts give a length of its own; None when nobody can say.
    fixed_music: Collection[str] | None


def _row_of(event: Mapping[str, Any]) -> Any:
    return event["provenance"].get("blockId")


def _owned(event: Mapping[str, Any]) -> bool:
    return _row_of(event) is not None and event["kind"] != MARKER_KIND


def _spans(event: Mapping[str, Any]) -> bool:
    """Music, ambience, effects and speech are laid from one row to another."""
    return isinstance(event.get("music"), Mapping)


def _pieces(event: Mapping[str, Any]) -> Iterator[tuple[Any, Mapping[str, int]]]:
    """Each row a clip belongs to. A quote picture can be held over several."""
    parts = event.get("quoteBackgroundParts")
    if not parts:
        yield _row_of(event), event["recordRange"]
    for part in parts or ():
        yield part["blockId"], part["recordRange"]


def row_extents(manifest: Mapping[str, Any]) -> dict[str, tuple[int, int]]:
    """Where each row's own clips sit, leaving out spanning sound and markers."""
    result: dict[str, tuple[int, int]] = {}
    for event in manifest["events"]:
        if not _owned(event) or _spans(event):
            continue
        for row, record in _pieces(event):
            first, last = result.get(row, (record["startFrame"], record["endFrame"]))
            result[row] = (
                min(first, record["startFrame"]),
                max(last, record["endFrame"]),
            )
    return result


def timeline_wide(manifest: Mapping[str, Any], view: Mapping[str, Any]) -> bool:
    """True when something here is placed by frame and belongs to no one row.

    A script marker belongs to the row it sits in, so it can follow that row.
    """
    known = {event["eventId"] for event in manifest["events"]}
    return any(_row_of(event) is None for event in manifest["events"]) or any(
        marker.get("id") not in known for marker in view.get("markers") or ()
    )


def same_timeline(
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    other_manifest: Mapping[str, Any],
    other_view: Mapping[str, Any],
) -> bool:
    """True when two descriptions place exactly the same clips and transitions."""

    def key(items: Sequence[Mapping[str, Any]], name: str) -> list[Any]:
        return sorted(items, key=lambda item: str(item[name]))

    def cuts(value: Mapping[str, Any]) -> list[dict[str, Any]]:
        # Why a transition became a plain cut is a message that names a frame
        # and the spare footage there. It places nothing.
        return [
            {field: fact for field, fact in plan.items() if field != "reason"}
            for plan in key(value.get("transitions", []), "id")
        ]

    return (
        key(manifest["events"], "eventId") == key(other_manifest["events"], "eventId")
        and key(view["events"], "id") == key(other_view["events"], "id")
        and cuts(manifest) == cuts(other_manifest)
        and view["timeline"] == other_view["timeline"]
        and key(view.get("markers") or [], "id")
        == key(other_view.get("markers") or [], "id")
    )


def _gap(extents: Extents, order: Sequence[str], left: str, right: str) -> int | None:
    """The space between two rows, or None when they are not neighbours here."""
    rows = [row for row in order if row in extents]
    if left not in extents or right not in extents:
        return None
    if rows.index(right) != rows.index(left) + 1:
        return None
    return extents[right][0] - extents[left][1]


def _open_side(extents: Extents, order: Sequence[str], row: str, step: int) -> int:
    """The space on one side of a row, which is nothing at either end."""
    rows = [value for value in order if value in extents]
    other = rows.index(row) + step
    if not 0 <= other < len(rows):
        return 0
    left, right = (rows[other], row) if step < 0 else (row, rows[other])
    return extents[right][0] - extents[left][1]


def layout(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    selected: Collection[str],
    order: Sequence[str],
    mixed_order: Sequence[str],
    current_order: Sequence[str],
) -> tuple[dict[str, int], dict[str, int]]:
    """Where each row starts and ends once only the chosen changes are made.

    A row's length is the span of its own clips; a chosen row has the current
    build's, every other row its earlier one. Neighbours keep the space they
    had. Rows that were never neighbours must have had none on those sides.
    """
    old, new = row_extents(base), row_extents(current)
    for row in selected:
        if (row in mixed_order and row not in new) or (
            row not in old and row not in new
        ):
            raise MixedLayoutError(f"row {row} is not in both builds")
    rows = [row for row in mixed_order if row in (new if row in selected else old)]
    starts: dict[str, int] = {}
    ends: dict[str, int] = {}
    first = min((start for start, _ in old.values()), default=0)
    for index, row in enumerate(rows):
        source = new if row in selected else old
        if index == 0:
            starts[row] = first
        else:
            left = rows[index - 1]
            gap = _gap(old, order, left, row)
            if gap is None:
                gap = _gap(new, current_order, left, row)
            if gap is None:
                left_new, right_new = left in selected, row in selected
                gap = 0
                if _open_side(
                    new if left_new else old,
                    current_order if left_new else order,
                    left,
                    1,
                ) or _open_side(
                    new if right_new else old,
                    current_order if right_new else order,
                    row,
                    -1,
                ):
                    raise MixedLayoutError(
                        "there is space or an overlap between these rows, so "
                        "it is not clear where they meet"
                    )
            starts[row] = ends[left] + gap
        ends[row] = starts[row] + source[row][1] - source[row][0]
    return starts, ends


def _check_gaps(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    selected: Collection[str],
    order: Sequence[str],
    current_order: Sequence[str],
) -> None:
    """A row that changes length must keep the same space after it."""
    old, new = row_extents(base), row_extents(current)
    for row in selected:
        if row not in old or row not in new:
            continue
        if new[row][1] - new[row][0] == old[row][1] - old[row][0]:
            continue  # Only a chosen row that changes length moves what follows.
        if _open_side(old, order, row, 1) != _open_side(new, current_order, row, 1):
            raise MixedLayoutError(
                "the space between this row and the row after it changed in the script"
            )


def marker_facts(manifest: Mapping[str, Any]) -> dict[str, Any]:
    """Each script marker by what it says and where it sits in its row."""
    extents = row_extents(manifest)
    facts: dict[str, Any] = {}
    for event in manifest["events"]:
        if event["kind"] != MARKER_KIND:
            continue
        frame = event["recordRange"]["startFrame"]
        home = next(
            (row for row, (first, end) in extents.items() if first <= frame < end),
            None,
        )
        facts[event["eventId"]] = (
            home,
            frame - extents[home][0] if home is not None else frame,
            _at_frame((event.get("marker") or {}).get("text"), frame, 0),
        )
    return facts


def _retarget(
    event: Mapping[str, Any], start: int, end: int, requested_end: int | None
) -> dict[str, Any]:
    """A manifest-shaped event placed at a new range."""
    value = copy.deepcopy(dict(event))
    value["recordRange"] = {
        **event["recordRange"],
        "startFrame": start,
        "endFrame": end,
    }
    if _spans(event):
        if requested_end is not None:
            value["music"] = {**event["music"], "requestedEndFrame": requested_end}
        source = event.get("sourceRange")
        if isinstance(source, Mapping) and "endFrame" in source:
            value["sourceRange"] = {
                **source,
                "endFrame": source["startFrame"] + (end - start),
            }
    return value


def _place(
    event: Mapping[str, Any],
    build: _Build,
    other: _Build,
    starts: Mapping[str, int],
    ends: Mapping[str, int],
) -> dict[str, Any]:
    """One of a row's clips, where the mixed timeline has it."""
    row, origin = _row_of(event), build.extents
    if row not in starts or row not in origin:
        raise MixedLayoutError(f"row {row} has no place in the mixed timeline")
    if _spans(event):
        return _retarget(event, *_place_span(event, build, other, starts, ends))
    if event.get("quoteBackgroundParts"):
        return _place_held_picture(event, origin, starts)
    record, shift = event["recordRange"], starts[row] - origin[row][0]
    return _retarget(
        event, record["startFrame"] + shift, record["endFrame"] + shift, None
    )


def _place_held_picture(
    event: Mapping[str, Any], origin: Extents, starts: Mapping[str, int]
) -> dict[str, Any]:
    """A quote picture held over several rows; each row's part follows it."""
    parts = []
    for part in event["quoteBackgroundParts"]:
        row, record = part["blockId"], part["recordRange"]
        if row not in starts or row not in origin:
            raise MixedLayoutError(_HELD_PICTURE)
        shift = starts[row] - origin[row][0]
        parts.append(
            {
                **part,
                "recordRange": {
                    "startFrame": record["startFrame"] + shift,
                    "endFrame": record["endFrame"] + shift,
                },
            }
        )
    if any(
        left["recordRange"]["endFrame"] != right["recordRange"]["startFrame"]
        for left, right in pairwise(parts)
    ):
        raise MixedLayoutError(_HELD_PICTURE)
    value = _retarget(
        event,
        parts[0]["recordRange"]["startFrame"],
        parts[-1]["recordRange"]["endFrame"],
        None,
    )
    value["quoteBackgroundParts"] = parts
    return value


_HELD_PICTURE = (
    "quote rows that share one picture would be split or joined. Splitting or "
    "joining a shared picture is not done in place yet, so those rows have to be "
    "updated together"
)
# Quotes with pictures of their own are refused too: neither build says which it is.
_MAY_HOLD_PICTURE = (
    "neighboring quote rows from the same research may share one picture, and "
    "neither build shows whether they would after this change, so those rows have "
    "to be updated together"
)


def _check_held_pictures(
    base: _Build,
    current: _Build,
    chosen: Collection[str],
    rows: Sequence[str],
    blocks: Sequence[str],
) -> None:
    """Refuse a choice that needs a shared quote picture neither build has."""

    def held(build: _Build) -> dict[str, Mapping[str, Any]]:
        return {
            event["eventId"]: event
            for event in build.manifest["events"]
            if event.get("quoteBackgroundParts")
        }

    def shape(event: Mapping[str, Any] | None) -> Any:
        if event is None:
            return None
        value = {k: v for k, v in event.items() if k != "recordRange"}
        value["quoteBackgroundParts"] = [
            {
                **part,
                "recordRange": part["recordRange"]["endFrame"]
                - part["recordRange"]["startFrame"],
            }
            for part in event["quoteBackgroundParts"]
        ]
        return value

    pictures = {True: held(current), False: held(base)}
    for side, events in pictures.items():
        for key, event in events.items():
            sides = {(row in chosen) == side for row, _ in _pieces(event)}
            # Rows from both builds need both to hold the very same picture.
            if len(sides) == 2 and shape(event) != shape(pictures[not side].get(key)):
                raise MixedLayoutError(_HELD_PICTURE)

    quoted: dict[str, set[Any]] = {}
    for build in (base, current):
        for event in build.manifest["events"]:
            if (_row_of(event) in chosen) == build.chosen and event.get("quoteBox"):
                source = event["quoteBox"].get("researchSourceId")
                if source is not None:
                    quoted.setdefault(_row_of(event), set()).add(source)
    for left, right in pairwise(rows):
        if (
            not quoted.get(left, set()) & quoted.get(right, set())
            or list(blocks).index(right) != list(blocks).index(left) + 1
        ):
            continue
        # The compiler may hold one picture over quotes that meet. A build in
        # which these two met shows whether it does.
        if (left in chosen) == (right in chosen):
            build = current if left in chosen else base
            shown = _gap(build.extents, build.order, left, right) is not None
        else:
            shown = any(
                {left, right} <= {row for row, _ in _pieces(event)}
                for event in pictures[True].values()
            )
        if not shown:
            raise MixedLayoutError(_MAY_HOLD_PICTURE)


def _warning_id(event: Mapping[str, Any]) -> str:
    """The compiler's own ID for the warning that a sound is too short."""
    return _stable_compiler_id(
        f"music-warning:{event['provenance'].get('documentId')}:"
        f"{event['music'].get('spanId')}:MUSIC_SOURCE_SHORTER"
    )


def _music_file(
    event: Mapping[str, Any], manifest: Mapping[str, Any]
) -> Mapping[str, Any] | None:
    return next(
        (
            source["musicAudio"]
            for source in manifest.get("sources") or ()
            if source["id"] == event["provenance"].get("sourceId")
            and "musicAudio" in source
        ),
        None,
    )


_FIXED_MUSIC = (
    "it is not clear how the script fixes this music's length, or the script "
    "gives it a length of its own, so it cannot be made longer or shorter in place"
)


def _place_span(
    event: Mapping[str, Any],
    build: _Build,
    other: _Build,
    starts: Mapping[str, int],
    ends: Mapping[str, int],
) -> tuple[int, int, int]:
    """Where music or another spanning sound starts, ends and was asked to end.

    A manifest does not say how the script pinned a sound, only where it landed.
    Its length changes only when that leaves no doubt.
    """
    row, origin, record = _row_of(event), build.extents, event["recordRange"]
    music = event["music"]
    first, last = music["startRowId"], music["endRowId"]
    actual = record["endFrame"] - record["startFrame"]
    if row != first:  # Matched to one picture, so it goes where that goes.
        shift = starts[row] - origin[row][0]
        return (
            record["startFrame"] + shift,
            record["endFrame"] + shift,
            music["requestedEndFrame"] + shift,
        )
    if not {first, last} <= origin.keys() or not {first, last} <= starts.keys():
        raise MixedLayoutError(
            "music starts or ends on a row that this change adds, removes or "
            "leaves out. Changing where music starts or ends is not done in "
            "place yet"
        )
    if starts[last] < starts[first]:
        raise MixedLayoutError("music would end before the row it starts in")
    twin = next(
        (e for e in other.manifest["events"] if e["eventId"] == event["eventId"]), None
    )
    shift = starts[first] - origin[first][0]
    start = record["startFrame"] + shift
    to_row_end = music["requestedEndFrame"] == origin[last][1]
    if to_row_end:
        requested = ends[last]
    else:
        inside = music["requestedEndFrame"] - origin[last][0]
        requested = starts[last] + inside
        # An unselected cue travels whole when its start and end rows slide
        # together. The other build's cue belongs to a later selection.
        keeps_old_cue = (
            event["kind"] == "music"
            and not build.chosen
            and shift != 0
            and starts[last] - origin[last][0] == shift
        )
        # A row taken from the other build may have its words elsewhere.
        if starts[last] + origin[last][1] - origin[last][0] != ends[last] or (
            not keeps_old_cue
            and last != first
            and twin is not None
            and last in other.extents
            and twin["music"]["requestedEndFrame"] - other.extents[last][0] != inside
        ):
            raise MixedLayoutError(
                "music ends partway through a row, and that place moves with this "
                "change or with one left out. Changing where music ends is not done "
                "in place yet, so those rows have to be updated together"
            )
    ideal = music["requestedEndFrame"] - record["startFrame"]
    length = requested - start
    if event["kind"] != "music" and length != ideal:
        raise MixedLayoutError(
            "a sound effect, ambience or speech clip runs across rows this "
            "change moves apart. Changing its length in place is not done yet"
        )
    if length <= 0:
        raise MixedLayoutError("a music span would have no length")
    # A sound pinned by its own length may have been cut off by the end.
    old_end = max(end for _, end in origin.values())
    room = max(ends.values()) - start
    if min(actual, length) > room or (
        not to_row_end
        and record["endFrame"] == old_end
        and room != old_end - record["startFrame"]
    ):
        raise MixedLayoutError(
            "a sound would be cut off differently by the end of the timeline. "
            "Changing its length in place is not done yet"
        )
    if length == ideal:
        return start, start + actual, requested

    if build.fixed_music is not None and music["spanId"] in build.fixed_music:
        raise MixedLayoutError(_FIXED_MUSIC)
    trimmed = (event.get("sourceRange") or {}).get("startFrame", 0)
    if actual == ideal:
        # The script may fix this music's length, or which end of its file is
        # used. The other build shows how it behaved when the rows changed.
        warned = any(
            e["eventId"] == _warning_id(event) for e in build.manifest["events"]
        )
        # Music of one length in both may be pinned right where a row ends.
        shown = trimmed == 0 and build.fixed_music is not None
        unlike = False
        if twin is not None:
            twin_record, twin_last = twin["recordRange"], twin["music"]["endRowId"]
            twin_trim = (twin.get("sourceRange") or {}).get("startFrame", 0)
            shown |= twin_record["endFrame"] - twin_record["startFrame"] != actual
            unlike = twin_trim != trimmed or (
                twin_last in other.extents
                and twin["music"]["requestedEndFrame"] != other.extents[twin_last][1]
            )
        if not to_row_end or warned or unlike or not shown:
            raise MixedLayoutError(_FIXED_MUSIC)
    file = _music_file(event, build.manifest)
    if file is not None:
        rate = build.manifest["timeline"]["frameRate"]
        # Like the compiler: whole frames only, and never past the file's end.
        available = (file["durationSamples"] * rate["numerator"]) // (
            file["sampleRate"] * rate["denominator"]
        ) - trimmed
        play = min(length, available)
    elif actual < ideal:
        play = min(length, actual)
    else:
        # At least as long as either build plays of it.
        played = [
            e["sourceRange"]["endFrame"] - trimmed
            for e in (event, twin)
            if e is not None
            and e.get("sourceRange")
            and e["provenance"].get("deliveredSourceHash")
            == event["provenance"].get("deliveredSourceHash")
        ]
        if length > max(played, default=actual):
            raise MixedLayoutError(
                "the build does not say how long the music file is, so the music "
                "cannot be made longer"
            )
        play = length
    if play <= 0:
        raise MixedLayoutError("a music span would have no length")
    for edge in ("fadeInFrames", "fadeOutFrames"):
        fade = music.get(edge) or 0
        # A fade of half the music or more was shortened to fit it.
        if play != actual and fade and (fade >= actual // 2 or fade > play // 2):
            raise MixedLayoutError(
                "the music is too short for its fade to stay the same at its new "
                "length. Changing a fade in place is not done yet"
            )
    return start, start + play, requested


def _music_warnings(
    events: Sequence[Mapping[str, Any]],
    builds: Sequence[_Build],
    chosen: Collection[str],
    taken: set[int],
    end: int,
) -> list[dict[str, Any]]:
    """The compiler's marker where a song runs out, for the lengths as they are.

    It sits where the sound stops, not in the row that happens to be there.
    Only one marker fits on a frame, and an author's note goes first.
    """
    result = []
    for event in sorted(filter(_spans, events), key=_warning_id):
        identity, record = _warning_id(event), event["recordRange"]
        build = next(b for b in builds if (_row_of(event) in chosen) == b.chosen)
        own = {e["eventId"]: e for e in build.manifest["events"]}
        warning = own.get(identity)
        text = ((warning or {}).get("marker") or {}).get("text") or ""
        missing = event["music"]["requestedEndFrame"] - record["endFrame"]
        frame = record["endFrame"]
        if warning is not None and not _ENDS_EARLY.search(text):
            # Another reason, at a fixed distance from the sound's start.
            before = own[event["eventId"]]["recordRange"]["startFrame"]
            shift = record["startFrame"] - before
            value = _retarget_marker(
                warning, warning["recordRange"]["startFrame"] + shift
            )
            frame = value["recordRange"]["startFrame"]
        elif missing <= 0:
            continue
        else:
            note = (
                f"ends early at timeline frame {frame}; {missing} frames are uncovered"
            )
            if warning is not None:
                value = copy.deepcopy(dict(warning))
                value["marker"]["text"] = _ENDS_EARLY.sub(note, text)
            else:
                file = _music_file(event, build.manifest)
                track = (build.manifest.get("roles") or {}).get("markerTrackId")
                if (
                    event["kind"] != "music"
                    or file is None
                    or all(t["id"] != track for t in build.manifest["tracks"])
                ):
                    continue
                value = {
                    "eventId": identity,
                    "kind": MARKER_KIND,
                    "trackId": track,
                    "trackRole": "marker",
                    "provenance": {
                        **dict.fromkeys(event["provenance"]),
                        "documentId": event["provenance"]["documentId"],
                        "blockId": event["music"]["startRowId"],
                        "compilerVersion": event["provenance"].get("compilerVersion"),
                    },
                    "sourceRange": None,
                    "sourceTimeMapping": None,
                    "preparationBindingHash": None,
                    "audio": None,
                    "marker": {
                        "supportingItemId": event["music"]["spanId"],
                        "text": f"Music file {file['displayFilename']} {note}.",
                    },
                }
            value["recordRange"] = {"startFrame": frame, "endFrame": frame + 1}
        if frame < end and frame not in taken:
            taken.add(frame)
            result.append(value)
    return result


def _markers(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    chosen: set[str],
    starts: Mapping[str, int],
    old: Extents,
    new: Extents,
    blocks: Sequence[str],
    leave_out: Collection[str],
) -> list[dict[str, Any]]:
    """The script's own markers, each following the row it sits in.

    A heading's marker opens the next row that has clips; like the compiler,
    only the last of several headings before one row has one. Any other marker
    keeps its place inside its row; a chosen row takes the current script's.
    """
    result: list[dict[str, Any]] = []
    placed: set[str] = set()
    headings = {
        _row_of(event)
        for event in base["events"]
        if event["kind"] == MARKER_KIND
        and _row_of(event) not in old
        and _row_of(event) not in new
    }
    following: dict[str, str] = {}
    upcoming: str | None = None
    for block in reversed(blocks):
        if block in starts:
            upcoming = block
        elif upcoming is not None and block in headings:
            following[block], upcoming = upcoming, None

    def home(event: Mapping[str, Any], extents: Extents) -> str | None:
        frame, own = event["recordRange"]["startFrame"], _row_of(event)
        # A note after a row's last word sits on that row's end frame.
        if own in extents and extents[own][0] <= frame <= extents[own][1]:
            return str(own)
        return next(
            (row for row in extents if extents[row][0] <= frame < extents[row][1]),
            None,
        )

    for manifest, extents, mine in ((base, old, False), (current, new, True)):
        for event in manifest["events"]:
            row = _row_of(event)
            if event["kind"] != MARKER_KIND or row is None:
                continue
            if event["eventId"] in placed or event["eventId"] in leave_out:
                continue
            if row not in old and row not in new:  # A heading, not a row.
                if mine or row not in following:
                    continue  # Nothing is left for this heading to open.
                frame = starts[following[row]]
            else:
                inside = home(event, extents)
                if inside is None:
                    if not mine:
                        raise MixedLayoutError("a script marker is outside every row")
                    continue
                if (inside in chosen) != mine or inside not in starts:
                    continue
                frame = (
                    starts[inside]
                    + event["recordRange"]["startFrame"]
                    - extents[inside][0]
                )
            placed.add(event["eventId"])
            result.append(_retarget_marker(event, frame))
    return result


def _at_frame(text: Any, before: int, after: int) -> Any:
    """A music warning names the frame it sits on; keep that true."""
    if not isinstance(text, str):
        return text
    return re.sub(rf"\bframe {before}\b", f"frame {after}", text)


def _retarget_marker(event: Mapping[str, Any], frame: int) -> dict[str, Any]:
    before = event["recordRange"]["startFrame"]
    value = copy.deepcopy(dict(event))
    value["recordRange"] = {
        **event["recordRange"],
        "startFrame": frame,
        "endFrame": frame + event["recordRange"]["endFrame"] - before,
    }
    marker = value.get("marker")
    if isinstance(marker, dict) and "text" in marker:
        marker["text"] = _at_frame(marker["text"], before, frame)
    return value


def project_mixed(
    base_manifest: Mapping[str, Any],
    base_view: Mapping[str, Any],
    current_manifest: Mapping[str, Any],
    current_view: Mapping[str, Any],
    selected: Collection[str],
    order: Sequence[str],
    *,
    current_order: Sequence[str] | None = None,
    blocks: Sequence[str] | None = None,
    fixed_music: Collection[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The earlier manifest and view with the chosen rows brought to the script.

    A chosen row takes its clips from the current build, every other row keeps
    its earlier clips, and rows follow one another in ``blocks``, the mixed
    script's block order. Spanning music keeps its settings and is stretched
    or cut to the rows it covers. When no chosen row changes length or place
    nothing moves and this is the earlier timeline with those clips swapped in.

    ``order`` and ``current_order`` are the two scripts' row orders.
    ``fixed_music`` names the music either script gives a length of its own. A
    build does not record that; without it, music that may be is not stretched.
    """
    chosen = set(selected)
    blocks = order if blocks is None else blocks
    current_order = order if current_order is None else current_order
    _check_gaps(base_manifest, current_manifest, chosen, order, current_order)
    starts, ends = layout(
        base_manifest, current_manifest, chosen, order, blocks, current_order
    )
    old, new = row_extents(base_manifest), row_extents(current_manifest)
    base = _Build(base_manifest, base_view, old, order, False, fixed_music)
    current = _Build(
        current_manifest, current_view, new, current_order, True, fixed_music
    )
    rows = list(starts)
    changed_length = {row: (starts[row], ends[row]) for row in rows} != old
    if changed_length and (
        _fixed_clips(base)
        or _fixed_clips(current)
        or any(
            event["kind"] == MARKER_KIND
            and _row_of(event) is None
            and not _cut_stays(event, old, rows, starts, ends)
            for event in base_manifest["events"]
        )
    ):
        raise FixedFrameError(
            "markers or clips that belong to no row sit at fixed frames, "
            "so a change of length is applied with every changed row together"
        )

    spans = {event["eventId"] for event in current_manifest["events"] if _spans(event)}
    if any(
        _spans(event)
        and _row_of(event) in chosen
        and _row_of(event) not in starts
        and event["eventId"] in spans
        for event in base_manifest["events"]
    ):
        raise MixedLayoutError(
            "music that the script keeps starts on a row this change removes. "
            "Changing where music starts is not done in place yet"
        )
    _check_held_pictures(base, current, chosen, rows, blocks)

    events = [
        _place(event, build, other, starts, ends)
        for build, other in ((base, current), (current, base))
        for event in build.manifest["events"]
        if _owned(event) and (_row_of(event) in chosen) == build.chosen
    ]
    if changed_length:
        _check_overlaps(events)
    # Anything no row owns stays exactly as it was in the earlier build.
    unowned = [
        copy.deepcopy(dict(event))
        for event in base_manifest["events"]
        if _row_of(event) is None
    ]
    events += unowned
    cut_notes = [event for event in unowned if event["kind"] == MARKER_KIND]

    window = dict(base_view["timeline"])
    if changed_length:
        if not rows:
            raise MixedLayoutError("the timeline would be left with no rows")
        last = rows[-1]
        build = current if last in chosen else base
        # Keep whatever follows the last row, such as a trailing gap.
        edge = (
            build.view["timeline"]["startFrame"]
            + build.view["timeline"]["durationFrames"]
        )
        tail = edge - max(end for _, end in build.extents.values())
        window["durationFrames"] = ends[last] + tail - window["startFrame"]

    # A swap that moves nothing leaves the timeline's markers alone too.
    if changed_length:
        sounds = [
            event
            for manifest in (base_manifest, current_manifest)
            for event in manifest["events"]
            if _spans(event)
        ]
        markers = cut_notes + _markers(
            base_manifest,
            current_manifest,
            chosen,
            starts,
            old,
            new,
            blocks,
            {_warning_id(event) for event in sounds},
        )
        end = max(ends.values())
        markers += _music_warnings(
            events,
            (base, current),
            chosen,
            {
                event["recordRange"]["startFrame"]
                for event in markers
                if _row_of(event) in {None, *old, *new}  # Not a heading's.
            },
            end,
        )
        frames = [event["recordRange"]["startFrame"] for event in markers]
        if len(set(frames)) != len(frames):
            raise MixedLayoutError("two script markers would land on the same frame")
        if any(frame >= end for frame in frames):
            raise MixedLayoutError("a script marker would sit past the timeline's end")
    else:
        markers = cut_notes + [
            copy.deepcopy(dict(event))
            for event in base_manifest["events"]
            if event["kind"] == MARKER_KIND and _row_of(event) is not None
        ]
    events += markers[len(cut_notes) :]
    events.sort(key=lambda e: (e["recordRange"]["startFrame"], e["eventId"]))
    by_id = {event["eventId"]: event for event in events}
    if len(by_id) != len(events):
        raise MixedLayoutError("two clips of the mixed timeline share an ID")

    view_events: list[dict[str, Any]] = []
    for shown, mine in ((base_view, False), (current_view, True)):
        for view_event in shown["events"]:
            original = view_event["v2Event"]
            if not _owned(original) or (_row_of(original) in chosen) != mine:
                continue
            target = by_id[original["eventId"]]
            record = target["recordRange"]
            value = copy.deepcopy(dict(view_event))
            length = record["endFrame"] - record["startFrame"]
            value["recordRange"] = {
                **view_event["recordRange"],
                "startFrame": record["startFrame"],
                "durationFrames": length,
            }
            if _spans(original) and isinstance(view_event.get("sourceRange"), Mapping):
                value["sourceRange"] = {
                    **view_event["sourceRange"],
                    "durationFrames": length,
                }
            value["v2Event"] = target
            if "musicTreatment" in value:
                value["musicTreatment"] = target["music"]
            view_events.append(value)
    view_events += [
        copy.deepcopy(event)
        for event in base_view["events"]
        if _row_of(event["v2Event"]) is None
    ]
    view_events.sort(key=lambda e: (e["recordRange"]["startFrame"], e["id"]))
    clips = {key for key, event in by_id.items() if event["kind"] != MARKER_KIND}
    if {event["id"] for event in view_events} != clips:
        raise MixedLayoutError("the mixed timeline's clip lists disagree")
    tracks = {track["id"] for track in base_view["tracks"]}
    if any(event["trackId"] not in tracks for event in view_events):
        raise MixedLayoutError(
            "an updated clip is on a track the timeline does not have"
        )

    view_markers = {
        marker.get("id"): marker
        for shown in (current_view, base_view)
        for marker in shown.get("markers") or ()
    }
    warned = {_warning_id(event) for event in events if _spans(event)}
    shown_markers = []
    for event in markers:
        marker = view_markers.get(event["eventId"])
        if marker is None and event["eventId"] in warned:
            # As a delivery view shows any warning about a sound.
            marker = {
                "id": event["eventId"],
                "frame": event["recordRange"]["startFrame"],
                "color": "YELLOW",
                "name": "Music warning",
                "note": None,
                "provenance": event,
            }
        if marker is None:
            continue
        frame = event["recordRange"]["startFrame"]
        moved = {**marker, "frame": frame}
        if "provenance" in marker:
            moved["provenance"] = event
        if "note" in marker:
            moved["note"] = (
                event["marker"]["text"]
                if event["eventId"] in warned
                else _at_frame(marker["note"], marker["frame"], frame)
            )
        shown_markers.append(moved)
    shown_markers += [
        dict(marker)
        for marker in base_view.get("markers") or ()
        if marker.get("id") not in {e["eventId"] for e in base_manifest["events"]}
    ]

    sources: dict[str, Any] = {}
    for build in (base, current):
        available = {source["id"]: source for source in build.view["sources"]}
        for event in build.view["events"]:
            if event["id"] not in by_id or (
                (_row_of(event["v2Event"]) in chosen) != build.chosen
            ):
                continue
            source = available[event["sourceId"]]
            earlier = sources.setdefault(source["id"], source)
            if earlier.get("contentHash") != source.get("contentHash"):
                raise MixedLayoutError(
                    "a file that several rows use has changed, so those rows have "
                    "to be updated together"
                )
            sources[source["id"]] = source
    manifest = {
        **base_manifest,
        "events": events,
        **_mixed_details(base, current, chosen, starts, events, window),
    }
    if "transitions" in base_manifest:
        manifest["transitions"] = _mixed_transitions(
            base_manifest, current_manifest, chosen, events, starts, old, new
        )
    known = {plan["id"] for plan in base_manifest.get("transitions", [])}
    placed = {row for row in chosen if row not in old} | {
        row
        for row in chosen & old.keys()
        if row in new
        and _neighbours(row, rows) != _neighbours(row, [r for r in order if r in old])
    }
    if any(
        plan["disposition"] == "apply"
        and plan["id"] not in known
        and placed & {plan.get("fromRowId"), plan["toRowId"]}
        for plan in current_manifest.get("transitions", [])
    ):
        raise MixedLayoutError(
            "the script puts a transition on this row's cut. Adding a "
            "transition in place is not done yet"
        )
    view = {
        **base_view,
        "timeline": window,
        "events": view_events,
        "sources": [sources[key] for key in sorted(sources)],
    }
    if "composition" in base_view and "composition" in manifest:
        view["composition"] = manifest["composition"]
    if "markers" in base_view:
        view["markers"] = sorted(shown_markers, key=lambda marker: marker["frame"])
    return manifest, view


def _fixed_clips(build: _Build) -> bool:
    """Whether something other than a script's cut note belongs to no row."""
    known = {event["eventId"] for event in build.manifest["events"]}
    return any(
        _row_of(event) is None and event["kind"] != MARKER_KIND
        for event in build.manifest["events"]
    ) or any(
        marker.get("id") not in known for marker in build.view.get("markers") or ()
    )


def _cut_stays(
    note: Mapping[str, Any],
    old: Extents,
    rows: Sequence[str],
    starts: Mapping[str, int],
    ends: Mapping[str, int],
) -> bool:
    """Whether the cut a note sits on is still between the same rows there."""
    frame = note["recordRange"]["startFrame"]
    return any(
        old.get(left, (None, None))[1] == old.get(right, (None, None))[0] == frame
        and ends[left] == starts[right] == frame
        for left, right in pairwise(rows)
    )


def _check_overlaps(events: Sequence[Mapping[str, Any]]) -> None:
    """The compiler blocks two sounds on one track at once; so does this."""
    tracks: dict[Any, list[tuple[int, int]]] = {}
    for event in filter(_spans, events):
        record = event["recordRange"]
        tracks.setdefault(event["trackId"], []).append(
            (record["startFrame"], record["endFrame"])
        )
    if any(
        right[0] < left[1]
        for ranges in tracks.values()
        for left, right in pairwise(sorted(ranges))
    ):
        raise MixedLayoutError("two sounds would play over each other on one track")


_FRAMES = {"startFrame", "endFrame", "resolvedRecordFrame", "recordFrame"}
_RANGES = {"rootRanges", "childRanges", "topmostAppearances", "recordRange"}


def _shifted(value: Any, shift: int) -> Any:
    """What a build notes about a row, with every timeline frame in it moved."""
    if isinstance(value, list):
        return [_shifted(item, shift) for item in value]
    if not isinstance(value, Mapping):
        return value
    result = dict(value)
    for key, item in value.items():
        if key in _FRAMES and item is not None:
            result[key] = item + shift
        elif key in _RANGES:
            result[key] = _shifted(item, shift)
    return result


def _mixed_details(
    base: _Build,
    current: _Build,
    chosen: Collection[str],
    starts: Mapping[str, int],
    events: Sequence[Mapping[str, Any]],
    window: Mapping[str, Any],
) -> dict[str, Any]:
    """What else a manifest says about its rows, for the mixed timeline.

    Only parts the earlier manifest has. Each row's come from the build its
    clips come from, moved with it.
    """
    result: dict[str, Any] = {}
    old = base.manifest
    if "timeline" in old:
        result["timeline"] = {
            **old["timeline"],
            "durationFrames": window["durationFrames"],
        }
    if "durationBasis" in old:
        result["durationBasis"] = _duration_basis(
            base, current, chosen, list(starts), events, window["durationFrames"]
        )

    sides = [(row, current if row in chosen else base) for row in starts]

    def by_row(items: str, row_of: Any) -> list[Any]:
        """One kind of note, row by row in the mixed order."""
        return [
            _shifted(item, starts[row] - build.extents[row][0])
            for row, build in sides
            for item in _part(build.manifest, items)
            if row_of(build, item) == row
        ]

    if "visualSequenceResolutions" in old:
        result["visualSequenceResolutions"] = sorted(
            by_row("visualSequenceResolutions", lambda _, item: item["blockId"]),
            key=lambda item: (item["resolvedRecordFrame"] or 0, item["sequenceId"]),
        )
    if "boundaryEvidence" in old:
        result["boundaryEvidence"] = sorted(
            by_row("boundaryEvidence", _evidence_row),
            key=lambda item: (item["resolvedRecordFrame"], item["entityId"]),
        )
    if "composition" in old:
        owners = {
            build.chosen: {e["eventId"]: _row_of(e) for e in build.manifest["events"]}
            for build in (base, current)
        }
        result["composition"] = {
            **old["composition"],
            "returns": by_row(
                "returns",
                lambda build, item: owners[build.chosen].get(item["rootEventId"]),
            ),
        }
    if "supportingItemResults" in old:
        result["supportingItemResults"] = _mixed_notes(base, current, events)

    used = {event["provenance"].get("sourceId") for event in events}
    if "sources" in old:
        pool = _pool(
            base,
            current,
            "sources",
            "id",
            used,
            {event["provenance"].get("sourceId") for event in old["events"]},
            {
                event["provenance"].get("sourceId")
                for event in current.manifest["events"]
                if _row_of(event) in chosen
            },
        )
        result["sources"] = sorted(pool, key=lambda source: source["id"])
    if "preparationBindings" in old:

        def prepared(manifest: Mapping[str, Any]) -> set[Any]:
            return {
                item.get("preparationRequirementKey")
                for name in ("sources", "visualSequenceResolutions")
                for item in manifest.get(name) or ()
            }

        keys, earlier = prepared({**old, **result}), prepared(old)
        result["preparationBindings"] = _pool(
            base,
            current,
            "preparationBindings",
            "requirementKey",
            keys,
            earlier,
            keys - earlier,
        )
    return result


def _part(manifest: Mapping[str, Any], name: str) -> Sequence[Any]:
    if name == "returns":
        return (manifest.get("composition") or {}).get("returns") or ()
    return manifest.get(name) or ()


def _pool(
    base: _Build,
    current: _Build,
    name: str,
    key: str,
    used: Collection[Any],
    known: Collection[Any],
    from_current: Collection[Any],
) -> list[Any]:
    """The earlier build's records and the current ones that are now in use.

    A record that was in use and no longer is goes; one the earlier build
    listed without using it stays.
    """
    pool = {
        item[key]: item
        for item in base.manifest.get(name) or ()
        if item[key] in used or item[key] not in known
    }
    for item in current.manifest.get(name) or ():
        if item[key] in used and (item[key] in from_current or item[key] not in pool):
            pool[item[key]] = item
    return list(pool.values())


def _evidence_row(build: _Build, item: Mapping[str, Any]) -> str | None:
    """The row a word's timing belongs to.

    It is measured from the row's start, so the start follows from it exactly.
    """

    def exact(value: Mapping[str, int]) -> Fraction:
        return Fraction(value["numerator"], value["denominator"])

    rate = exact(build.manifest["timeline"]["frameRate"])
    inside = (exact(item["inputTime"]) + exact(item["delta"])) * rate
    first = item["resolvedRecordFrame"] - inside
    return next((row for row, (at, _) in build.extents.items() if at == first), None)


def _mixed_notes(
    base: _Build, current: _Build, events: Sequence[Mapping[str, Any]]
) -> list[Any]:
    """What became of each supporting item, with its note's frame as it is now."""
    placed = {
        event["marker"]["supportingItemId"]: event
        for event in events
        if event["kind"] == MARKER_KIND and event.get("marker")
    }
    result = {item["itemId"]: item for item in base.manifest["supportingItemResults"]}
    earlier = {event["eventId"] for event in base.manifest["events"]}
    for item in current.manifest.get("supportingItemResults") or ():
        event = placed.get(item["itemId"])
        if event is not None and event["eventId"] not in earlier:
            result[item["itemId"]] = item
    return [
        item
        if item["recordRange"] is None
        else {**item, "recordRange": placed[key]["recordRange"]}
        if key in placed
        else {
            **item,
            "disposition": "unplaced",
            "recordRange": None,
            "reason": "The row this note was on is not in the timeline.",
        }
        for key, item in result.items()
    ]


def _duration_basis(
    base: _Build,
    current: _Build,
    chosen: Collection[str],
    rows: Sequence[str],
    events: Sequence[Mapping[str, Any]],
    length: int,
) -> dict[str, Any]:
    """What gives the timeline its length, as the compiler describes it."""
    value = {
        **base.manifest["durationBasis"],
        "entityId": rows[0] if rows else base.manifest["durationBasis"]["entityId"],
        "recordFrames": length,
        "sourceRange": None,
        "narrationTimingMapHash": None,
    }
    spoken = next((event for event in events if event["kind"] == "narration"), None)
    if spoken is not None:
        return {
            **value,
            "kind": "narration_spine",
            "narrationTimingMapHash": spoken["provenance"].get("timingMapHash"),
        }
    if len(rows) == 1:
        build = current if rows[0] in chosen else base
        if len(build.extents) == 1:
            return {**build.manifest["durationBasis"], "recordFrames": length}
        if any(
            event["kind"] == "primary_visual"
            and (event.get("pictureTreatment") or {}).get("kind") != "still_frame"
            for event in events
        ):
            raise MixedLayoutError(
                "only one video clip would be left, and the build does not say "
                "how much of it the script asks for"
            )
    return {**value, "kind": "visual_only_duration"}


def _neighbours(row: str, order: Sequence[str]) -> tuple[str | None, str | None]:
    index = order.index(row)
    return (
        order[index - 1] if index else None,
        order[index + 1] if index + 1 < len(order) else None,
    )


def _counterpart(
    event_id: str,
    from_manifest: Mapping[str, Any],
    row: str,
    events: Sequence[Mapping[str, Any]],
    *,
    outgoing: bool,
) -> str:
    """The mixed timeline's clip that stands for one of a transition's clips."""
    if any(event["eventId"] == event_id for event in events):
        return event_id
    wanted = next(e for e in from_manifest["events"] if e["eventId"] == event_id)
    found = [
        event
        for event in events
        if _row_of(event) == row
        and event["trackId"] == wanted["trackId"]
        and event["kind"] == wanted["kind"]
    ]
    if not found:
        raise MixedLayoutError("a transition's clip has no counterpart in the update")
    edge = "endFrame" if outgoing else "startFrame"
    chosen = (max if outgoing else min)(found, key=lambda e: e["recordRange"][edge])
    return str(chosen["eventId"])


def _mixed_transitions(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    chosen: set[str],
    events: Sequence[Mapping[str, Any]],
    starts: Mapping[str, int],
    old: Extents,
    new: Extents,
) -> list[dict[str, Any]]:
    """Each script transition, kept at its cut in the mixed timeline.

    A transition is rewritten from the current script only when both rows of
    its cut are chosen; otherwise the earlier one travels with the cut.
    """
    replacements = {plan["id"]: plan for plan in current.get("transitions", [])}
    result: list[dict[str, Any]] = []
    for plan in base.get("transitions", []):
        right = plan["toRowId"]
        left = plan.get("fromRowId", right)
        both = left in chosen and right in chosen
        if left != right and (
            left not in starts or _neighbours(left, list(starts))[1] != right
        ):
            raise MixedLayoutError(
                "a script transition sits on a cut this change opens. Changing "
                "a transition in place is not done yet"
            )
        if both and plan["id"] not in replacements:
            raise MixedLayoutError("a chosen row lost its transition plan")
        source = replacements[plan["id"]] if both else plan
        origin = new if both else old
        if right not in starts or right not in origin:
            raise MixedLayoutError("a transition's row has no place in the update")
        # The cut sits at the start of the row after it.
        shift = starts[right] - origin[right][0]
        value = dict(source)
        for field in ("boundaryFrame", "startFrame", "endFrame"):
            value[field] = source[field] + shift
        if "reason" in source:  # It says at which frame the plain cut is.
            value["reason"] = source["reason"].replace(
                f" at frame {source['boundaryFrame']}:",
                f" at frame {value['boundaryFrame']}:",
            )
        if "outgoingEventId" in source and not both:
            value["outgoingEventId"] = _counterpart(
                source["outgoingEventId"], base, left, events, outgoing=True
            )
            value["incomingEventId"] = _counterpart(
                source["incomingEventId"], base, right, events, outgoing=False
            )
        result.append(value)
    return result
