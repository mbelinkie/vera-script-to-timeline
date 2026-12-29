"""#593: the timeline left by applying only some of a script's length changes."""

from __future__ import annotations

from collections.abc import Collection, Sequence
from typing import Any

import pytest
from test_update_timeline_cli import ROWS, _build, _transition
from timeline_mixed_compiler import Row, compile_script, row_id, uid
from vera_timeline_agent.timeline_mixed import (
    FixedFrameError,
    MixedLayoutError,
    project_mixed,
    row_extents,
)

OLD = {row: (f"clip-{row}", 10) for row in ROWS}


def _pair(
    changed: dict[str, tuple[str, int]], **kwargs: Any
) -> tuple[Any, Any, Any, Any]:
    _, base_manifest, base_view = _build("build-1", OLD, **kwargs)
    _, manifest, view = _build("build-2", {**OLD, **changed}, **kwargs)
    return base_manifest, base_view, manifest, view


def _spans(manifest: Any, kind: str = "primary_visual") -> dict[str, tuple[int, int]]:
    return {
        event["provenance"]["blockId"]: (
            event["recordRange"]["startFrame"],
            event["recordRange"]["endFrame"],
        )
        for event in manifest["events"]
        if event["kind"] == kind
    }


def test_choosing_one_of_two_length_changes_applies_only_that_one() -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    bm, bv, cm, cv = _pair(changed)
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    assert _spans(manifest) == {
        "row-1": (0, 14),
        "row-2": (14, 24),
        "row-3": (24, 34),  # row 3 keeps its old length; it only moves
    }
    assert view["timeline"] == {
        "frameRate": {"numerator": 24, "denominator": 1},
        "startFrame": 0,
        "durationFrames": 34,
    }
    # The delivery view agrees with the manifest clip for clip.
    for event in view["events"]:
        record = manifest["events"][
            [e["eventId"] for e in manifest["events"]].index(event["id"])
        ]["recordRange"]
        assert event["recordRange"] == {
            "startFrame": record["startFrame"],
            "durationFrames": record["endFrame"] - record["startFrame"],
        }
        assert event["v2Event"]["recordRange"] == record
    # Row 3's clip is the earlier one, not the current script's shorter one.
    assert {s["id"] for s in view["sources"]} == {f"src-clip-{r}" for r in ROWS}


def test_the_other_choice_leaves_the_first_row_alone_and_pulls_row_three() -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    bm, bv, cm, cv = _pair(changed)
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-3"}, ROWS)
    assert _spans(manifest) == {
        "row-1": (0, 10),
        "row-2": (10, 20),
        "row-3": (20, 26),
    }
    assert view["timeline"]["durationFrames"] == 26


def test_choosing_every_changed_row_gives_the_current_timeline() -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    bm, bv, cm, cv = _pair(changed)
    manifest, view = project_mixed(bm, bv, cm, cv, set(changed), ROWS)
    assert manifest["events"] == cm["events"]
    assert view["events"] == cv["events"]
    assert view["timeline"] == cv["timeline"]


def test_choosing_nothing_gives_the_earlier_timeline() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("clip-row-2", 14)})
    manifest, view = project_mixed(bm, bv, cm, cv, set(), ROWS)
    assert manifest["events"] == bm["events"]
    assert view["events"] == bv["events"]
    assert view["timeline"] == bv["timeline"]


def test_a_chosen_row_that_keeps_its_length_moves_nothing() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("new-picture", 10), "row-3": ("clip-row-3", 14)})
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)
    assert _spans(manifest) == {
        "row-1": (0, 10),
        "row-2": (10, 20),
        "row-3": (20, 30),
    }
    assert {e["id"]: e["sourceId"] for e in view["events"]}["event-row-2"] == (
        "src-new-picture"
    )
    assert view["timeline"]["durationFrames"] == 30


