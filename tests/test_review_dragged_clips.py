"""#2100 case 2: a clip dragged one way into another row, with nothing traded back."""

import json
from typing import Any

import pytest
from test_inbound_cut_preservation import compile_inputs
from test_inbound_review import case
from test_inbound_write import bind, expand, quiet_edges, uid
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.review_corrections import corrections_for
from vera_timeline_agent.review_target_rules import (
    CLIP_IN_GAP,
    DRAG_UNCLEAR,
    MERGE_MOVED,
    inbound_review,
    outbound_resolve_rows,
)
from vera_timeline_agent.v2_package import _compiler_hash

Json = dict[str, Any]
ACCEPT = "Accept Resolve"


def drag(data: Json, event: str, by: int, **changes: Any) -> Json:
    """Move one clip by so many frames, as a drag in Resolve does."""
    saved = next(
        i
        for r in data["baselineMap"]["rows"]
        for i in r["items"]
        if event == i["eventId"]
    )
    clip: Json = next(
        i
        for r in data["observation"]["rows"]
        for i in r["items"]
        if i.get("eventId") == event
    )
    after = {"startFrame": saved["startFrame"] + by, **changes}
    clip["status"] = ["moved"]
    clip["changes"] = {k: {"before": saved[k], "after": v} for k, v in after.items()}
    return clip


def quiet(name: str = "C13") -> Json:
    """An example with nothing changed in Resolve."""
    data = case(name)
    for row in data["observation"]["rows"]:
        for item in row["items"]:
            item["status"] = ["unchanged"]
            item.pop("changes", None)
    return data


def test_a_later_row_move_carries_the_dragged_picture_with_its_new_row() -> None:
    data = quiet()
    history: Json = {}
    drag(data, "r6-v2-sensor-opening_0817", 600)
    sources = expand(data, history)
    original = json.dumps(data["currentDocument"]).encode()
    cards = inbound_review(data, history)["cards"]
    answers = {c["rows"][0]: ACCEPT for c in cards}
    script = reconcile_script(original, data, answers, history)

    def under(source: bytes) -> str:
        """The row being spoken when the dragged picture appears."""
        events = compile_inputs(bind(source, sources))["events"]
        (clip,) = (
            e
            for e in events
            if (e.get("resolveClip") or {}).get("name") == "sensor-opening_0817"
        )
        at = clip["recordRange"]["startFrame"]
        return str(
            next(
                e["provenance"]["blockId"]
                for e in events
                if e["kind"] == "narration"
                and e["recordRange"]["startFrame"] <= at < e["recordRange"]["endFrame"]
            )
        )

    assert under(script) == uid("r8")
    document = json.loads(script)
    blocks = document["activeDraft"]["blocks"]
    at = next(i for i, b in enumerate(blocks) if b["id"] == uid("r6"))
    blocks.insert(1, blocks.pop(at))
    for index, block in enumerate(blocks):
        block["orderKey"] = f"a{index:08d}"
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    assert under(json.dumps(document).encode()) == uid("r8")


def clips(data: Json, script: bytes, row: str) -> dict[str, int]:
    block = next(
        b for b in json.loads(script)["activeDraft"]["blocks"] if b["id"] == row
    )
    return {c["name"]: c["offset"] for c in block["resolveCut"]["clips"]}


def accept(data: Json, choice: str = ACCEPT) -> bytes:
    cards = inbound_review(data)["cards"]
    return reconcile_script(
        json.dumps(data["currentDocument"]).encode(),
        data,
        {c["rows"][0]: choice for c in cards if not c["blocked"]},
    )


GRAPHIC = "r13-v2-gfx-highlight-50000"
CUTAWAY = "r6-v2-sensor-opening_0817"


def test_one_card_covers_both_rows_and_moves_the_clip() -> None:
    data = quiet()
    drag(data, CUTAWAY, 610)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r6", "r8"] and not card["blocked"]
    # A script change to either row now waits for this one.
    assert outbound_resolve_rows(data) == {"r6", "r8"}
    script = accept(data)
    assert clips(data, script, "r6") == {"oc-dock": 0}
    assert clips(data, script, "r8")["sensor-opening_0817"] == 10
    before = json.dumps(data["currentDocument"]).encode()
    assert accept(data, "Keep current script") == before


