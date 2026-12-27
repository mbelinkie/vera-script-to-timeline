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


def split(
    data: Json, row: str, *, new_first: bool = False, capital: bool = False
) -> None:
    """Split a row after three words, as the script page does."""
    whole = words(data, row).split(" ")
    halves = [" ".join(whole[:3]), " ".join(whole[3:])]
    if capital:
        halves = [halves[0] + ".", halves[1][0].upper() + halves[1][1:]]
    place = at(data, row)
    old = rows_of(data)[place]
    new = {**deepcopy(old), "id": f"{row}-half"}
    old["text"], new["text"] = reversed(halves) if new_first else halves
    rows_of(data).insert(place + (not new_first), new)


def test_two_splits_sharing_a_card_wait_together() -> None:
    data = case(seen=[native()])
    split(data, "r14")
    split(data, "r15", new_first=True)
    assert set(shown(data).values()) == {BLOCKED}


def test_a_split_that_adds_a_capital_is_still_one_edit() -> None:
    data = case(seen=[native()])
    split(data, "r14", capital=True)
    assert shown(data) == {"r14": BLOCKED, "r14-half": BLOCKED}


def test_a_row_moved_away_then_joined_waits_with_the_row_it_joined() -> None:
    data = case(seen=[native()])
    gone = rows_of(data).pop(at(data, "r14"))
    rows_of(data)[at(data, "r17")]["text"] += " " + gone["text"]
    assert shown(data) == {"r14": BLOCKED, "r17": BLOCKED}


def test_a_transition_beside_a_moved_passage_that_waits_is_blocked() -> None:
    data = case(
        script=[plan(fromRowId="r16", toRowId="r19")], seen=[native(4194, 4206)]
    )
    move_after(data, "r15", "r18")
    move_after(data, "r16", "r15")
    cards = shown(data)
    assert cards["r15+r16"] == BLOCKED and cards["r16|r19"] == BLOCKED


def slip(data: Json, row: str) -> None:
    items = next(r for r in data["observation"]["rows"] if r["rowId"] == row)["items"]
    clip = next(i for i in items if "-v1-" in i["eventId"])
    clip["status"] = ["cannot tell"]
    clip["changes"] = {
        "sourceStartFrame": {"before": 0, "after": 10},
        "sourceEndFrame": {"before": 300, "after": 310},
    }


def test_a_join_never_overwrites_an_edit_resolve_made_to_the_row_that_went() -> None:
    data = case()
    slip(data, "r15")
    merge_up(data, "r15")
    assert shown(data) == {"r14": ("blocked", RESOLVE_FIRST)}


def test_half_a_split_never_goes_without_the_half_resolve_changed() -> None:
    data = case()
    slip(data, "r14")
    split(data, "r14")
    assert set(shown(data).values()) == {("blocked", RESOLVE_FIRST)}


def test_an_unrelated_edit_still_goes() -> None:
    data = case(seen=[native()])
    split(data, "r14")
    reword(data, "r17")
    split(data, "r19")
    cards = shown(data)
    assert cards["r17"] == cards["r19"] == cards["r19-half"] == SELECTED


def move_words(data: Json, source: str, target: str, count: int) -> None:
    """Join only the selected words to the row beside, as the script page can."""
    rows = {b["id"]: b for b in rows_of(data)}
    parts = rows[source]["text"].split(" ")
    if at(data, source) < at(data, target):
        rows[source]["text"] = " ".join(parts[:-count])
        rows[target]["text"] = " ".join([*parts[-count:], rows[target]["text"]])
    else:
        rows[source]["text"] = " ".join(parts[count:])
        rows[target]["text"] += " " + " ".join(parts[:count])


@pytest.mark.parametrize("count", [1, 2, 4])
@pytest.mark.parametrize(
    ("source", "target"),
    [("r14", "r15"), ("r15", "r14"), ("r13", "r12"), ("r12", "r13")],
)
def test_joining_only_some_words_waits_on_both_rows(
    source: str, target: str, count: int
) -> None:
    data = case(seen=[native()])
    move_words(data, source, target, count)
    assert shown(data) == {source: BLOCKED, target: BLOCKED}


def test_moved_words_are_found_when_the_row_was_also_reworded() -> None:
    data = case(seen=[native()])
    move_words(data, "r14", "r15", 4)
    rows_of(data)[at(data, "r14")]["text"] = "First " + words(data, "r14")
    reword(data, "r15")
    assert shown(data) == {"r14": BLOCKED, "r15": BLOCKED}


def test_separate_edits_to_neighbours_do_not_wait_for_each_other() -> None:
    data = case(seen=[native()])
    rows = {b["id"]: b for b in rows_of(data)}
    rows["r14"]["text"] = " ".join(words(data, "r14").split(" ")[:-2])
    reword(data, "r15")
    assert shown(data) == {"r14": BLOCKED, "r15": SELECTED}


def test_when_it_is_unclear_whether_a_word_moved_both_rows_wait() -> None:
    """r13's "The" went up, and another "The" arrived with r14's words."""
    data = case(seen=[native()])
    move_words(data, "r13", "r12", 1)
    merge_up(data, "r14")
    cards = shown(data)
    assert cards["r12"] == BLOCKED and cards["r13"] == BLOCKED


def test_a_word_a_neighbour_still_has_links_nothing() -> None:
    """r15 gains "the" while r14 keeps its own, so no words moved between them."""
    data = case()
    slip(data, "r14")
    rows = {b["id"]: b for b in rows_of(data)}
    rows["r14"]["text"] = "The gauge shows a very slow change."
    rows["r15"]["text"] = rows["r15"]["text"].replace("in a phrase", "in the phrase")
    assert "in the phrase" in rows["r15"]["text"]
    assert shown(data) == {"r14": ("blocked", RESOLVE_FIRST), "r15": SELECTED}
