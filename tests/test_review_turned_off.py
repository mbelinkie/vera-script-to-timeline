"""#2100 case 3: a clip turned off in Resolve keeps its frames but isn't shown."""

import json
from typing import Any

import pytest
from test_review_dragged_clips import ACCEPT, CUTAWAY, GRAPHIC, accept, drag, quiet
from vera_timeline_agent.review_narration import UNVERIFIED_AUDIO, older_read
from vera_timeline_agent.review_target_rules import (
    ENABLED_UNREAD,
    TURNED_OFF,
    UNREADABLE_CLIP,
    inbound_review,
    outbound_resolve_rows,
)

Json = dict[str, Any]


def read(data: Json) -> None:
    """A read that records each clip as turned on, as a real one does."""
    for row in data["observation"]["rows"]:
        for item in row["items"]:
            item["enabled"] = True


def switch(data: Json, event: str, state: bool | None) -> None:
    for row in data["observation"]["rows"]:
        for item in row["items"]:
            if item.get("eventId") == event:
                item["enabled"] = state


def test_clips_read_as_turned_on_make_no_card() -> None:
    data = quiet()
    read(data)
    assert inbound_review(data)["cards"] == []


@pytest.mark.parametrize(
    ("event", "row"),
    [
        (GRAPHIC, "r13"),
        ("r13-v1-still-maintenance-video-page", "r13"),
        ("music-M1", "r8"),
    ],
)
@pytest.mark.parametrize(
    ("state", "reason"), [(False, TURNED_OFF), (None, UNREADABLE_CLIP)]
)
def test_a_clip_turned_off_is_noticed_and_never_written_as_playing(
    event: str, row: str, state: bool | None, reason: str
) -> None:
    data = quiet()
    read(data)
    switch(data, event, state)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == [row]
    assert card["blocked"] and card["blockedReason"] == reason
    assert card["choices"] == []
    assert outbound_resolve_rows(data) == {row}
    before = json.dumps(data["currentDocument"]).encode()
    assert accept(data) == before


def test_another_edit_in_the_same_row_waits_too() -> None:
    """Accepting the row's trim would put the picture back on."""
    data = quiet()
    drag(data, "r13-v1-still-maintenance-video-page", 0, durationFrames=250)
    read(data)
    switch(data, GRAPHIC, False)
    (card,) = inbound_review(data)["cards"]
    assert card["blockedReason"] == TURNED_OFF


def test_a_dragged_clip_that_is_off_blocks_both_rows() -> None:
    data = quiet()
    drag(data, CUTAWAY, 610)
    read(data)
    switch(data, CUTAWAY, False)
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r6", "r8"] and card["blockedReason"] == TURNED_OFF


@pytest.mark.parametrize("start", [3650, 6700])
def test_an_added_clip_that_is_off_is_blocked(start: int) -> None:
    """Inside a row, or in a gap as a new row."""
    data = quiet()
    clip = {
        "status": ["added"],
        "resolveItemId": "new",
        "trackKind": "video",
        "trackIndex": 2,
        "startFrame": start,
        "durationFrames": 50,
        "sourceStartFrame": 0,
        "sourceEndFrame": 50,
        "mediaId": "media-gauge_0823",
        "name": "gauge",
        "enabled": False,
    }
    data["observation"]["rows"].append({"rowId": None, "items": [clip]})
    (card,) = inbound_review(data)["cards"]
    assert card["blockedReason"] == TURNED_OFF


def test_narration_that_is_off_keeps_its_own_reason() -> None:
    data = quiet()
    read(data)
    switch(data, "r13-a1-vo-r13", False)
    (card,) = inbound_review(data)["cards"]
    assert card["blockedReason"] == UNVERIFIED_AUDIO


def test_an_older_read_can_be_kept_or_deferred_but_not_accepted() -> None:
    """It never recorded which clips are turned off, so accepting would guess."""
    data = quiet()
    drag(data, GRAPHIC, 0, durationFrames=150)
    assert ACCEPT in inbound_review(data)["cards"][0]["choices"]
    data["observation"] = older_read(data["observation"])
    (card,) = inbound_review(data)["cards"]
    assert card["choices"] == ["Keep current script", "Defer"]
    assert not card["blocked"] and card["cannotAccept"] == ENABLED_UNREAD
    with pytest.raises(ValueError, match="Invalid choice"):
        accept(data)
    # A read made now records it, and nothing is held back.
    data = quiet()
    drag(data, GRAPHIC, 0, durationFrames=150)
    read(data)
    assert older_read(data["observation"]) == data["observation"]