def test_the_dragged_clip_keeps_its_trim_and_framing() -> None:
    data = quiet()
    clip = drag(data, CUTAWAY, 610, durationFrames=100, sourceEndFrame=100)
    history = {"framing": {clip["resolveItemId"]: {"after": {"ZoomX": 1.2}}}}
    (card,) = inbound_review(data, history)["cards"]
    script = json.loads(
        reconcile_script(
            json.dumps(data["currentDocument"]).encode(),
            data,
            {card["rows"][0]: ACCEPT},
            history,
        )
    )
    row = next(b for b in script["activeDraft"]["blocks"] if b["id"] == "r8")
    (moved,) = (
        c for c in row["resolveCut"]["clips"] if c["name"] == "sensor-opening_0817"
    )
    assert (moved["durationFrames"], moved["sourceEndFrame"]) == (100, 100)
    assert moved["framing"] == {"ZoomX": 1.2}


def test_a_picture_dragged_over_a_request_offers_to_fulfil_it() -> None:
    """The same as adding that picture there (T12)."""
    data = quiet()
    drag(data, CUTAWAY, 3300, durationFrames=300)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r6", "r17"] and card["fulfils"]


def test_a_clip_that_still_touches_its_row_stays_there() -> None:
    data = quiet()
    drag(data, CUTAWAY, 290)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r6"]
    assert clips(data, accept(data), "r6")["sensor-opening_0817"] == 290


@pytest.mark.parametrize(
    ("event", "by", "rows"),
    [
        (CUTAWAY, 450, ["r6", "r7", "r8"]),  # Across two other rows.
        (CUTAWAY, 5400, ["r6"]),  # Parked after the last row.
    ],
)
def test_a_clip_no_single_row_holds_is_blocked(
    event: str, by: int, rows: list[str]
) -> None:
    data = quiet()
    drag(data, event, by)
    (card,) = inbound_review(data)["cards"]
    assert card["blocked"] and card["blockedReason"] == DRAG_UNCLEAR
    assert card["rows"] == rows
    before = json.dumps(data["currentDocument"]).encode()
    assert accept(data) == before


def test_dragging_a_picture_and_its_graphic_away_is_not_a_row_move() -> None:
    """The words stayed behind, so r13 did not go anywhere. Its pictures did."""
    data = quiet()
    drag(data, "r13-v1-still-maintenance-video-page", 900)
    drag(data, GRAPHIC, 900)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r13", "r16"] and "rows-moved" not in card["kinds"]
    script = accept(data)
    assert clips(data, script, "r13") == {}
    assert {"still-maintenance-video-page", "gfx-highlight-50000"} <= set(
        clips(data, script, "r16")
    )


def test_a_drag_beside_a_new_visual_that_joins_rows_is_blocked() -> None:
    data = quiet()
    drag(data, CUTAWAY, 610)
    data["observation"]["rows"].append(
        {
            "rowId": None,
            "items": [
                {
                    "status": ["added"],
                    "resolveItemId": "wide",
                    "trackKind": "video",
                    "trackIndex": 3,
                    "startFrame": 2100,
                    "durationFrames": 600,
                    "sourceStartFrame": 0,
                    "sourceEndFrame": 600,
                    "mediaId": "media-western-pier_0819",
                    "name": "wide",
                }
            ],
        }
    )
    (card,) = inbound_review(data)["cards"]
    assert card["blocked"] and card["blockedReason"] == DRAG_UNCLEAR


