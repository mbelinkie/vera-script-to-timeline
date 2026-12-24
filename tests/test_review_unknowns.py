"""#2067: what the review can't tell, it says, and never accepts or guesses."""

import json
from copy import deepcopy
from typing import Any

import pytest
from test_inbound_decisions import example
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.review_presenter import PRESENTER_UNCLEAR
from vera_timeline_agent.review_recheck import CHANGED_AGAIN, changed_again
from vera_timeline_agent.review_target_rules import (
    UNBOUNDED,
    UNREADABLE_CLIP,
    inbound_review,
    outbound_resolve_rows,
)

Json = dict[str, Any]
ACCEPT = "Accept Resolve"


def items(case: Json, row: str) -> list[Json]:
    found: list[Json] = next(
        r["items"] for r in case["observation"]["rows"] if r["rowId"] == row
    )
    return found


# Presenter visibility (C14)


def test_c14_is_blocked_until_the_presenter_is_verified() -> None:
    case, history = example("C14")
    assert history["presenter"] == {"media-oc-report": True}
    (card,) = inbound_review(case, history)["cards"]
    assert not card["blocked"] and card["presenterVisible"] is True
    review = inbound_review(case, {})
    (card,) = review["cards"]
    assert card["rows"] == ["r21"] and card["blocked"] and card["choices"] == []
    assert card["blockedReason"] == PRESENTER_UNCLEAR
    assert "presenterVisible" not in card
    script = json.dumps(case["currentDocument"]).encode()
    assert reconcile_script(script, case, {}, {}) == script


def test_c14_with_footage_the_script_already_uses_is_clear() -> None:
    case, _ = example("C14")
    new = next(i for i in items(case, "r21") if "added" in i["status"])
    new["mediaId"] = "media-harbor-lights_0826"
    (card,) = inbound_review(case, {})["cards"]
    assert not card["blocked"] and card["presenterVisible"] is False


def test_a_replaced_presenter_clip_is_unclear() -> None:
    case, _ = example("C01")
    clip = next(i for i in items(case, "r18") if "oc-keeper" in i["eventId"])
    clip.update(
        status=["cannot tell"],
        changes={"mediaId": {"before": "media-oc-keeper", "after": "media-new"}},
    )
    (card,) = inbound_review(case, {})["cards"]
    assert card["rows"] == ["r18"] and card["blockedReason"] == PRESENTER_UNCLEAR
    (card,) = inbound_review(case, {"presenter": {"media-new": False}})["cards"]
    assert not card["blocked"] and card["presenterVisible"] is False


def test_a_picture_over_the_presenter_still_never_closes_a_request() -> None:
    """The build's stand-in for On Camera is a placeholder, but not a Need to Find."""
    case, _ = example("I03")
    for side in ("baselineManifest", "currentManifest"):
        event = next(
            e
            for e in case[side]["events"]
            if e["provenance"].get("blockId") == "r17" and e["kind"] == "placeholder"
        )
        event["pictureTreatment"] = {"kind": "still"}
    (card,) = inbound_review(case, {})["cards"]
    assert card["blockedReason"] == PRESENTER_UNCLEAR and not card.get("fulfils")


# A conflict VERA can't bound, and one it can


@pytest.mark.parametrize("field", ["startFrame", "durationFrames", "trackIndex"])
def test_a_clip_with_no_readable_place_stops_the_whole_review(field: str) -> None:
    case, history = example("C03a")
    clip = items(case, "r9")[1]
    clip.update(status=["cannot tell"], cannotRead=[field])
    review = inbound_review(case, history, {"r6": ACCEPT})
    assert review["unbounded"] == UNBOUNDED
    assert review["cannotTell"] == [clip["resolveItemId"]]
    assert not review["canReconcile"]
    script = json.dumps(case["currentDocument"]).encode()
    with pytest.raises(ValueError, match="timing Resolve could not read"):
        reconcile_script(script, case, {"r6": ACCEPT}, history)
    with pytest.raises(ValueError, match="readable timing"):
        outbound_resolve_rows(case)


@pytest.mark.parametrize("field", ["mediaId", "sourceStartFrame", "sourceEndFrame"])
def test_a_clip_read_in_part_blocks_only_its_own_row(field: str) -> None:
    case, history = example("C03a")
    items(case, "r9")[1].update(status=["cannot tell"], cannotRead=[field])
    review = inbound_review(case, history, {"r6": ACCEPT})
    assert "unbounded" not in review and review["canReconcile"]
    blocked = [c for c in review["cards"] if c["blocked"]]
    assert [c["rows"] for c in blocked] == [["r9"]]
    assert blocked[0]["blockedReason"] == UNREADABLE_CLIP
    assert "r9" in outbound_resolve_rows(case)


