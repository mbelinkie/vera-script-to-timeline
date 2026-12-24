"""List the script rows an editor changed in Resolve, and what to change in each.

Reads the open timeline and never changes it or the script. Each row is explained
by exactly one supported edit (a moved picture boundary, a trimmed clip or cut
words) or reported as "edit not understood". Like the #192 inference it follows,
an edit counts only when it accounts for every clip in its row.
"""

from __future__ import annotations

import argparse
import sys
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from math import ceil
from pathlib import Path
from typing import Any, NamedTuple

from .build_jobs import NeedsAction
from .build_timeline_once import _external_resolve, exclusive_resolve_build
from .observe_timeline_cli import _compare_framing, _source_length, observe_current
from .review_target_rules import _is_bed, resolve_changes
from .timeline_baseline import Baseline, load_baseline, word_timing

Json = dict[str, Any]
# Frames a hand cut may miss a word's edge by and still count as that word.
_EDGE = 2
_SOURCE = {"sourceStartFrame", "sourceEndFrame"}
_GEOMETRY = {"startFrame", "durationFrames"} | _SOURCE
NOT_UNDERSTOOD = "edit not understood"


class Piece(NamedTuple):
    """Part of a built clip: timeline frames, and frames into its used source."""

    start: int
    end: int
    source: int


def _is_hold(event: Mapping[str, Any]) -> bool:
    """A still or slate shows one frame, so its source position means nothing."""
    look = event.get("pictureTreatment") or {}
    still = look.get("kind") == "still_frame" and "imageMotion" not in look
    return event["kind"] == "placeholder" or still


def _is_sound_cue(event: Mapping[str, Any]) -> bool:
    """Music, ambience and effects follow the rows; they are not a row's own clips."""
    return _is_bed(event) or event["kind"] == "row_audio"


@dataclass
class Clip:
    """One built clip and what is left of it in Resolve."""

    event: Mapping[str, Any]
    base: Piece
    name: str
    pieces: list[Piece] = field(default_factory=list)
    problem: str | None = None

    @property
    def hold(self) -> bool:
        return _is_hold(self.event)

    @property
    def start(self) -> int:
        return self.pieces[0].start

    @property
    def end(self) -> int:
        return self.pieces[-1].end

    @property
    def unit(self) -> tuple[Any, ...]:
        """A picture and its own sound are edited together."""
        owner = self.event["provenance"]
        return tuple(owner.get(k) for k in ("slotId", "overlayEventId", "payloadId"))

    def moved_by(self, shift: int) -> list[Piece]:
        return [Piece(p.start - shift, p.end - shift, p.source) for p in self.pieces]

    def matches(self, pieces: Sequence[Piece], expected: Sequence[Piece]) -> bool:
        return len(pieces) == len(expected) and all(
            a[:2] == b[:2] and (self.hold or a.source == b.source)
            for a, b in zip(pieces, expected, strict=True)
        )


@dataclass
class Row:
    row_id: str
    label: str
    clips: list[Clip]
    words: list[tuple[str, int, int]]  # name, first frame, end frame
    rate: Fraction


class Edit(NamedTuple):
    """One explanation of a row, and how far it lets the next row slide."""

    proposal: str | None
    shift: int
    after: frozenset[int]


@dataclass
class Line:
    label: str
    status: str
    detail: str = ""

    def __str__(self) -> str:
        return f"{self.label}: {self.status}" + (f". {self.detail}" * bool(self.detail))


def _joined(pieces: list[Piece], hold: bool) -> list[Piece]:
    """Undo cuts that removed nothing."""
    out: list[Piece] = []
    for piece in sorted(pieces):
        last = out[-1] if out else None
        if (
            last
            and last.end == piece.start
            and (hold or piece.source - last.source == piece.start - last.start)
        ):
            out[-1] = Piece(last.start, piece.end, last.source)
        else:
            out.append(piece)
    return out