def test_row_gaps_are_kept() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    for manifest in (bm, cm):  # A two-frame gap before row 3 in both scripts.
        for event in manifest["events"]:
            if event["provenance"]["blockId"] == "row-3":
                event["recordRange"] = {
                    "startFrame": event["recordRange"]["startFrame"] + 2,
                    "endFrame": event["recordRange"]["endFrame"] + 2,
                }
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS, current_order=ROWS)
    assert _spans(manifest)["row-3"] == (26, 36)  # 22 before, plus 4


def test_a_chosen_row_whose_neighbours_changed_is_refused() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    with pytest.raises(MixedLayoutError, match="space between"):
        project_mixed(
            bm, bv, cm, cv, {"row-1"}, ROWS, current_order=("row-1", "row-3", "row-2")
        )


def test_a_row_not_in_both_builds_cannot_be_chosen() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    with pytest.raises(MixedLayoutError, match="not in both"):
        project_mixed(bm, bv, cm, cv, {"row-9"}, ROWS)


def test_markers_and_unowned_clips_tie_every_length_change_together() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    bv["markers"] = [{"id": "m", "frame": 3}]
    with pytest.raises(MixedLayoutError, match="every changed row together"):
        project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    # Without a length change nothing moves, so a marker does not matter.
    bm, bv, cm, cv = _pair({"row-2": ("new-picture", 10)})
    bv["markers"] = [{"id": "m", "frame": 3}]
    project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)


def test_a_music_bed_follows_the_rows_it_covers() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("clip-row-2", 14)}, bed="theme")
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)
    music = next(e for e in manifest["events"] if e["kind"] == "music")
    assert music["recordRange"] == {"startFrame": 0, "endFrame": 34}
    assert music["music"]["requestedEndFrame"] == 34
    assert music["sourceRange"] == {"startFrame": 0, "endFrame": 34}
    shown = next(e for e in view["events"] if e["id"] == "music-cue")
    assert shown["recordRange"] == {"startFrame": 0, "durationFrames": 34}
    assert shown["sourceRange"] == {"startFrame": 0, "durationFrames": 34}
    assert shown["v2Event"] is music
    # Row 2 was not chosen: the earlier bed is stretched, not the current one.
    manifest, _ = project_mixed(bm, bv, cm, cv, set(), ROWS)
    assert next(e for e in manifest["events"] if e["kind"] == "music")[
        "recordRange"
    ] == {"startFrame": 0, "endFrame": 30}


def test_a_short_bed_keeps_its_length_and_moves_with_its_row() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)}, bed="theme", short_bed=True)
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    music = next(e for e in manifest["events"] if e["kind"] == "music")
    # Row 3 now starts at 24; the 6-frame bed on it moves, it is not stretched.
    assert music["recordRange"] == {"startFrame": 24, "endFrame": 30}


def test_a_transition_travels_with_its_cut_and_is_rewritten_only_for_both_rows() -> (
    None
):
    plan = {**_transition(), "boundaryFrame": 10, "startFrame": 8, "endFrame": 12}
    current_plan = {
        **plan,
        "requestedDurationFrames": 6,
        "startFrame": 7,
        "endFrame": 13,
    }
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)}, transitions=[plan])
    cm["transitions"] = [
        {**current_plan, "boundaryFrame": 14, "startFrame": 11, "endFrame": 17}
    ]
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    (moved,) = manifest["transitions"]
    # Row 2 is not chosen, so the cut keeps the earlier dissolve and only moves.
    assert (moved["boundaryFrame"], moved["startFrame"], moved["endFrame"]) == (
        14,
        12,
        16,
    )
    assert moved["requestedDurationFrames"] == 4
    both, _ = project_mixed(bm, bv, cm, cv, {"row-1", "row-2"}, ROWS)
    assert both["transitions"][0]["requestedDurationFrames"] == 6
    assert both["transitions"][0]["boundaryFrame"] == 14


def test_extents_leave_out_music() -> None:
    bm, *_ = _pair({}, bed="theme")
    assert row_extents(bm)["row-1"] == (0, 10)