def test_keeping_the_script_remembers_where_the_clip_was() -> None:
    def state(by: int, ripple: int = 0) -> str:
        data = quiet()
        drag(data, CUTAWAY, by)
        for row in data["baselineMap"]["rows"]:
            for item in row["items"]:
                if ripple and item["startFrame"] >= 2100:
                    drag(data, item["eventId"], ripple)
        (card, *_) = inbound_review(data)["cards"]
        (queued,) = corrections_for(
            data, {}, [{**card, "decision": "Keep current script"}]
        )
        assert queued["rows"] == ["r6", "r8"]
        assert queued["resolveItemIds"] == ["res-" + CUTAWAY]
        return str(queued["resolveState"])

    assert state(610) != state(620)
    # Everything from r8 on slid by 24 frames, the dragged clip with it.
    assert state(610) == state(634, 24)


def delete(data: Json, *events: str) -> None:
    for row in data["observation"]["rows"]:
        for item in row["items"]:
            if item.get("eventId") in events:
                item.pop("changes", None)
                item["status"] = ["removed"]


def ripple(data: Json, start: int, by: int) -> None:
    """Close or open a gap: every clip from this frame on slides."""
    for row in data["baselineMap"]["rows"]:
        for item in row["items"]:
            if item["startFrame"] >= start:
                drag(data, item["eventId"], by)


def add(data: Json, start: int, length: int, track: int) -> None:
    data["observation"]["rows"].append(
        {
            "rowId": None,
            "items": [
                {
                    "status": ["added"],
                    "resolveItemId": "new",
                    "trackKind": "video",
                    "trackIndex": track,
                    "startFrame": start,
                    "durationFrames": length,
                    "sourceStartFrame": 0,
                    "sourceEndFrame": length,
                    "mediaId": "media-western-pier_0819",
                    "name": "new",
                }
            ],
        }
    )


def test_a_picture_running_over_the_next_row_does_not_hold_the_dragged_clip() -> None:
    """r6's picture is an L cut over r7, and its cutaway now lies over r7."""
    data = quiet()
    drag(data, "r6-v1-oc-dock", 0, durationFrames=312, sourceEndFrame=312)
    drag(data, CUTAWAY, 300, trackIndex=3)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r6", "r7"] and not card["blocked"]
    script = accept(data)
    assert "sensor-opening_0817" not in clips(data, script, "r6")
    assert clips(data, script, "r7")["sensor-opening_0817"] == 0


def test_another_rows_overhang_does_not_make_a_drag_unclear() -> None:
    data = quiet()
    drag(data, "r5-v1-probe-response_0816", 0, durationFrames=132, sourceEndFrame=132)
    drag(data, "r7-v2-channel-light_0818", -300)
    cards = inbound_review(data)["cards"]
    assert [(c["rows"], c["blocked"]) for c in cards] == [
        (["r6", "r7"], False),
        (["r5"], False),
    ]


def test_a_clip_laid_over_words_whose_pictures_left_is_not_a_new_row() -> None:
    data = quiet()
    for event in ("r5-v1-piling-housing_0815", "r5-v1-probe-response_0816"):
        drag(data, event, 600, trackIndex=3)
    add(data, 1200, 300, 1)
    (card,) = inbound_review(data)["cards"]
    assert "new-row" not in card["kinds"] and set(card["rows"]) == {"r5", "r7"}


@pytest.mark.parametrize("event", ["r6-v1-oc-dock", CUTAWAY])
def test_a_clip_dragged_into_a_hole_is_blocked(event: str) -> None:
    """A script can't hold the hole r7 left, so the clip would land on r8."""
    data = quiet()
    delete(data, "r7-a1-vo-r7", "r7-v1-oc-dock-2", "r7-v2-channel-light_0818")
    drag(data, event, 300)
    card = next(c for c in inbound_review(data)["cards"] if "r6" in c["rows"])
    assert card["blockedReason"] == DRAG_UNCLEAR


