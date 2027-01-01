"""Which rows a script change adds, removes or moves, and applying some of them (#593).

Pure and SDK-free. The rules are T2 to T5 of the #1403 target rules. A chosen
set of row changes gives a *mixed* script: the earlier one with only those
changes made. The same function plans an update and reloads the baseline it
leaves.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from difflib import SequenceMatcher
from itertools import groupby
from typing import Any

from .row_order import RESOLVE_FIRST, _runs, _stable_order
from .three_way_compare import _document_rows
from .timeline_mixed import MixedLayoutError, row_extents

ROUTE_PLACE = "place"
ROUTE_REMOVE = "remove"
PLACEABLE = frozenset({"narration", "primary_visual", "overlay_visual", "placeholder"})


@dataclass(frozen=True)
class RowChanges:
    """The rows a script adds, removes and moves.

    ``units`` are rows that are one change and can only be chosen together,
    with the reason, by row.
    """

    added: frozenset[str]
    removed: frozenset[str]
    moved: frozenset[str]
    units: Mapping[str, tuple[tuple[str, ...], str]]

    def only(self, chosen: Collection[str]) -> RowChanges:
        rows = frozenset(chosen)
        return replace(
            self,
            added=self.added & rows,
            removed=self.removed & rows,
            moved=self.moved & rows,
        )

    def kind(self, row: str) -> str | None:
        for name in ("added", "removed", "moved"):
            if row in getattr(self, name):
                return name
        return None


Words = tuple[str, ...]


def _words(document: Mapping[str, Any]) -> dict[str, Words]:
    """Each block's words, without the case and punctuation a join can change."""
    return {
        block["id"]: tuple(
            re.findall(r"\w+(?:['\u2019]\w+)*", str(block.get("text") or "").casefold())
        )
        for block in document["activeDraft"]["blocks"]
    }


def _times(words: Words, text: Words) -> int:
    """How often whole words appear, in order, in a row's text."""
    size = len(words)
    return sum(text[at : at + size] == words for at in range(len(text) - size + 1))


def _holders(
    row: str,
    here: Sequence[str],
    there: Sequence[str],
    here_text: Mapping[str, Words],
    there_text: Mapping[str, Words],
) -> list[str]:
    """Where the words of a row that only one script has are in the other one.

    Looks from the nearest row before it that both scripts have to the nearest
    one after it. A row counts only if it holds the words more often there than
    here, so a phrase it always had proves nothing.
    """
    words, both = here_text[row], set(there) & set(here)
    if not words:
        return []
    at = here.index(row)
    above = next((r for r in reversed(here[:at]) if r in both), None)
    below = next((r for r in here[at + 1 :] if r in both), None)
    first = 0 if above is None else there.index(above)
    last = len(there) - 1 if below is None else there.index(below)
    near = there[first : last + 1] if first <= last else (above, below)
    return [
        other
        for other in near
        if other is not None
        and _times(words, there_text[other])
        > (_times(words, here_text[other]) if other in both else 0)
    ]


def _handed_over(
    old: Sequence[str],
    new: Sequence[str],
    old_text: Mapping[str, Words],
    new_text: Mapping[str, Words],
) -> list[tuple[str, ...]]:
    """Pairs of rows where words of the first are now in the second.

    Lines the two scripts up word by word, leaving out rows that say the same in
    both. A word or two in common can be chance, so that counts only when it is
    all a row says, or when every word of the first row is still in the script.
    """

    def stream(rows: Sequence[str], text: Mapping[str, Words]) -> list[tuple[str, str]]:
        return [
            (word, row)
            for row in rows
            if old_text.get(row) != new_text.get(row) or row not in both
            for word in text[row]
        ]

    both = set(old) & set(new)
    was, now = stream(old, old_text), stream(new, new_text)
    spoken, says = [word for word, _ in was], [word for word, _ in now]
    matcher = SequenceMatcher(None, spoken, says, autojunk=False)
    runs: list[tuple[str, str, Words]] = []
    still: Counter[str] = Counter()
    for block in matcher.get_matching_blocks():
        pairs = [
            (was[block.a + at][1], now[block.b + at][1], was[block.a + at][0])
            for at in range(block.size)
        ]
        still.update(source for source, _, _ in pairs)
        for (source, taker), run in groupby(pairs, key=lambda pair: pair[:2]):
            runs.append((source, taker, tuple(word for _, _, word in run)))
    return [
        (source, taker)
        for source, taker, words in runs
        if source != taker
        # A phrase both rows had, such as a greeting, went nowhere. When no word
        # was written or cut, only the rows were, every word is known to have moved.
        and (
            spoken == says
            or (
                _times(words, new_text.get(source, ()))
                < _times(words, old_text[source])
                and _times(words, old_text.get(taker, ()))
                < _times(words, new_text[taker])
            )
        )
        and (
            len(words) >= 3
            or len(words) in (len(old_text[source]), len(new_text[taker]))
            or still[source] == len(old_text[source])
        )
    ]


