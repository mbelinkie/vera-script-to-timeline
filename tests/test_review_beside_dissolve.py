"""#2100 case 1: a script change beside a transition the editor added in Resolve."""

from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from test_review_transitions import case, native, plan
from vera_timeline_agent.review_memory import last_review, remember_review
from vera_timeline_agent.review_target_rules import (
    RESOLVE_FIRST,
    inbound_review,
    outbound_cards,
)
from vera_timeline_agent.review_transitions import (
    NEIGHBOR_UNPROVED,
    REPLACEMENT_UNPROVED,
)
from vera_timeline_agent.three_way_compare_cli import outbound_review_input

Json = dict[str, Any]


def rows_of(data: Json) -> list[Json]:
    blocks: list[Json] = data["currentDocument"]["activeDraft"]["blocks"]
    return blocks


def at(data: Json, row: str) -> int:
    return next(i for i, b in enumerate(rows_of(data)) if b["id"] == row)


def reword(data: Json, row: str) -> None:
    rows_of(data)[at(data, row)]["text"] += " Again."


def add_after(data: Json, row: str, new: str = "new") -> None:
    block = deepcopy(rows_of(data)[at(data, row)])
    rows_of(data).insert(at(data, row) + 1, {**block, "id": new, "text": "New words."})


def move_after(data: Json, row: str, target: str) -> None:
    block = rows_of(data).pop(at(data, row))
    rows_of(data).insert(at(data, target) + 1, block)


def merge_up(data: Json, row: str) -> None:
    block = rows_of(data).pop(at(data, row))
    owner = next(
        i
        for i, b in enumerate(data["baselineDocument"]["activeDraft"]["blocks"])
        if b["id"] == row
    )
    above = data["baselineDocument"]["activeDraft"]["blocks"][owner - 1]["id"]
    rows_of(data)[at(data, above)]["text"] += " " + block["text"]


def shown(data: Json) -> dict[str, tuple[str, str | None]]:
    """Each card's state and reason."""
    cards = outbound_cards(data, {})[0]
    return {
        "+".join(sorted(c["rows"])): (c["disposition"], c["blockedReason"])
        for c in cards
    }


BLOCKED = ("blocked", NEIGHBOR_UNPROVED)
SELECTED = ("selected", None)


@pytest.mark.parametrize("row", ["r13", "r14"])
@pytest.mark.parametrize(
    "seen",
    [native(), native(name="Dip to Color"), native(builtIn=None)],
    ids=["dissolve", "other effect", "unread effect"],
)
def test_a_script_edit_beside_an_added_transition_is_blocked(
    row: str, seen: Json
) -> None:
    data = case(seen=[seen])
    reword(data, row)
    state, reason = shown(data)[row]
    assert state == "blocked" and reason in (NEIGHBOR_UNPROVED, RESOLVE_FIRST)


@pytest.mark.parametrize("row", ["r12", "r15"])
def test_a_row_further_away_stays_selected(row: str) -> None:
    data = case(seen=[native()])
    reword(data, row)
    assert shown(data) == {row: SELECTED}


def test_without_the_dissolve_the_same_edit_is_selected() -> None:
    data = case()
    reword(data, "r13")
    assert shown(data) == {"r13": SELECTED}
    assert outbound_review_input(data)["cannotUpdateRows"] == {}


@pytest.mark.parametrize("built", [False, True])
def test_a_row_added_between_the_joined_rows_is_blocked(built: bool) -> None:
    data = case(built=[plan()] if built else None, script=[], seen=[native()])
    add_after(data, "r13")
    assert shown(data)["new"] == BLOCKED


@pytest.mark.parametrize("built", [False, True])
def test_a_row_moved_between_the_joined_rows_is_blocked(built: bool) -> None:
    data = case(built=[plan()] if built else None, script=[], seen=[native()])
    move_after(data, "r17", "r13")
    assert shown(data)["r17"] == BLOCKED


@pytest.mark.parametrize("built", [False, True])
def test_merging_a_joined_row_into_the_row_above_is_blocked(built: bool) -> None:
    data = case(built=[plan()] if built else None, script=[], seen=[native()])
    merge_up(data, "r13")
    assert shown(data)["r12"] == BLOCKED


def test_a_row_added_elsewhere_stays_selected() -> None:
    data = case(seen=[native()])
    add_after(data, "r14")
    add_after(data, "r12", "other")
    assert shown(data) == {"new": SELECTED, "other": SELECTED}


def test_a_script_transition_on_the_same_cut_is_blocked() -> None:
    """The script puts a new row there, with a dissolve of its own."""
    data = case(script=[plan(toRowId="new")], seen=[native()])
    add_after(data, "r13")
    assert shown(data) == {"new": BLOCKED, "r13|new": BLOCKED}
    assert outbound_review_input(data)["cannotUpdateRows"] == dict.fromkeys(
        ["r13", "r14", "new", "r13|new"], NEIGHBOR_UNPROVED
    )