# --- Against the real compiler: a projection is what it builds for that script.


def _ids(rows: Sequence[Row], headings: Collection[int] = ()) -> list[str]:
    """Block IDs in script order, with the headings where they stand."""
    return [
        block
        for number, *_ in rows
        for block in (
            *([uid(number * 100 + 50)] if number in headings else []),
            row_id(number),
        )
    ]


def _project(
    before: Sequence[Row],
    after: Sequence[Row],
    chosen: Collection[int],
    mixed: Sequence[Row],
    fixed_music: Collection[str] | None = None,
    **script: Any,
) -> tuple[Any, Any]:
    return project_mixed(
        *compile_script(before, **script),
        *compile_script(after, **script),
        {row_id(number) for number in chosen},
        _ids(before),
        current_order=_ids(after),
        blocks=_ids(mixed, script.get("headings") or ()),
        fixed_music=fixed_music,
    )


def _assert_as_compiled(
    before: Sequence[Row],
    after: Sequence[Row],
    chosen: Collection[int],
    mixed: Sequence[Row],
    fixed_music: Collection[str] | None = None,
    **script: Any,
) -> tuple[Any, Any]:
    """Choosing these rows gives all the compiler builds for the mixed script."""
    manifest, view = _project(before, after, chosen, mixed, fixed_music, **script)
    wanted, wanted_view = compile_script(mixed, **script)
    for key in ("sources", "preparationBindings"):  # Listed by first use.
        for value in (manifest, wanted, view, wanted_view):
            if key in value:
                value[key].sort(
                    key=lambda item: item.get("id") or item["requirementKey"]
                )
    del manifest["document"], wanted["document"]  # It names the whole script.
    assert manifest == wanted
    assert view == wanted_view
    return manifest, view


THREE: list[Row] = [(1, 10), (2, 10), (3, 10)]


@pytest.mark.parametrize(
    ("chosen", "mixed"),
    [
        ({1}, [(1, 14), (2, 10), (3, 10)]),
        ({3}, [(1, 10), (2, 10), (3, 6)]),
        ({1, 3}, [(1, 14), (2, 10), (3, 6)]),
        (set(), THREE),
    ],
)
def test_manifest_and_view_agree_on_the_length_of_any_choice(
    chosen: set[int], mixed: list[Row]
) -> None:
    after: list[Row] = [(1, 14), (2, 10), (3, 6)]
    manifest, view = _assert_as_compiled(THREE, after, chosen, mixed)
    length = sum(row[1] for row in mixed)
    assert manifest["timeline"]["durationFrames"] == length
    assert manifest["durationBasis"]["recordFrames"] == length
    assert view["timeline"] == manifest["timeline"]


def test_a_note_on_a_cut_stays_when_the_cut_does() -> None:
    # A swap of the same length, then a change of length after the note's cut.
    before: list[Row] = [(1, 10), (2, 10), (3, 10, "quote")]
    base, base_view = compile_script(before, note=(1, 2))
    manifest, view = project_mixed(
        base,
        base_view,
        *compile_script([(1, 10), (2, 10), (3, 10)], note=(1, 2)),
        {row_id(3)},
        _ids(before),
    )
    assert view["markers"] == base_view["markers"] != []
    assert [e for e in manifest["events"] if e["kind"] == "script_marker"] == [
        view["markers"][0]["provenance"]
    ]
    after: list[Row] = [(1, 10), (2, 10), (3, 14)]
    _, view = _assert_as_compiled(THREE, after, {3}, after, note=(1, 2))
    assert [marker["frame"] for marker in view["markers"]] == [10]