def _shared_words(
    old: Sequence[str],
    new: Sequence[str],
    old_text: Mapping[str, Words],
    new_text: Mapping[str, Words],
) -> list[tuple[str, ...]]:
    """Rows that handed words to each other, so that one alone loses or repeats them.

    A join, a split, or a few words moved over the cut between two rows. T5
    names only a join to the row before; the editor can also join to the next.
    """
    groups = [
        (*_holders(row, old, new, old_text, new_text), row)
        for row in old
        if row not in set(new)
    ]
    groups += [
        (*_holders(row, new, old, new_text, old_text), row)
        for row in new
        if row not in set(old)
    ]
    groups += _handed_over(old, new, old_text, new_text)
    return [group for group in groups if len(group) > 1]


def _order_changes(old: Sequence[str], new: Sequence[str]) -> RowChanges:
    return RowChanges(
        frozenset(new) - frozenset(old),
        frozenset(old) - frozenset(new),
        frozenset(_stable_order(old, new)),
        {},
    )


def row_changes(before: Mapping[str, Any], after: Mapping[str, Any]) -> RowChanges:
    old, new = _document_rows(before), _document_rows(after)
    changes = _order_changes(old, new)
    script = [*new, *(row for row in old if row in changes.removed)]
    units: dict[str, tuple[tuple[str, ...], str]] = {}

    def tie(rows: Sequence[str], reason: str) -> None:
        """Rows tied through a third row go together too."""
        members = {
            member for row in rows for member in (units[row][0] if row in units else ())
        }
        unit = tuple(sorted(members | set(rows), key=script.index))
        units.update(dict.fromkeys(unit, (unit, reason)))

    for run in _runs(changes.moved, new):
        if len(run) > 1:
            tie(run, "they moved as one passage")
    for group in _shared_words(old, new, _words(before), _words(after)):
        tie(group, "some words went from one row to the other")
    return replace(changes, units=units)


def _section_openers(
    blocks: Sequence[Mapping[str, Any]], rows: set[str]
) -> dict[str, str]:
    """Each section heading opens the first timeline row after it."""
    openers: dict[str, str] = {}
    following: str | None = None
    for block in reversed(blocks):
        block_id = block["id"]
        if block_id in rows:
            following = block_id
        elif block["type"] == "section" and following is not None:
            openers[block_id] = following
    return openers