def test_a_field_the_build_never_recorded_blocks_nothing() -> None:
    case, history = example("C03a")
    clip = items(case, "r9")[1]
    clip.update(status=["cannot tell"], cannotRead=["mediaId"])
    for row in case["baselineMap"]["rows"]:
        for item in row["items"]:
            if item["resolveItemId"] == clip["resolveItemId"]:
                item["mediaId"] = None
    assert [c["rows"] for c in inbound_review(case, history)["cards"]] == [["r6"]]


# Resolve changing again while the review is open


def read(case: Json) -> Json:
    return deepcopy({**case["observation"], "transitions": []})


def test_the_same_timeline_read_twice_has_not_changed() -> None:
    case, _ = example("C06")
    opened, latest = read(case), read(case)
    latest["rows"].reverse()
    assert changed_again(opened, latest) == {"status": "unchanged"}


def test_a_later_edit_names_its_rows() -> None:
    case, _ = example("C06")
    opened, latest = read(case), read(case)
    row = next(r for r in latest["rows"] if r["rowId"] == "r2")
    row["items"][0].update(
        status=["trimmed"], changes={"durationFrames": {"before": 300, "after": 290}}
    )
    assert changed_again(opened, latest) == {
        "status": "changed",
        "rows": ["r2"],
        "message": CHANGED_AGAIN,
    }


def test_an_edit_that_was_undone_or_a_new_transition_is_a_change() -> None:
    case, _ = example("C04")
    opened, latest = read(case), read(case)
    latest["rows"][-1]["items"].pop()
    assert changed_again(opened, latest)["status"] == "changed"
    latest = read(case)
    latest["transitions"] = [{"resolveItemId": "t", "startFrame": 1}]
    assert changed_again(opened, latest)["status"] == "changed"


def test_what_neither_read_could_see_is_named() -> None:
    case, _ = example("C06")
    opened, latest = read(case), read(case)
    for report in (opened, latest):
        row = next(r for r in report["rows"] if r["rowId"] == "r2")
        row["items"][0]["cannotRead"] = ["mediaId"]
    del latest["transitions"]
    uid = items(case, "r2")[0]["resolveItemId"]
    assert changed_again(opened, latest) == {
        "status": "unchanged",
        "cannotTell": [uid, "transitions"],
    }


def test_a_read_of_another_timeline_is_refused() -> None:
    case, _ = example("C06")
    with pytest.raises(ValueError, match="another build or timeline"):
        changed_again(read(case), {**read(case), "timelineId": "other"})


@pytest.mark.parametrize("name", ["C04", "I02"])
@pytest.mark.parametrize(
    "field", ["mediaId", "sourceStartFrame", "sourceEndFrame", "trackIndex"]
)
def test_an_added_clip_read_in_part_is_blocked(name: str, field: str) -> None:
    case, history = example(name)
    clip = next(
        i
        for r in case["observation"]["rows"]
        for i in r["items"]
        if "added" in i["status"]
    )
    clip.update({field: None, "cannotRead": [field]})
    (card,) = inbound_review(case, history)["cards"]
    assert card["blockedReason"] == UNREADABLE_CLIP and card["choices"] == []


def test_a_clip_turned_off_since_the_first_read_is_a_change() -> None:
    case, _ = example("C06")
    opened = read(case)
    for row in opened["rows"]:
        for item in row["items"]:
            item["enabled"] = True
    latest = deepcopy(opened)
    clip = next(r for r in latest["rows"] if r["rowId"] == "r2")["items"][0]
    clip["enabled"] = False
    assert changed_again(opened, latest)["rows"] == ["r2"]
    clip["enabled"] = None
    unread = deepcopy(latest)
    assert changed_again(unread, latest)["cannotTell"] == [clip["resolveItemId"]]
    # An older read didn't record it. That is not a change, and it is named.
    assert changed_again(read(case), opened) == {
        "status": "unchanged",
        "cannotTell": ["enabled"],
    }


def test_c08_already_is_all_main_footage_replaced_by_unknown_media() -> None:
    """Decision 4 (#2067): blocking that case would block the approved C08."""
    case, history = example("C08")
    (saved,) = (r for r in case["baselineMap"]["rows"] if r["rowId"] == "r3")
    (main,) = (i for i in saved["items"] if i["trackKind"] == "video")
    assert any(i["eventId"].endswith("vo-r3") for i in saved["items"])
    change = next(i for i in items(case, "r3") if i["eventId"] == main["eventId"])
    new = change["changes"]["mediaId"]["after"]
    built = {i["mediaId"] for r in case["baselineMap"]["rows"] for i in r["items"]}
    assert new not in built and new not in history.get("presenter", {})
    (card,) = inbound_review(case, history)["cards"]
    assert card["choices"] == [ACCEPT, "Keep current script", "Defer"]