@pytest.mark.parametrize(
    ("after", "chosen", "mixed"),
    [
        ([(1, 14), (2, 10), (3, 10)], 1, [(1, 14), (2, 10), (3, 10)]),
        ([(1, 10), (4, 5), (2, 10), (3, 10)], 4, None),
    ],
)
def test_a_note_on_a_cut_that_moves_or_opens_is_refused(
    after: list[Row], chosen: int, mixed: list[Row] | None
) -> None:
    note = (1, 2)
    base = compile_script(THREE, note=note)
    current = compile_script(after, note=None)
    with pytest.raises(FixedFrameError, match="belong to no row"):
        project_mixed(
            *base,
            *current,
            {row_id(chosen)},
            _ids(THREE),
            current_order=_ids(after),
            blocks=_ids(mixed or after),
        )


def test_music_never_plays_past_the_end_of_its_file() -> None:
    after: list[Row] = [(1, 10), (2, 15), (3, 10)]
    # The compiler also marks where the song runs out, and so does this.
    manifest, view = _assert_as_compiled(THREE, after, {2}, after, bed=(1, 3, 32))
    music = next(e for e in manifest["events"] if e["kind"] == "music")
    assert music["recordRange"] == {"startFrame": 0, "endFrame": 32}
    assert music["sourceRange"] == {"startFrame": 0, "endFrame": 32}
    assert music["music"]["requestedEndFrame"] == 35
    assert [marker["frame"] for marker in view["markers"]] == [32]


@pytest.mark.parametrize(
    ("bed", "extra"),
    [
        ((1, 3, 22), {}),  # Too short before and after.
        ((2, 3, 22), {}),  # Starts on a later row.
        ((1, 3, 60), {}),
        ((1, 3, 60), {"trim": 5}),
        ((1, 3, 37), {"trim": 5}),  # The trim leaves 32 frames.
    ],
)
def test_music_is_as_long_as_the_compiler_makes_it(
    bed: tuple[int, int, int], extra: dict[str, Any]
) -> None:
    after: list[Row] = [(1, 14), (2, 15), (3, 10)]
    _assert_as_compiled(
        THREE, after, {2}, [(1, 10), (2, 15), (3, 10)], bed=bed, **extra
    )
    _assert_as_compiled(
        THREE, after, {1}, [(1, 14), (2, 10), (3, 10)], bed=bed, **extra
    )


def test_music_that_may_be_fixed_at_its_end_is_not_stretched() -> None:
    after: list[Row] = [(1, 10), (2, 15), (3, 10)]
    with pytest.raises(MixedLayoutError, match="how the script fixes this music"):
        _project(THREE, after, {2}, after, bed=(1, 3, 60), pinned_out=50)


def test_music_pinned_where_a_row_ends_is_not_stretched_past_its_pin() -> None:
    """Source Out is 30, which is also where row 3 ends in both builds."""
    after: list[Row] = [(1, 10), (2, 15), (3, 5)]
    mixed: list[Row] = [(1, 10), (2, 15), (3, 10)]
    song: dict[str, Any] = {"bed": (1, 3, 60), "cue": 30}
    wanted, _ = compile_script(mixed, **song)
    bed = next(e for e in wanted["events"] if e["kind"] == "music")
    assert bed["recordRange"] == {"startFrame": 0, "endFrame": 30}
    # The two builds alone do not say it is pinned; the scripts do.
    for fixed in (None, {uid(62)}):
        with pytest.raises(MixedLayoutError, match="how the script fixes this music"):
            _project(THREE, after, {2}, mixed, fixed_music=fixed, **song)
    # A bed that simply runs to the end of the row still follows it.
    _assert_as_compiled(THREE, after, {2}, mixed, fixed_music=set(), bed=(1, 3, 60))


def test_a_pin_moved_along_with_its_row_is_still_a_pin() -> None:
    """Source Out goes from 30 to 40 while the rows under it grow as much."""
    after: list[Row] = [(1, 10), (2, 15), (3, 15)]
    base = compile_script(THREE, bed=(1, 3, 60), cue=30)
    current = compile_script(after, bed=(1, 3, 60), cue=40)
    with pytest.raises(MixedLayoutError, match="how the script fixes this music"):
        project_mixed(*base, *current, {row_id(2)}, _ids(THREE), fixed_music={uid(62)})