def _words(timing: Mapping[str, Any] | None, event: Json, rate: Fraction) -> list[Any]:
    """Each spoken word's frames on the built timeline, or none if any is untimed."""
    marks = [
        (t["quotedText"], t.get("startTime") or t.get("onset"), t.get("audibleEnd"))
        for t in (timing or {}).get("tokens", [])
    ]
    if any(onset is None for _, onset, _ in marks):
        return []
    head = (event.get("sourceRange") or {"startFrame": 0})["startFrame"]
    zero: int = event["recordRange"]["startFrame"] - head

    def frame(at: Mapping[str, int]) -> int:
        return zero + ceil(Fraction(at["numerator"], at["denominator"]) * rate)

    starts = [frame(onset) for _, onset, _ in marks]
    nexts = [*starts[1:], event["recordRange"]["endFrame"]]
    spoken = [
        (f"“{word}” (word {number})", start, frame(end) if end else following)
        for number, ((word, _, end), start, following) in enumerate(
            zip(marks, starts, nexts, strict=True), 1
        )
    ]
    # A saved narration trim can already have left some words out of the build.
    built = event["recordRange"]
    return [
        (word, start, min(end, built["endFrame"]))
        for word, start, end in spoken
        if built["startFrame"] <= start < built["endFrame"] and end > start
    ]


def _where(row: Row, frame: int) -> str:
    """Name a frame by the word being spoken, exactly."""
    for name, start, _ in reversed(row.words):
        if start <= frame:
            late = frame - start
            return f"on {name}" if not late else f"{_frames(late)} after {name} starts"
    return f"{_frames(frame - min(c.base.start for c in row.clips))} into the row"


def _frames(count: int) -> str:
    return f"{count} frame" + "s" * (count != 1)


def _seconds(row: Row, clip: Clip, longer: int = 0) -> str:
    return f"{float((clip.base.end - clip.base.start + longer) / row.rate):.2f} s"


def _without(
    piece: Piece, cuts: Sequence[tuple[int, int]], ripple: bool
) -> list[Piece]:
    """What is left of a clip once these timeline ranges are cut."""
    out, at, closed = [], piece.start, 0
    for start, end in [*cuts, (piece.end, piece.end)]:
        if at < min(start, piece.end):
            stop = min(start, piece.end)
            out.append(Piece(at - closed, stop - closed, at - piece.start))
        at = max(at, end)
        closed += (end - start) if ripple else 0
    return out


def _cut_words(row: Row, clips: list[Clip], shift: int) -> Iterator[Edit]:
    narration = next((c for c in clips if c.event["kind"] == "narration"), None)
    if narration is None:
        return
    pieces, at = narration.moved_by(shift), narration.base.start
    cuts = []
    for piece in pieces:
        first = narration.base.start + piece.source
        if first < at:
            return
        if first > at:
            cuts.append((at, first))
        at = first + piece.end - piece.start
    if at < narration.base.end:
        cuts.append((at, narration.base.end))
    gone: list[tuple[str, int, int]] = []
    for word, start, end in row.words:
        lost = sum(max(0, min(end, b) - max(start, a)) for a, b in cuts)
        kept = end - start - lost
        if kept <= _EDGE and kept < lost:
            gone.append((word, start, end))
        elif lost > _EDGE or lost >= kept:
            return
    # Each cut must take a word with it. A pause cut on its own is another edit.
    if not cuts or not all(
        any(start < b and a < end for _, start, end in gone) for a, b in cuts
    ):
        return
    text = f"delete {', '.join(word for word, _, _ in gone)} from the narration"
    # Closed up on every track, left as a gap on every track, or on this one.
    for ripple, every_track in ((True, True), (False, True), (False, False)):
        if all(
            clip.matches(
                clip.moved_by(shift),
                _joined(_without(clip.base, cuts, ripple), clip.hold)
                if every_track or clip is narration
                else [clip.base],
            )
            for clip in clips
        ):
            closed = sum(b - a for a, b in cuts) if ripple else 0
            yield Edit(text, shift, frozenset({shift - closed}))