def mixed_document(
    before: Mapping[str, Any], after: Mapping[str, Any], chosen: Collection[str]
) -> dict[str, Any]:
    """The earlier script with only the chosen rows' changes made.

    An added or moved row goes after the nearest row before it in the new
    script that is really there. An existing section travels with its chosen
    mover if the same row opens it in both scripts. Section content and other
    non-row edits come from the earlier script.
    """
    chosen = set(chosen)
    old_rows, new_rows = _document_rows(before), _document_rows(after)
    changes = _order_changes(old_rows, new_rows)
    earlier = before["activeDraft"]["blocks"]
    current = after["activeDraft"]["blocks"]
    old_blocks = {b["id"]: b for b in earlier}
    new_blocks = {b["id"]: b for b in current}
    target = list(new_blocks)
    rows = set(new_rows)
    moving = changes.moved & chosen
    travelling = (changes.added & chosen) | moving
    old_openers = _section_openers(earlier, set(old_rows))
    new_openers = _section_openers(current, rows)
    sections: dict[str, list[str]] = {}
    carried: set[str] = set()
    for block in old_blocks:
        opener = old_openers.get(block)
        if opener is not None and opener in moving and opener == new_openers.get(block):
            sections.setdefault(opener, []).append(block)
            carried.add(block)
    order = [
        block
        for block in old_blocks
        if block not in travelling
        and block not in carried
        and not (block in changes.removed and block in chosen)
    ]
    waiting = changes.moved - chosen  # Still at its old place, so no anchor.
    for row in (block for block in target if block in travelling):
        place = target.index(row)
        anchor = next(
            (
                index
                for index in range(place - 1, -1, -1)
                if target[index] in rows
                and target[index] in order
                and target[index] not in waiting
            ),
            None,
        )
        position = 0 if anchor is None else order.index(target[anchor]) + 1
        # Keep the row on the same side of a heading as in the new script.
        # A row that has still to leave or move can stand before that heading.
        for between in target[0 if anchor is None else anchor + 1 : place]:
            if between not in order[position:]:
                continue
            heading = order.index(between)
            if not any(
                passed in rows and passed not in waiting
                for passed in order[position:heading]
            ):
                position = heading + 1
        order[position:position] = [*sections.get(row, []), row]
    draft = {
        **before["activeDraft"],
        "blocks": [
            new_blocks[block]
            if block in chosen and block in new_blocks
            else old_blocks[block]
            for block in order
        ],
    }
    mixed = {**before, "activeDraft": draft}
    if "rowAudioSpans" in before or "rowAudioSpans" in after:
        # Like its clip, music comes from the script its first row comes from.
        mixed["rowAudioSpans"] = [
            span
            for document, taken in ((before, False), (after, True))
            for span in document.get("rowAudioSpans") or ()
            if (span["startRowId"] in chosen) == taken
        ]
    return mixed


def fixed_music(*documents: Mapping[str, Any]) -> frozenset[str]:
    """Music a script gives a length of its own, so it follows no row's end.

    That is music with a Source Out, or with a start and no end on the timeline.
    """
    return frozenset(
        span["id"]
        for document in documents
        for span in document.get("rowAudioSpans") or ()
        if (timing := span.get("timing"))
        and ("sourceOutFrame" in timing or "timelineOut" not in timing)
    )


def with_own_spans(
    comparison: Mapping[str, Any],
    baseline_manifest: Mapping[str, Any],
    manifest: Mapping[str, Any],
) -> dict[str, Any]:
    """Note where each row's own clips sat, and how long they will be.

    A row's envelope in the comparison also covers a music bed that starts in
    it, which lies over later rows.
    """
    old, new = row_extents(baseline_manifest), row_extents(manifest)
    return {
        **comparison,
        "rows": [
            {
                **row,
                "ownSpan": old.get(row["rowId"]),
                "ownLength": new[row["rowId"]][1] - new[row["rowId"]][0]
                if row["rowId"] in new
                else None,
                "ownNewSpan": new.get(row["rowId"]),
            }
            for row in comparison["rows"]
        ],
    }


def own_span(row: Mapping[str, Any]) -> tuple[int, int]:
    span = row.get("ownSpan")
    if span is None:
        return row["baselineStartFrame"], row["baselineEndFrame"]
    return span[0], span[1]


def newly_under(
    comparison: Mapping[str, Any], before: tuple[int, int], after: tuple[int, int]
) -> bool:
    """Whether a clip that goes from one span to another gains a row beneath it."""
    return any(
        new is not None
        and new[0] < after[1]
        and after[0] < new[1]
        and (
            row["baselineStartFrame"] is None
            or not (own_span(row)[0] < before[1] and before[0] < own_span(row)[1])
        )
        for row in comparison["rows"]
        for new in (row.get("ownNewSpan"),)
    )