def test_a_cue_ending_in_a_row_that_another_change_moves_waits_for_both() -> None:
    """Cut to #2106: row 4 alone never moves the cue's end."""
    before: list[Row] = [(1, 10), (2, 10), (3, 10), (4, 10)]
    after: list[Row] = [(1, 10), (2, 12), (3, 10), (4, 14)]
    with pytest.raises(MixedLayoutError, match="have to be updated together"):
        _project(before, after, {4}, after, bed=(1, 3, 24), cue=True)


def test_music_of_unknown_length_is_not_made_longer() -> None:
    changed = {"row-1": ("clip-row-1", 6), "row-2": ("clip-row-2", 14)}
    bm, bv, cm, cv = _pair(changed, bed="theme")
    del bm["sources"], cm["sources"]
    with pytest.raises(MixedLayoutError, match="how long the music file is"):
        project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS, fixed_music=())


QUOTES: list[Row] = [(1, 10), (2, 10, "quote"), (3, 10, "quote")]


def test_a_picture_shared_by_two_quotes_moves_with_both() -> None:
    after: list[Row] = [(1, 14), *QUOTES[1:]]
    manifest, view = _assert_as_compiled(QUOTES, after, {1}, after)
    picture = next(e for e in manifest["events"] if e.get("quoteBackgroundParts"))
    assert picture["recordRange"] == {"startFrame": 14, "endFrame": 34}
    assert [part["recordRange"] for part in picture["quoteBackgroundParts"]] == [
        {"startFrame": 14, "endFrame": 24},
        {"startFrame": 24, "endFrame": 34},
    ]
    assert picture in [event["v2Event"] for event in view["events"]]


def test_quotes_that_share_a_picture_change_length_together_or_not_at_all() -> None:
    after: list[Row] = [(1, 10), (2, 12, "quote"), (3, 16, "quote")]
    _assert_as_compiled(QUOTES, after, {2, 3}, after)
    for chosen in ({2}, {3}):
        with pytest.raises(MixedLayoutError, match="share one picture"):
            _project(QUOTES, after, chosen, after)


def test_neighboring_quotes_with_their_own_pictures_are_updated_together() -> None:
    """Cut to #2106: these could be chosen one at a time."""
    before: list[Row] = [(1, 10), (2, 10, "own page"), (3, 10, "own page")]
    after: list[Row] = [(1, 10), (2, 12, "own page"), (3, 16, "own page")]
    _assert_as_compiled(before, after, {2, 3}, after)
    for chosen in ({2}, {3}):
        with pytest.raises(MixedLayoutError, match="may share one picture"):
            _project(before, after, chosen, after)


def test_a_row_put_between_or_taken_from_between_quotes_is_refused() -> None:
    between: list[Row] = [(1, 10), (2, 10, "quote"), (4, 5), (3, 10, "quote")]
    for before, after in ((QUOTES, between), (between, QUOTES)):
        with pytest.raises(MixedLayoutError, match="share one picture"):
            _project(before, after, {4}, after)