def test_a_picture_extended_over_its_neighbour_after_a_ripple_is_no_drag() -> None:
    data = quiet()
    ripple(data, 2400, -24)
    drag(data, "r8-a1-vo-r8", 0, durationFrames=276, sourceEndFrame=276)
    drag(data, "r8-v1-harbor-wake_0821", 0, durationFrames=376, sourceEndFrame=376)
    delete(data, "r9-v1-narrow-opening_0822")
    cards = inbound_review(data)["cards"]
    assert [c["rows"] for c in cards] == [["r8"], ["r9"]]
    assert all(c.get("blockedReason") != DRAG_UNCLEAR for c in cards)


def test_pictures_nudged_while_the_words_stay_are_saved_where_they_are() -> None:
    data = quiet()
    drag(data, "r13-v1-still-maintenance-video-page", 20)
    drag(data, GRAPHIC, 20)
    assert clips(data, accept(data), "r13") == {
        "still-maintenance-video-page": 20,
        "gfx-highlight-50000": 120,
    }


def test_a_picture_left_from_a_deleted_row_moves_no_other_row() -> None:
    data = quiet()
    ripple(data, 2100, -300)
    delete(data, "r7-a1-vo-r7", "r7-v1-oc-dock-2")
    drag(data, "r7-v2-channel-light_0818", -600)
    (card,) = inbound_review(data)["cards"]
    assert card["blocked"] and set(card["rows"]) == {"r5", "r7"}


def test_joining_rows_that_also_moved_is_blocked() -> None:
    data = quiet()
    ripple(data, 1500, 300)
    for row in data["baselineMap"]["rows"]:
        for item in row["items"]:
            if 2400 <= item["startFrame"] < 2700:
                drag(data, item["eventId"], -900)
            elif item["startFrame"] >= 2700:
                drag(data, item["eventId"], 0)
    add(data, 1550, 300, 2)
    card = next(c for c in inbound_review(data)["cards"] if "merge" in c["kinds"])
    assert card["blockedReason"] == MERGE_MOVED


def test_a_dragged_clip_is_placed_from_the_words_not_an_early_graphic() -> None:
    """r8's graphic was built starting 30 frames before its words."""
    data = quiet()
    for row in data["baselineMap"]["rows"]:
        for item in row["items"]:
            if item["eventId"] == "r8-v2-gfx-wake-timing":
                item["startFrame"] = 2070
    drag(data, CUTAWAY, 610, trackIndex=3)
    script = accept(data)
    # The compiler starts the row at its words, so offsets count from there.
    assert clips(data, script, "r8")["sensor-opening_0817"] == 10
    assert clips(data, script, "r8")["gfx-wake-timing"] == -30


@pytest.mark.parametrize("row", ["r1", "r6", "r8"])
def test_words_trimmed_to_start_after_their_pictures_are_blocked(row: str) -> None:
    """A script starts each row at its words, so it can't hold that gap."""
    data = quiet()
    quiet_edges(data)
    drag(data, f"{row}-a1-vo-{row}", 12, durationFrames=288, sourceStartFrame=12)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == [row] and card["blockedReason"] == CLIP_IN_GAP


def test_the_same_trim_with_the_gap_closed_is_accepted() -> None:
    data = quiet()
    quiet_edges(data)
    ripple(data, 2101, -12)
    drag(data, "r8-a1-vo-r8", 0, durationFrames=288, sourceStartFrame=12)
    drag(data, "r8-v1-western-pier_0819", 0, durationFrames=88, sourceStartFrame=12)
    (card,) = inbound_review(data)["cards"]
    assert not card["blocked"]
    saved = clips(data, accept(data), "r8")
    assert (saved["western-pier_0819"], saved["buoy-current_0820"]) == (0, 88)


def test_a_picture_parked_after_the_last_row_is_blocked() -> None:
    data = quiet()
    drag(data, "r22-v1-closing-wide_0827", 400)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r22"] and card["blockedReason"] == DRAG_UNCLEAR


def test_a_clip_added_over_one_rows_words_is_not_a_merge() -> None:
    """r7's picture is an L cut over r8, where the new clip starts."""
    data = quiet()
    drag(data, "r7-v1-oc-dock-2", 0, durationFrames=312, sourceEndFrame=312)
    add(data, 2100, 100, 3)
    cards = inbound_review(data)["cards"]
    assert [(c["rows"], c["blocked"]) for c in cards] == [
        (["r7"], False),
        (["r8"], False),
    ]


