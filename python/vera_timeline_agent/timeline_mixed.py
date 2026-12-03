"""The timeline a partial update of a length change leaves behind (#593).

Pure and SDK-free. When some changed rows are applied and others are not, the
finished timeline is neither the earlier build nor the current script: the
chosen rows have their new clips, every other row keeps its earlier clips, and
the rows after a changed length are laid out again by the chosen length
changes alone. This module builds that "mixed" manifest and delivery view from
the earlier baseline, the current build and the chosen rows.

The same function plans the update and reloads the baseline the update leaves,
so a later update compares against what Resolve actually holds.
"""

from __future__ import annotations

import copy
from collections.abc import Collection, Mapping, Sequence
from typing import Any

SPANNING_KIND = "music"
MARKER_KIND = "script_marker"
Extents = Mapping[str, tuple[int, int]]


class MixedLayoutError(ValueError):
    """The mixed timeline cannot be described exactly. Nothing is guessed."""


def _row_of(event: Mapping[str, Any]) -> Any:
    return event["provenance"].get("blockId")


def _owned(event: Mapping[str, Any]) -> bool:
    return _row_of(event) is not None and event["kind"] != MARKER_KIND


def row_extents(manifest: Mapping[str, Any]) -> dict[str, tuple[int, int]]:
    """Where each row's own clips sit, leaving out spanning music and markers."""
    result: dict[str, tuple[int, int]] = {}
    for event in manifest["events"]:
        if not _owned(event) or event["kind"] == SPANNING_KIND:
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
    """True when something here is placed by frame and belongs to no one row."""
    return bool(view.get("markers")) or any(
        not _owned(event) for event in manifest["events"]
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

    return (
        key(manifest["events"], "eventId") == key(other_manifest["events"], "eventId")
        and key(view["events"], "id") == key(other_view["events"], "id")
        and key(manifest.get("transitions", []), "id")
        == key(other_manifest.get("transitions", []), "id")
        and view["timeline"] == other_view["timeline"]
    )


def layout(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    selected: Collection[str],
    order: Sequence[str],
) -> tuple[dict[str, int], dict[str, int]]:
    """Where each row starts and ends once only the chosen rows take their new length.

    Rows keep the gaps they had between them. A row's length is the span of its
    own clips; a chosen row has the current build's, every other row its
    earlier one.
    """
    old, new = row_extents(base), row_extents(current)
    for row in selected:
        if row not in old or row not in new:
            raise MixedLayoutError(f"row {row} is not in both builds")
    rows = [row for row in order if row in old]
    starts: dict[str, int] = {}
    ends: dict[str, int] = {}
    for index, row in enumerate(rows):
        source = new if row in selected else old
        starts[row] = (
            old[row][0]
            if index == 0
            else ends[rows[index - 1]] + old[row][0] - old[rows[index - 1]][1]
        )
        ends[row] = starts[row] + source[row][1] - source[row][0]
    return starts, ends


def _check_gaps(
    base: Mapping[str, Any],
    current: Mapping[str, Any],
    selected: Collection[str],
    order: Sequence[str],
    current_order: Sequence[str],
) -> None:
    """A chosen row's space to the row after it must be the same in both scripts."""
    old, new = row_extents(base), row_extents(current)
    both = old.keys() & new.keys()
    before = [row for row in order if row in both]
    after = [row for row in current_order if row in both]
    for row in selected:
        if row not in both or new[row][1] - new[row][0] == old[row][1] - old[row][0]:
            continue  # Only a chosen row that changes length moves what follows.
        index, other = before.index(row), after.index(row)
        following = before[index + 1] if index + 1 < len(before) else None
        later = after[other + 1] if other + 1 < len(after) else None
        if following != later or (
            following is not None
            and new[following][0] - new[row][1] != old[following][0] - old[row][1]
        ):
            raise MixedLayoutError(
                "the rows after this one, or the space between them, changed "
                "in the script"
            )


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
    if event["kind"] == SPANNING_KIND:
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
    if event["kind"] != SPANNING_KIND:
        shift = starts[row] - origin[row][0]
        return record["startFrame"] + shift, record["endFrame"] + shift, None
    music = event["music"]
    first, last = music["startRowId"], music["endRowId"]
    if first not in origin or last not in origin or first not in starts:
        raise MixedLayoutError("a music span covers a row that is not here")
    start = record["startFrame"] + starts[first] - origin[first][0]
    requested = music["requestedEndFrame"] + ends[last] - origin[last][1]
    length = requested - start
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


def project_mixed(
    base_manifest: Mapping[str, Any],
    base_view: Mapping[str, Any],
    current_manifest: Mapping[str, Any],
    current_view: Mapping[str, Any],
    selected: Collection[str],
    order: Sequence[str],
    *,
    current_order: Sequence[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The earlier manifest and view with the chosen rows brought to the script.

    A chosen row takes its clips from the current build, every other row keeps
    its earlier clips, and rows follow one another from the chosen rows' length
    changes alone. Spanning music keeps its settings and is stretched or cut to
    the rows it covers. When no chosen row changes length nothing moves and
    this is the earlier timeline with those clips swapped in.

    ``current_order`` is the current script's row order; the planner passes it
    so a chosen row whose neighbours changed is refused, and a reload leaves it
    out because the update was planned with it.
    """
    chosen = set(selected)
    if current_order is not None:
        _check_gaps(base_manifest, current_manifest, chosen, order, current_order)
    starts, ends = layout(base_manifest, current_manifest, chosen, order)
    old, new = row_extents(base_manifest), row_extents(current_manifest)
    rows = [row for row in order if row in old]
    changed_length = any(
        starts[row] != old[row][0] or ends[row] != old[row][1] for row in rows
    )
    if changed_length and (
        timeline_wide(base_manifest, base_view)
        or timeline_wide(current_manifest, current_view)
    ):
        raise MixedLayoutError(
            "script markers or clips that belong to no row sit at fixed frames, "
            "so a change of length is applied with every changed row together"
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
    # Anything the rows do not own stays exactly as it was in the earlier build.
    events += [
        copy.deepcopy(dict(event))
        for event in base_manifest["events"]
        if not _owned(event)
    ]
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
            if original["kind"] == SPANNING_KIND and isinstance(
                view_event.get("sourceRange"), Mapping
            ):
                value["sourceRange"] = {
                    **view_event["sourceRange"],
                    "durationFrames": length,
                }
            value["v2Event"] = target
            view_events.append(value)
    view_events += [
        copy.deepcopy(event)
        for event in base_view["events"]
        if not _owned(event["v2Event"])
    ]
    view_events.sort(key=lambda e: (e["recordRange"]["startFrame"], e["id"]))
    if {event["id"] for event in view_events} != set(by_id):
        raise MixedLayoutError("the mixed timeline's clip lists disagree")
    tracks = {track["id"] for track in base_view["tracks"]}
    if any(event["trackId"] not in tracks for event in view_events):
        raise MixedLayoutError(
            "an updated clip is on a track the timeline does not have"
        )

    window = dict(base_view["timeline"])
    if changed_length:
        last = rows[-1]
        reference, origin = (current_view, new) if last in chosen else (base_view, old)
        edge = (
            reference["timeline"]["startFrame"]
            + reference["timeline"]["durationFrames"]
        )
        window["durationFrames"] = (
            edge + ends[last] - origin[last][1] - window["startFrame"]
        )

    sources = {source["id"]: source for source in base_view["sources"]}
    sources.update({source["id"]: source for source in current_view["sources"]})
    used = {event["sourceId"] for event in view_events}
    manifest = {**base_manifest, "events": events}
    if "transitions" in base_manifest:
        manifest["transitions"] = _mixed_transitions(
            base_manifest, current_manifest, chosen, events, starts, old, new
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
    return manifest, view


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