@pytest.mark.parametrize(
    ("before", "after", "chosen", "mixed"),
    [
        # Added: in the middle, first and last, beside a change not chosen.
        (
            THREE,
            [(1, 10), (4, 5), (2, 10), (3, 14)],
            {4},
            [(1, 10), (4, 5), *THREE[1:]],
        ),
        (THREE, [(4, 5), (1, 10), (2, 10), (3, 14)], {4}, [(4, 5), *THREE]),
        (THREE, [(1, 14), (2, 10), (3, 10), (4, 5)], {4}, [*THREE, (4, 5)]),
        # Removed: the same three places.
        (THREE, [(1, 10), (3, 14)], {2}, [(1, 10), (3, 10)]),
        (THREE, [(2, 10), (3, 14)], {1}, [(2, 10), (3, 10)]),
        (THREE, [(1, 14), (2, 10)], {3}, [(1, 10), (2, 10)]),
        # Reordered: two rows of unlike length trade places.
        (
            [(1, 10), (2, 6), (3, 10)],
            [(2, 6), (1, 10), (3, 14)],
            {2},
            [(2, 6), (1, 10), (3, 10)],
        ),
        # All three at once, beside a change not chosen.
        (
            [(1, 10), (2, 6), (3, 10), (5, 8)],
            [(3, 10), (1, 14), (4, 5), (5, 8)],
            {2, 3, 4},
            [(3, 10), (1, 10), (4, 5), (5, 8)],
        ),
        # A spoken quote row is added, removed and moved with all it carries.
        (THREE, [(1, 10), (4, 5, "quote"), *THREE[1:]], {4}, None),
        ([(1, 10), (4, 5, "quote"), *THREE[1:]], THREE, {4}, None),
        (
            [(4, 5, "quote"), *THREE],
            [(1, 10), (4, 5, "quote"), *THREE[1:]],
            {4},
            None,
        ),
    ],
)
def test_rows_added_removed_and_reordered_give_the_compiled_script(
    before: list[Row], after: list[Row], chosen: set[int], mixed: list[Row] | None
) -> None:
    _assert_as_compiled(before, after, chosen, mixed or after)


@pytest.mark.parametrize(
    "after",
    [
        [(1, 10), (4, 5), (2, 10), (3, 10)],
        [(1, 10), (3, 10)],
    ],
)
def test_music_follows_a_row_added_or_removed_under_it(after: list[Row]) -> None:
    chosen = {number for number, *_ in set(after) ^ set(THREE)}
    for frames in (60, 28):
        _assert_as_compiled(THREE, after, chosen, after, bed=(1, 3, frames))


def test_a_heading_opens_whichever_row_now_follows_it() -> None:
    headings = {2: "Second part"}
    after: list[Row] = [(1, 14), (2, 10), (3, 6)]
    mixed: list[Row] = [(1, 14), (2, 10), (3, 10)]
    _assert_as_compiled(THREE, after, {1}, mixed, headings=headings)


def test_rows_apart_by_a_gap_are_not_reordered() -> None:
    bm, bv, cm, cv = _pair({})
    for event in bm["events"]:
        if event["provenance"]["blockId"] == "row-3":
            event["recordRange"] = {"startFrame": 22, "endFrame": 32}
    swapped = ("row-1", "row-3", "row-2")
    with pytest.raises(MixedLayoutError, match="space or an overlap"):
        project_mixed(
            bm, bv, cm, cv, {"row-1"}, ROWS, current_order=ROWS, blocks=swapped
        )


def test_a_short_bed_whose_fade_was_cut_down_is_not_stretched() -> None:
    before: list[Row] = [(1, 4), (2, 4), (3, 10)]
    after: list[Row] = [(1, 4), (2, 9), (3, 10)]
    with pytest.raises(MixedLayoutError, match="too short for its fade"):
        _project(before, after, {2}, after, bed=(1, 2, 60))


def test_music_may_grow_as_far_as_either_build_plays_the_same_file() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("clip-row-2", 14)}, bed="theme")
    del bm["sources"], cm["sources"]
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)
    music = next(e for e in manifest["events"] if e["kind"] == "music")
    assert music["sourceRange"] == {"startFrame": 0, "endFrame": 34}


def test_two_beds_are_never_put_over_each_other() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)}, bed="theme")
    for manifest in (bm, cm):
        bed = next(e for e in manifest["events"] if e["kind"] == "music")
        manifest["events"].append({**bed, "eventId": "second-cue"})
    with pytest.raises(MixedLayoutError, match="over each other"):
        project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)


def test_a_changed_file_shared_with_a_row_left_alone_is_refused() -> None:
    same = {"row-1": ("clip-row-3", 14)}
    bm, bv, cm, cv = _pair(same)
    next(s for s in cv["sources"] if s["id"] == "src-clip-row-3")["contentHash"] = "new"
    with pytest.raises(MixedLayoutError, match="a file that several rows use"):
        project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
