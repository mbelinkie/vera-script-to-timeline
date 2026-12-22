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
from collections.abc import Collection, Mapping, Sequence
from typing import Any

MARKER_KIND = "script_marker"
Extents = Mapping[str, tuple[int, int]]


class MixedLayoutError(ValueError):
    """The mixed timeline cannot be described exactly. Nothing is guessed."""


class FixedFrameError(MixedLayoutError):
    """Something placed by frame belongs to no row, so it cannot follow one."""


def _row_of(event: Mapping[str, Any]) -> Any:
    return event["provenance"].get("blockId")


def _owned(event: Mapping[str, Any]) -> bool:
    return _row_of(event) is not None and event["kind"] != MARKER_KIND


def _spans(event: Mapping[str, Any]) -> bool:
    """Music, ambience, effects and speech are laid from one row to another."""
    return isinstance(event.get("music"), Mapping)


def row_extents(manifest: Mapping[str, Any]) -> dict[str, tuple[int, int]]:
    """Where each row's own clips sit, leaving out spanning sound and markers."""
    result: dict[str, tuple[int, int]] = {}
    for event in manifest["events"]:
        if not _owned(event) or _spans(event):
            continue
        record = event["recordRange"]
        first, last = result.get(
            _row_of(event), (record["startFrame"], record["endFrame"])
        )
        result[_row_of(event)] = (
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
    *,
    markers: bool = True,
) -> bool:
    """True when two descriptions place exactly the same clips and transitions.

    ``markers=False`` leaves the script's own markers out of the comparison.
    """

    def key(items: Sequence[Mapping[str, Any]], name: str) -> list[Any]:
        return sorted(
            (item for item in items if markers or item.get("kind") != MARKER_KIND),
            key=lambda item: str(item[name]),
        )

    return (
        key(manifest["events"], "eventId") == key(other_manifest["events"], "eventId")
        and key(view["events"], "id") == key(other_view["events"], "id")
        and key(manifest.get("transitions", []), "id")
        == key(other_manifest.get("transitions", []), "id")
        and view["timeline"] == other_view["timeline"]
        and (
            not markers
            or key(view.get("markers") or [], "id")
            == key(other_view.get("markers") or [], "id")
        )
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
    origin: Extents,
    starts: Mapping[str, int],
    ends: Mapping[str, int],
) -> tuple[int, int, int | None]:
    """Where a row's clip goes: its start, its end and a span's requested end."""
    row = _row_of(event)
    if row not in starts or row not in origin:
        raise MixedLayoutError(f"row {row} has no place in the mixed timeline")
    record = event["recordRange"]
    if not _spans(event):
        shift = starts[row] - origin[row][0]
        return record["startFrame"] + shift, record["endFrame"] + shift, None
    music = event["music"]
    first, last = music["startRowId"], music["endRowId"]
    if not {first, last} <= origin.keys() or not {first, last} <= starts.keys():
        raise MixedLayoutError(
            "music starts or ends on a row that this change adds, removes or "
            "leaves out. Changing where music starts or ends is not done in "
            "place yet"
        )
    if starts[last] < starts[first]:
        raise MixedLayoutError("music would end before the row it starts in")
    start = record["startFrame"] + starts[first] - origin[first][0]
    requested = music["requestedEndFrame"] + ends[last] - origin[last][1]
    length = requested - start
    if event["kind"] != "music" and (
        length != music["requestedEndFrame"] - record["startFrame"]
    ):
        raise MixedLayoutError(
            "a sound effect, ambience or speech clip runs across rows this "
            "change moves apart. Changing its length in place is not done yet"
        )
    if length <= 0:
        raise MixedLayoutError("a music span would have no length")
    ideal = music["requestedEndFrame"] - record["startFrame"]
    actual = record["endFrame"] - record["startFrame"]
    # A bed that already ended short of its rows stays as long as its file.
    return (
        start,
        start + (length if actual >= ideal else min(actual, length)),
        requested,
    )