def _picture_edit(row: Row, clips: list[Clip], shift: int) -> Iterator[Edit]:
    """One moved boundary between two pictures, or one trimmed clip."""
    units: dict[tuple[Any, ...], list[Clip]] = {}
    for clip in clips:
        units.setdefault(clip.unit, []).append(clip)
    order = [
        next((c for c in unit if c.event["kind"] != "source_audio"), unit[0])
        for unit in units.values()
        if unit[0].event["kind"] != "narration"
    ]
    order.sort(key=lambda c: (c.base.start, c.event["trackId"]))
    changed = []
    for clip in order:
        # Head and tail movement, and how far the source start moved.
        edges = {
            (
                c.moved_by(shift)[0].start - c.base.start,
                c.moved_by(shift)[0].end - c.base.end,
                0 if clip.hold else c.moved_by(shift)[0].source,
            )
            if len(c.pieces) == 1
            else None
            for c in units[clip.unit]
        }
        if edges != {(0, 0, 0)}:
            if len(edges) != 1 or None in edges:
                return
            changed.append((clip, *next(e for e in edges if e)))
    narration = [c for c in clips if c.event["kind"] == "narration"]
    if any(c.moved_by(shift) != [c.base] for c in narration):
        return

    def called(clip: Clip) -> str:
        name = f" “{clip.name}”" if clip.name else ""
        return f"picture {order.index(clip) + 1}{name}"

    if len(changed) == 2 and narration:
        (left, *before), (right, start, end, source) = changed
        if (
            left.event["trackId"] == right.event["trackId"]
            and left.base.end == right.base.start
            and before == [0, start, 0]
            and end == 0
            and source in ({0} if right.hold else {0, start})
        ):
            text = (
                f"start {called(right)} {_where(row, right.base.start + start)} "
                f"instead of {_where(row, right.base.start)}"
            )
            if source:
                text += (
                    f", {_frames(abs(start))} {'later' if start > 0 else 'earlier'} "
                    "in its footage"
                )
            yield Edit(text, shift, frozenset({shift}))
    if len(changed) != 1:
        return
    clip, start, end, source = changed[0]
    longer = end - start
    if not longer or not (clip.hold or start in (0, source)):
        return
    if not narration and len(order) == 1:
        if clip.hold and start and end:
            return
        text = (
            f"play {called(clip)} for {_seconds(row, clip, longer)} "
            f"instead of {_seconds(row, clip)}"
        )
        if source:
            text += (
                f", starting {_frames(abs(source))} "
                f"{'later' if source > 0 else 'earlier'} in its footage"
            )
        yield Edit(text, shift, frozenset({shift, shift + longer}))
    elif narration and clip.event.get("trackRole") in ("child", "overlay"):
        if start != source and not clip.hold:
            return
        edges_text = [
            f"{verb} {called(clip)} {_where(row, old + by)} instead of "
            f"{_where(row, old)}"
            for verb, old, by in (
                ("start", clip.base.start, start),
                ("end", clip.base.end, end),
            )
            if by
        ]
        yield Edit(" and ".join(edges_text), shift, frozenset({shift}))


def _explain(row: Row, allowed: frozenset[int]) -> tuple[Edit | None, str]:
    """The one edit that accounts for every clip in this row, or why none does.

    ``allowed`` is how far edits in earlier rows can have slid this one.
    """
    problem = next((clip.problem for clip in row.clips if clip.problem), None)
    if problem:
        return None, problem
    if not any(clip.pieces for clip in row.clips):
        return None, "this row's clips were deleted"
    if any(not c.pieces for c in row.clips if c.event["kind"] != "source_audio"):
        problem = "a clip was deleted"
    found: list[Edit] = []
    for shift in sorted(allowed):
        if all(c.moved_by(shift) == [c.base] for c in row.clips):
            found.append(Edit(None, shift, frozenset({shift})))
            continue
        found.extend(_cut_words(row, row.clips, shift))
        found.extend(_picture_edit(row, row.clips, shift))
    if len({edit.proposal for edit in found}) != 1:
        return None, problem or "its clips moved or changed length in an unknown way"
    after = frozenset().union(*(edit.after for edit in found))
    return found[0]._replace(after=after), ""


def _slides(clips: Sequence[Clip]) -> frozenset[int]:
    """How far the edges of these clips moved."""
    alive = [c for c in clips if c.pieces]
    return frozenset(
        [c.start - c.base.start for c in alive] + [c.end - c.base.end for c in alive]
    )