def _touched(
    row: Mapping[str, Any],
    observation: Mapping[str, Any],
    preserved_trims: Collection[str],
) -> bool:
    """True when the editor changed a clip of this row or laid one over it."""
    first, last = own_span(row)
    for observed in observation["rows"]:
        for item in observed["items"]:
            if item.get("resolveItemId") in preserved_trims:
                continue
            if item["status"] != ["added"]:
                if observed["rowId"] == row["rowId"] and (
                    item["status"] != ["unchanged"] or item.get("cannotRead")
                ):
                    return True
                continue
            start, length = item.get("startFrame"), item.get("durationFrames")
            if start is None or length is None:
                return True  # It may sit here; nothing is guessed.
            if start < last and first < start + length:
                return True
    return False


def resolve_first(
    row: Mapping[str, Any],
    observation: Mapping[str, Any],
    *,
    preserved_trims: Collection[str] = (),
) -> str | None:
    """T19: a row Resolve changed too is not added to, removed or moved."""
    return RESOLVE_FIRST if _touched(row, observation, preserved_trims) else None


def removed_row_edits(
    row_id: str, saved_map: Mapping[str, Any]
) -> list[dict[str, Any]]:
    return [
        {
            "route": ROUTE_REMOVE,
            "previousEventId": item["eventId"],
            "resolveItemId": item["resolveItemId"],
            "previousStartFrame": item["startFrame"],
            "previousDurationFrames": item["durationFrames"],
        }
        for row in saved_map["rows"]
        if row["rowId"] == row_id
        for item in row["items"]
    ]


def added_row_edits(
    row_id: str, view: Mapping[str, Any]
) -> tuple[str | None, list[dict[str, Any]]]:
    """Place each clip of a new row, or say why one cannot be placed."""
    sources = {source["id"]: source for source in view["sources"]}
    edits: list[dict[str, Any]] = []
    for event in view["events"]:
        original = event["v2Event"]
        if original["provenance"].get("blockId") != row_id:
            continue
        kind, source = original["kind"], sources[event["sourceId"]]
        treatment = event.get("pictureTreatment") or original.get("pictureTreatment")
        record, wanted = event["recordRange"], event.get("sourceRange")
        still = source["kind"] == "still"
        if kind not in PLACEABLE:
            named = str(kind).replace("_", " ")
            return (
                f"This new row holds {named}. Adding {named} to a finished "
                "timeline is not done in place yet.",
                [],
            )
        if (
            source["kind"] not in {"video", "audio", "still"}
            or (event.get("barRemoval") or original.get("barRemoval") or {}).get(
                "decision"
            )
            == "apply"
            or (isinstance(treatment, Mapping) and "imageMotion" in treatment)
            or (
                not still
                and (
                    not isinstance(wanted, Mapping)
                    or wanted["durationFrames"] != record["durationFrames"]
                )
            )
        ):
            return (
                "This new row holds a clip with motion, a speed change or black "
                "bars removed. Adding those to a finished timeline is not done "
                "in place yet.",
                [],
            )
        edits.append(
            {
                "route": ROUTE_PLACE,
                "eventId": event["id"],
                "trackKind": event["trackKind"],
                "trackId": event["trackId"],
                "startFrame": record["startFrame"],
                "durationFrames": record["durationFrames"],
                "sourceId": event["sourceId"],
                "sourceStartFrame": (wanted or {}).get("startFrame", 0),
            }
        )
    if not edits:
        return "This new row has no clips to place.", []
    return None, edits