def _markers(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    chosen: set[str],
    starts: Mapping[str, int],
    old: Extents,
    new: Extents,
    blocks: Sequence[str],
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
        candidates = [own, *extents] if own in extents else list(extents)
        return next(
            (row for row in candidates if extents[row][0] <= frame < extents[row][1]),
            None,
        )

    for manifest, extents, mine in ((base, old, False), (current, new, True)):
        for event in manifest["events"]:
            row = _row_of(event)
            if event["kind"] != MARKER_KIND or row is None:
                continue
            if event["eventId"] in placed:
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
    frames = [event["recordRange"]["startFrame"] for event in result]
    if len(set(frames)) != len(frames):
        raise MixedLayoutError("two script markers would land on the same frame")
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
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The earlier manifest and view with the chosen rows brought to the script.

    A chosen row takes its clips from the current build, every other row keeps
    its earlier clips, and rows follow one another in ``blocks``, the mixed
    script's block order. Spanning music keeps its settings and is stretched
    or cut to the rows it covers. When no chosen row changes length or place
    nothing moves and this is the earlier timeline with those clips swapped in.

    ``order`` and ``current_order`` are the two scripts' row orders.
    """
    chosen = set(selected)
    blocks = order if blocks is None else blocks
    current_order = order if current_order is None else current_order
    _check_gaps(base_manifest, current_manifest, chosen, order, current_order)
    starts, ends = layout(
        base_manifest, current_manifest, chosen, order, blocks, current_order
    )
    old, new = row_extents(base_manifest), row_extents(current_manifest)
    rows = list(starts)
    changed_length = {row: (starts[row], ends[row]) for row in rows} != old
    if changed_length and (
        timeline_wide(base_manifest, base_view)
        or timeline_wide(current_manifest, current_view)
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

    def from_build(
        manifest: Mapping[str, Any], origin: Extents, mine: bool
    ) -> list[dict[str, Any]]:
        return [
            _retarget(event, *_place(event, origin, starts, ends))
            for event in manifest["events"]
            if _owned(event) and (_row_of(event) in chosen) == mine
        ]

    events = from_build(base_manifest, old, False) + from_build(
        current_manifest, new, True
    )
    # Anything no row owns stays exactly as it was in the earlier build.
    events += [
        copy.deepcopy(dict(event))
        for event in base_manifest["events"]
        if _row_of(event) is None
    ]
    # A swap that moves nothing leaves the timeline's markers alone too.
    markers = (
        _markers(base_manifest, current_manifest, chosen, starts, old, new, blocks)
        if changed_length
        else [
            copy.deepcopy(dict(event))
            for event in base_manifest["events"]
            if event["kind"] == MARKER_KIND and _row_of(event) is not None
        ]
    )
    events += markers
    events.sort(key=lambda e: (e["recordRange"]["startFrame"], e["eventId"]))
    by_id = {event["eventId"]: event for event in events}
    if len(by_id) != len(events):
        raise MixedLayoutError("two clips of the mixed timeline share an ID")

    view_events: list[dict[str, Any]] = []
    for build, mine in ((base_view, False), (current_view, True)):
        for view_event in build["events"]:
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

    window = dict(base_view["timeline"])
    if changed_length:
        if not rows:
            raise MixedLayoutError("the timeline would be left with no rows")
        last = rows[-1]
        reference, origin = (current_view, new) if last in chosen else (base_view, old)
        # Keep whatever follows the last row, such as a trailing gap.
        edge = (
            reference["timeline"]["startFrame"]
            + reference["timeline"]["durationFrames"]
        )
        tail = edge - max(end for _, end in origin.values())
        window["durationFrames"] = ends[last] + tail - window["startFrame"]

    view_markers = {
        marker.get("id"): marker
        for build in (current_view, base_view)
        for marker in build.get("markers") or ()
    }
    shown_markers = []
    for event in markers:
        marker = view_markers.get(event["eventId"])
        if marker is None:
            continue
        frame = event["recordRange"]["startFrame"]
        moved = {**marker, "frame": frame}
        if "provenance" in marker:
            moved["provenance"] = event
        if "note" in marker:
            moved["note"] = _at_frame(marker["note"], marker["frame"], frame)
        shown_markers.append(moved)
    shown_markers += [
        dict(marker)
        for marker in base_view.get("markers") or ()
        if marker.get("id") not in {e["eventId"] for e in base_manifest["events"]}
    ]

    sources = {source["id"]: source for source in base_view["sources"]}
    sources.update({source["id"]: source for source in current_view["sources"]})
    used = {event["sourceId"] for event in view_events}
    manifest = {**base_manifest, "events": events}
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
    if "sources" in base_manifest:
        pool = {source["id"]: source for source in base_manifest["sources"]}
        pool.update({source["id"]: source for source in current_manifest["sources"]})
        manifest["sources"] = [pool[key] for key in sorted(pool)]
    view = {
        **base_view,
        "timeline": window,
        "events": view_events,
        "sources": [sources[key] for key in sorted(used)],
    }
    if "markers" in base_view:
        view["markers"] = sorted(shown_markers, key=lambda marker: marker["frame"])
    return manifest, view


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
        if "outgoingEventId" in source and not both:
            value["outgoingEventId"] = _counterpart(
                source["outgoingEventId"], base, left, events, outgoing=True
            )
            value["incomingEventId"] = _counterpart(
                source["incomingEventId"], base, right, events, outgoing=False
            )
        result.append(value)
    return result