def _problem(
    change: Mapping[str, Any], clip: Mapping[str, Any], hold: bool
) -> str | None:
    """A change to one clip that no supported edit makes."""
    if change["status"] == ["removed"]:
        return None
    unknown = set(change.get("cannotRead", [])) - (_SOURCE if hold else set())
    if unknown:
        return f"Resolve did not report a clip's {', '.join(sorted(unknown))}"
    other = change.get("changes", {}).keys() - _GEOMETRY
    if other & {"trackIndex", "trackKind"}:
        return "a clip was moved to another track"
    if "framing" in other:
        return "a clip was reframed"
    if other:
        return "a clip was replaced or renamed"
    if hold:
        return None
    now = {**clip} | {k: v["after"] for k, v in change.get("changes", {}).items()}
    if _source_length(now) - now["durationFrames"] != (
        _source_length(clip) - clip["durationFrames"]
    ):
        return "a clip's speed or source range changed"
    return None


def _split(
    item: Json, change: Json, copies: list[Json], hold: bool
) -> tuple[list[Json], list[Json]]:
    """Tell the pieces of a cut clip from copies pasted elsewhere.

    The right half of a cut continues the source after the left half, with its
    removed part either closed up or left as a gap. Anything else is a new clip.
    """
    pieces = []
    if change["status"] != ["removed"]:
        after = {k: v["after"] for k, v in change.get("changes", {}).items()}
        pieces.append(item | after)
    pasted: list[Json] = []
    for copy in sorted(copies, key=lambda c: c["startFrame"] or 0):
        same = all(copy[k] == item[k] for k in ("mediaId", "trackKind", "trackIndex"))
        ok = same and not any(
            copy[k] is None for k in (_GEOMETRY - _SOURCE if hold else _GEOMETRY)
        )
        if ok and pieces:
            last, first = pieces[-1], pieces[0]["startFrame"]
            gap = copy["startFrame"] - last["startFrame"] - last["durationFrames"]
            cut = (
                copy["sourceStartFrame"]
                - last["sourceStartFrame"]
                - last["durationFrames"]
            )
            spread = copy["startFrame"] + copy["durationFrames"] - first
            ok = (
                gap >= 0 and spread <= item["durationFrames"]
                if hold
                else cut >= 0 and gap in (0, cut)
            )
        elif ok:
            # The left part was deleted, so this is the rest and not a whole copy.
            ok = (
                copy["durationFrames"] < item["durationFrames"]
                if hold
                else copy["sourceStartFrame"] > item["sourceStartFrame"]
            )
        ok = ok and (
            hold
            or copy["sourceStartFrame"] + copy["durationFrames"]
            <= item["sourceStartFrame"] + item["durationFrames"]
        )
        (pieces if ok else pasted).append(copy)
    return pieces, pasted


def _label(number: int, block: Mapping[str, Any]) -> str:
    words = " ".join(str(block.get("text") or "").split())
    if not words:
        return f"Row {number} (no narration)"
    return f"Row {number} “{words if len(words) <= 40 else words[:39] + '…'}”"