def test_replacing_a_dissolve_answered_keep_is_blocked(tmp_path: Path) -> None:
    """Keep takes the editor's dissolve out, and the script wants another there."""
    data = case(script=[plan(requestedDurationFrames=24)], seen=[native()])
    review = inbound_review(data, {}, {"r13|r14": "Keep current script"})
    remember_review(tmp_path / "review.json", review, data, {})
    history = dict(last_review(tmp_path / "review.json"))
    (card,) = outbound_cards(data, history)[0]
    assert card["blockedReason"] == REPLACEMENT_UNPROVED
    given = outbound_review_input(data, (), history)
    assert given["cannotUpdateRows"]["r13|r14"] == REPLACEMENT_UNPROVED


def test_a_row_added_beside_a_clip_dissolved_into_a_gap_is_blocked() -> None:
    """The dissolve joins r13 to a clip Resolve added, so r13 names it."""
    data = case()
    clip = {
        "status": ["added"],
        "resolveItemId": "gap",
        "trackKind": "video",
        "trackIndex": 1,
        "startFrame": 3900,
        "durationFrames": 100,
        "sourceStartFrame": 0,
        "sourceEndFrame": 100,
        "mediaId": "m",
        "name": "clip",
    }
    built = {r["rowId"]: r["items"] for r in data["baselineMap"]["rows"]}
    for row in data["observation"]["rows"]:
        for item, saved in zip(row["items"], built[row["rowId"]], strict=True):
            if (start := saved["startFrame"]) >= 3900:
                item["changes"] = {
                    "startFrame": {"before": start, "after": start + 100}
                }
                item["status"] = ["moved"]
    data["observation"]["rows"].append({"rowId": None, "items": [clip]})
    data["observation"]["transitions"] = [native()]
    add_after(data, "r13")
    assert shown(data) == {"new": BLOCKED}


def test_a_dissolve_joining_rows_the_editor_brought_together() -> None:
    """r16 now follows r13. Only the rows at that cut are refused."""
    data = case(seen=[native()])
    built = {r["rowId"]: r["items"] for r in data["baselineMap"]["rows"]}
    slides = {"r16": -600, "r14": 300, "r15": 300}
    for row in data["observation"]["rows"]:
        if slide := slides.get(row["rowId"]):
            for item, saved in zip(row["items"], built[row["rowId"]], strict=True):
                start = saved["startFrame"]
                item["changes"] = {
                    "startFrame": {"before": start, "after": start + slide}
                }
                item["status"] = ["moved"]
    reword(data, "r13")
    reword(data, "r15")
    reword(data, "r16")
    add_after(data, "r13")
    assert shown(data) == {
        "new": BLOCKED,
        "r13": BLOCKED,
        "r15": SELECTED,
        "r16": ("blocked", RESOLVE_FIRST),
    }


def test_a_row_added_before_an_opening_fade_is_blocked() -> None:
    data = case(seen=[native(0, 12)])
    rows_of(data).insert(
        at(data, "r1"), {**deepcopy(rows_of(data)[at(data, "r1")]), "id": "new"}
    )
    assert shown(data)["new"] == BLOCKED


def words(data: Json, row: str) -> str:
    return str(rows_of(data)[at(data, row)]["text"])


@pytest.mark.parametrize("built", [False, True])
def test_joining_a_row_to_the_next_one_is_blocked_on_both_rows(built: bool) -> None:
    data = case(built=[plan()] if built else None, script=[], seen=[native()])
    gone = rows_of(data).pop(at(data, "r14"))
    after = rows_of(data)[at(data, "r15")]
    after["text"] = gone["text"] + " " + after["text"]
    assert shown(data) == {"r14": BLOCKED, "r15": BLOCKED}


@pytest.mark.parametrize("built", [False, True])
def test_splitting_a_joined_row_is_blocked_on_both_rows(built: bool) -> None:
    data = case(built=[plan()] if built else None, script=[plan()] if built else [])
    data["observation"]["transitions"] = [native()]
    whole = words(data, "r14")
    first, _, rest = whole.partition(" ")
    add_after(data, "r14")
    rows_of(data)[at(data, "r14")]["text"] = first
    rows_of(data)[at(data, "new")]["text"] = rest
    for event in data["currentManifest"]["events"]:
        if event["provenance"].get("blockId") == "r14":
            event["recordRange"]["endFrame"] -= 100
    cards = shown(data)
    assert cards["r14"] == BLOCKED and cards["new"] == BLOCKED


@pytest.mark.parametrize("built", [False, True])
def test_a_transition_between_two_blocked_new_rows_is_blocked(built: bool) -> None:
    data = case(
        built=[plan()] if built else None,
        script=[plan(fromRowId="one", toRowId="two")],
        seen=[native()],
    )
    add_after(data, "r13", "two")
    add_after(data, "r13", "one")
    cards = shown(data)
    assert cards["one+two"] == BLOCKED and cards["one|two"] == BLOCKED