R7 = ("r7-a1-vo-r7", "r7-v1-oc-dock-2", "r7-v2-channel-light_0818")
R5 = ("r5-a1-vo-r5", "r5-v1-piling-housing_0815", "r5-v1-probe-response_0816")


def inserted_with_a_tail(data: Json) -> None:
    ripple(data, 2400, 80)
    add(data, 2400, 92, 1)


def head_trim_after_a_shorter_row(data: Json) -> None:
    quiet_edges(data)
    ripple(data, 2400, -50)
    drag(data, "r8-a1-vo-r8", 0, durationFrames=250, sourceEndFrame=250)
    drag(data, "r8-v1-harbor-wake_0821", 0, durationFrames=50, sourceEndFrame=50)
    drag(data, "r9-a1-vo-r9", -26, durationFrames=276, sourceStartFrame=24)


def head_trim_under_an_l_cut(data: Json) -> None:
    quiet_edges(data)
    drag(data, "r5-v1-probe-response_0816", 0, durationFrames=160, sourceEndFrame=160)
    drag(data, "r6-v1-oc-dock", 40, durationFrames=260, sourceStartFrame=40)
    drag(data, "r6-a1-vo-r6", 24, durationFrames=276, sourceStartFrame=24)


def dragged_half_into_a_hole(data: Json) -> None:
    delete(data, *R5)
    drag(data, "r7-v2-channel-light_0818", -350)


def nudged_into_a_hole(data: Json) -> None:
    delete(data, *R7)
    drag(data, "r8-v2-gfx-wake-timing", -100)


def stretched_forward_over_a_hole(data: Json) -> None:
    delete(data, *R7)
    drag(data, "r6-v1-oc-dock", 0, durationFrames=600, sourceEndFrame=600)


def joined_across_trimmed_words(data: Json) -> None:
    quiet_edges(data)
    drag(data, "r7-a1-vo-r7", 0, durationFrames=276, sourceEndFrame=276)
    add(data, 1850, 300, 1)


def stretched_back_over_a_hole(data: Json) -> None:
    delete(data, *R7)
    drag(data, "r8-v1-western-pier_0819", -300, durationFrames=400)


@pytest.mark.parametrize(
    ("edit", "row"),
    [
        (inserted_with_a_tail, "r9"),
        (head_trim_after_a_shorter_row, "r9"),
        (head_trim_under_an_l_cut, "r6"),
        (dragged_half_into_a_hole, "r6"),
        (nudged_into_a_hole, "r8"),
        (stretched_forward_over_a_hole, "r6"),
        (stretched_back_over_a_hole, "r8"),
        (joined_across_trimmed_words, "r7"),
    ],
)
def test_a_clip_lying_in_a_gap_between_words_is_blocked(edit: Any, row: str) -> None:
    """The next build closes the gap, and the clip would land on other words."""
    data = quiet()
    edit(data)
    cards = inbound_review(data)["cards"]
    card = next(c for c in cards if row in c["rows"])
    assert card["blocked"] and card["blockedReason"] == CLIP_IN_GAP


def test_a_new_row_fills_its_gap_so_a_j_cut_over_it_is_accepted() -> None:
    data = quiet()
    ripple(data, 2400, 80)
    add(data, 2400, 80, 1)
    drag(data, "r9-v1-narrow-opening_0822", 68, durationFrames=312, trackIndex=2)
    cards = inbound_review(data)["cards"]
    assert sorted(c["rows"] for c in cards) == [["r8b"], ["r9"]]
    assert not any(c["blocked"] for c in cards)


def test_a_picture_may_finish_after_its_own_words_were_cut_short() -> None:
    data = quiet()
    quiet_edges(data)
    drag(data, "r7-a1-vo-r7", 0, durationFrames=276, sourceEndFrame=276)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r7"] and not card["blocked"]