def changed_rows(
    baseline: Baseline, timing: Mapping[str, Any], observation: Mapping[str, Any]
) -> list[Line]:
    """One line for each script row, then any clip that belongs to no row."""
    rate = Fraction(
        baseline.manifest["timeline"]["frameRate"]["numerator"],
        baseline.manifest["timeline"]["frameRate"]["denominator"],
    )
    events = {e["eventId"]: e for e in baseline.manifest["events"]}
    blocks = [
        b
        for b in baseline.document["activeDraft"]["blocks"]
        if b["type"] in ("narration", "visual_only")
    ]
    labels = {b["id"]: _label(i, b) for i, b in enumerate(blocks, 1)}
    seen = [item for row in observation["rows"] for item in row["items"]]
    changes = {i["eventId"]: i for i in seen if "eventId" in i}
    additions = [i for i in seen if i["status"] == ["added"] and "copyOf" not in i]

    rows: list[Row] = []
    beds: list[tuple[str | None, Clip]] = []
    merged: dict[str, list[Json]] = {}
    for saved in sorted(baseline.saved["rows"], key=lambda r: r["startFrame"]):
        row_id = saved["rowId"]
        clips: list[Clip] = []
        for item in saved["items"]:
            event, change = events[item["eventId"]], changes[item["eventId"]]
            start = item["startFrame"]
            clip = Clip(
                event,
                Piece(start, start + item["durationFrames"], 0),
                item["name"] or "",
                problem=_problem(change, item, _is_hold(event)),
            )
            copies = [i for i in seen if i.get("copyOf") == item["eventId"]]
            pieces, pasted = _split(item, change, copies, clip.hold)
            # Check each accepted blade piece before joining away its identity.
            if clip.problem is None:
                for piece in pieces:
                    if piece.get("copyOf") != item["eventId"]:
                        continue
                    unreadable, framing_change = _compare_framing(item, piece)
                    if unreadable:
                        clip.problem = "Resolve did not report a clip's framing"
                    elif framing_change is not None:
                        clip.problem = "a clip was reframed"
                    if clip.problem is not None:
                        break
            if row_id is None or _is_sound_cue(event):
                if pasted:
                    clip.problem = clip.problem or "it was cut up or copied"
            else:
                additions += pasted
            if clip.hold or not any(p[k] is None for p in pieces for k in _SOURCE):
                clip.pieces = _joined(
                    [
                        Piece(
                            p["startFrame"],
                            p["startFrame"] + p["durationFrames"],
                            0
                            if clip.hold
                            else p["sourceStartFrame"] - item["sourceStartFrame"],
                        )
                        for p in pieces
                    ],
                    clip.hold or _is_sound_cue(event),
                )
            if row_id is None or _is_sound_cue(event):
                beds.append((row_id, clip))
                continue
            clips.append(clip)
            merged.setdefault(row_id, []).append(_whole(change, item, pieces))
        if clips:
            narration = next((c for c in clips if c.event["kind"] == "narration"), None)
            words = (
                _words(timing.get(row_id), dict(narration.event), rate)
                if narration
                else []
            )
            rows.append(Row(row_id, labels[row_id], clips, words, rate))
    return _report(baseline, rows, beds, additions, merged)


def _whole(change: Json, item: Json, pieces: list[Json]) -> Json:
    """The clip's full extent now, for the shared row rules."""
    if not pieces:
        return {**change, "status": ["removed"]}
    start = pieces[0]["startFrame"]
    now = {
        "startFrame": start,
        "durationFrames": pieces[-1]["startFrame"]
        + pieces[-1]["durationFrames"]
        - start,
    }
    return {
        "eventId": item["eventId"],
        "resolveItemId": item["resolveItemId"],
        "status": ["unchanged"],
        "changes": {
            k: {"before": item[k], "after": v} for k, v in now.items() if v != item[k]
        },
    }


