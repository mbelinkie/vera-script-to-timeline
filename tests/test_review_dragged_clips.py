"""#2100 case 2: a clip dragged one way into another row, with nothing traded back."""

import json
from typing import Any

import pytest
from test_inbound_cut_preservation import compile_inputs, example
from test_inbound_review import case
from test_inbound_write import bind, expand, uid
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.review_corrections import corrections_for
from vera_timeline_agent.review_target_rules import (
    DRAG_UNCLEAR,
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
    data, history = example("C13")
    data["observation"] = quiet()["observation"]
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
        return next(
            e["provenance"]["blockId"]
            for e in events
            if e["kind"] == "narration"
            and e["recordRange"]["startFrame"] <= at < e["recordRange"]["endFrame"]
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
    """The narration stayed behind, so r13 did not go anywhere."""
    data = quiet()
    drag(data, "r13-v1-still-maintenance-video-page", 900)
    drag(data, GRAPHIC, 900)
    (card,) = inbound_review(data)["cards"]
    assert card["blockedReason"] == DRAG_UNCLEAR
    assert card["rows"] == ["r13", "r16"]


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