def slides(old: Mapping[str, Any], new: Mapping[str, Any]) -> bool:
    """True when a clip only sits at a different frame in the two builds."""

    def local(event: Mapping[str, Any]) -> dict[str, Any]:
        value = dict(event["v2Event"])
        start = event["recordRange"]["startFrame"]
        value["recordRange"] = event["recordRange"]["durationFrames"]
        music = value.get("music")
        if isinstance(music, Mapping) and "requestedEndFrame" in music:
            value["music"] = {
                **music,
                "requestedEndFrame": music["requestedEndFrame"] - start,
            }
        if value.get("quoteBackgroundParts"):
            # A picture shared by several quotes names each one's frames.
            value["quoteBackgroundParts"] = [
                {
                    **part,
                    "recordRange": {
                        edge: frame - start
                        for edge, frame in part["recordRange"].items()
                    },
                }
                for part in value["quoteBackgroundParts"]
            ]
        return value

    return old["id"] == new["id"] and local(old) == local(new)


def stale_copies(
    observation: Mapping[str, Any],
    old_view: Mapping[str, Any],
    new_view: Mapping[str, Any],
) -> dict[str, str | None]:
    """Clips he made by cutting or copying one of VERA's, whose marker goes stale.

    Resolve copies the VERA marker with the clip. Each such clip maps to the
    event it still shows, or to None when the update takes that clip away or
    changes what it holds.
    """
    old = {event["id"]: event for event in old_view["events"]}
    new = {event["id"]: event for event in new_view["events"]}
    result: dict[str, str | None] = {}
    for row in observation["rows"]:
        for item in row["items"]:
            event = item.get("copyOf")
            if event is None or new.get(event) == old[event]:
                continue
            same = event in new and slides(old[event], new[event])
            result[item["resolveItemId"]] = event if same else None
    return result


def misplaced_hand_moves(
    observation: Mapping[str, Any],
    comparison: Mapping[str, Any],
    saved_map: Mapping[str, Any],
    *,
    preserved_trims: Collection[str] = (),
) -> list[str]:
    """Clips he carried over a row that parts from the clip's own row.

    That row can move by another distance, leave, or get too short for the
    clip. A clip can also reach it by its length alone, as in an L-cut.
    """
    rows = [row for row in comparison["rows"] if row["baselineStartFrame"] is not None]
    shift = {row["rowId"]: row["shiftFrames"] for row in rows}
    built = {
        item["eventId"]: (item["startFrame"], item["durationFrames"])
        for row in saved_map["rows"]
        for item in row["items"]
    }
    problems: list[str] = []
    for observed in observation["rows"]:
        for item in observed["items"]:
            if item.get("resolveItemId") in preserved_trims:
                continue  # The adjusted music end stays as set.
            changes = item.get("changes") or {}
            if not {"startFrame", "durationFrames"} & changes.keys():
                continue
            first, length = built[item["eventId"]]
            start = changes.get("startFrame", {}).get("after", first)
            stop = start + changes.get("durationFrames", {}).get("after", length)
            own = shift.get(observed["rowId"], 0)
            for row in rows:
                left, right = own_span(row)
                begins_here = "startFrame" in changes and left <= start < right
                reached = (
                    row["rowId"] != observed["rowId"]
                    and left < stop
                    and start < right
                    and not (left < first + length and first < right)
                )
                room = row.get("ownLength")
                if (begins_here or reached) and row["shiftFrames"] != own:
                    why = "moves by a different amount from its own row"
                elif reached and row.get("scriptChange") == "removed":
                    why = "this change removes"
                elif (
                    reached
                    and room is not None
                    and room < right - left
                    and min(stop, right) - left > room
                ):
                    why = "becomes too short to hold it"
                else:
                    continue
                problems.append(
                    f"a clip you moved or extended by hand, now at frame {start}, "
                    f"sits over a row that {why}"
                )
                break
            else:
                if newly_under(comparison, (start, stop), (start + own, stop + own)):
                    problems.append(
                        f"a clip you moved or extended by hand, now at frame "
                        f"{start}, would end up over a row it was not over"
                    )
    return problems


__all__ = [
    "MixedLayoutError",
    "RowChanges",
    "added_row_edits",
    "fixed_music",
    "misplaced_hand_moves",
    "mixed_document",
    "newly_under",
    "own_span",
    "removed_row_edits",
    "resolve_first",
    "row_changes",
    "slides",
    "stale_copies",
    "with_own_spans",
]