def _report(
    baseline: Baseline,
    rows: list[Row],
    beds: list[tuple[str | None, Clip]],
    additions: list[Json],
    merged: Mapping[str, list[Json]],
) -> list[Line]:
    labels = {row.row_id: row.label for row in rows}
    placed = [a for a in additions if a["startFrame"] is not None]
    placed = [a for a in placed if a["durationFrames"] is not None]
    # The inbound review's rules say which rows moved and where new clips belong.
    where = resolve_changes(
        {
            "baselineManifest": baseline.manifest,
            "baselineDocument": baseline.document,
            "baselineMap": {
                "rows": [
                    {
                        **saved,
                        "items": [
                            i
                            for i in saved["items"]
                            if i["eventId"]
                            in {c["eventId"] for c in merged[saved["rowId"]]}
                        ],
                    }
                    for saved in baseline.saved["rows"]
                    if saved["rowId"] in merged
                ]
            },
            "observation": {
                "rows": [
                    *({"rowId": r, "items": items} for r, items in merged.items()),
                    {
                        "rowId": None,
                        "items": [
                            {k: v for k, v in a.items() if k != "copyOf"}
                            for a in placed
                        ],
                    },
                ]
            },
        },
        {},
    )
    added: dict[str, int] = {}
    loose: list[Line] = []
    gaps: list[tuple[int, int]] = []
    for entry in where["added"]:
        item, covers = entry["item"], entry["covers"]
        if len(covers) == 1:
            added[covers[0]] = added.get(covers[0], 0) + 1
            continue
        if covers:
            spot = "Over " + " and ".join(labels[r] for r in covers)
        else:
            gaps.append((item["startFrame"], item["durationFrames"]))
            before = [
                r for r in where["nowOrder"] if where["starts"][r] < item["startFrame"]
            ]
            spot = f"After {labels[before[-1]]}" if before else "Before the first row"
        loose.append(Line(spot, NOT_UNDERSTOOD, "A clip was added by hand"))
    if len(placed) != len(additions):
        loose.append(
            Line("Unplaced", NOT_UNDERSTOOD, "Resolve did not say where a new clip is")
        )

    lines: list[Line] = []
    allowed = frozenset({0})
    slides: dict[str, frozenset[int]] = {}
    ends = {
        r.row_id: max((c.end for c in r.clips if c.pieces), default=0) for r in rows
    }
    for row in rows:
        top = min(c.base.start for c in row.clips)
        now = where["starts"].get(row.row_id)
        for start, length in list(gaps):
            if now is not None and start < now:
                allowed |= {shift + length for shift in allowed}
                gaps.remove((start, length))
        if where["moved"] and now is not None:
            # After a move, a row is where it was built or follows its new neighbour.
            place = where["nowOrder"].index(row.row_id)
            above = ends[where["nowOrder"][place - 1]] if place else 0
            allowed = frozenset({0, above - top})
        edit, why = _explain(row, allowed)
        if row.row_id in added:
            edit, why = None, "a clip was added by hand"
        elif row.row_id in where["moved"]:
            edit, why = None, "this row was moved"
        if edit is None:
            lines.append(Line(row.label, NOT_UNDERSTOOD, _sentence(why)))
            length = max(c.base.end for c in row.clips) - top
            closed = {s - length for s in allowed} if now is None else set()
            # Only these can explain where the next row starts.
            allowed |= _slides(row.clips) | closed
        else:
            detail = f"Proposed: {edit.proposal}" if edit.proposal else ""
            lines.append(Line(row.label, "changed" if detail else "unchanged", detail))
            allowed = edit.after
        slides[row.row_id] = allowed | ({edit.shift} if edit else set())
    return [*lines, *_sound_lines(rows, beds, slides), *loose]


def _sentence(text: str) -> str:
    return text[:1].upper() + text[1:]


def _sound_lines(
    rows: list[Row],
    cues: list[tuple[str | None, Clip]],
    slides: Mapping[str, frozenset[int]],
) -> Iterator[Line]:
    """Music and other sound cues, unless they only followed the rows above them."""

    def followed(base: int, now: int) -> bool:
        near = [
            slides[r.row_id]
            for r in rows
            if min(c.base.start for c in r.clips) <= base
            and base <= max(c.base.end for c in r.clips)
        ]
        return now - base in frozenset({0}).union(*near)

    for row_id, clip in cues:
        if (
            clip.problem is None
            and len(clip.pieces) == 1
            and followed(clip.base.start, clip.start)
            and followed(clip.base.end, clip.end)
        ):
            continue
        label = next((r.label for r in rows if r.row_id == row_id), "no script row")
        yield Line(
            f"Sound starting in {label}",
            NOT_UNDERSTOOD,
            _sentence(clip.problem or "it was moved, trimmed, cut up or deleted"),
        )


def main(
    argv: Sequence[str] | None = None,
    *,
    resolve_factory: Callable[[], Any] | None = None,
) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output", type=Path, required=True, help="the build's results folder"
    )
    parser.add_argument("--resolve-app", type=Path, metavar="BUNDLE.app")
    args = parser.parse_args(argv)
    started = time.monotonic()
    try:
        baseline = load_baseline(args.output, allow_missing_media=True)
        with exclusive_resolve_build():
            resolve = (
                resolve_factory()
                if resolve_factory
                else _external_resolve(args.resolve_app)
            )
            observation = observe_current(
                resolve, baseline.saved, baseline.view, allow_copies=True
            )
        lines = changed_rows(baseline, word_timing(baseline), observation)
    except (ValueError, OSError, NeedsAction) as error:
        print(f"Cannot list changed rows: {error}", file=sys.stderr)
        return 2
    except Exception as error:
        print(
            f"Cannot list changed rows: Resolve could not be read "
            f"({type(error).__name__})",
            file=sys.stderr,
        )
        return 2
    print(*lines, sep="\n")
    print("Not checked: volume, effects, grades, transitions and markers.")
    print(f"Nothing was changed. Took {time.monotonic() - started:.1f} s.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
