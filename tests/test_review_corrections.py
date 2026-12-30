"""#2067: Keep current script queues a Resolve correction for the next Update."""

import json
from pathlib import Path
from typing import Any

import pytest
from test_review_transitions import case as with_transitions
from test_review_transitions import native, plan
from vera_timeline_agent.review_memory import last_review, remember_review
from vera_timeline_agent.review_target_cli import DEFAULT_ROOT, scenario_history
from vera_timeline_agent.review_target_rules import (
    RESOLVE_FIRST,
    inbound_review,
    outbound_cards,
)
from vera_timeline_agent.review_transitions import NEIGHBOR_UNPROVED, UNKNOWN_EFFECT
from vera_timeline_agent.three_way_compare_cli import outbound_review_input

Json = dict[str, Any]
KEEP = "Keep current script"


def example(name: str) -> tuple[Json, Json]:
    folder = DEFAULT_ROOT / name
    return json.loads((folder / "inbound.json").read_text()), scenario_history(folder)


def kept(data: Json, history: Json, folder: Path, choice: str = KEEP) -> Json:
    """Answer every card, save the review and open it again."""
    cards = inbound_review(data, history)["cards"]
    answers = {c["rows"][0]: choice for c in cards if not c["blocked"]}
    path = folder / "review.json"
    remember_review(path, inbound_review(data, history, answers), data, history)
    return {**history, **last_review(path)}


@pytest.mark.parametrize(
    "name",
    [
        "C01",
        "C02",
        "C03a",
        "C04",
        "C05",
        "C06",
        "C07",
        "C08",
        "C11",
        "C12",
        "C13",
        "C15a",
        "C15b",
        "C15c",
        "C17a",
        "C17b",
        "C18",
        "I02",
        "I03",
        "I09",
    ],
)
def test_keep_queues_one_selected_correction_for_the_same_rows(
    name: str, tmp_path: Path
) -> None:
    data, history = example(name)
    before = inbound_review(data, history)["cards"]
    after = kept(data, history, tmp_path)
    (queued,) = after["corrections"]
    assert queued["resolveItemIds"]
    given = outbound_review_input(data, (), after)
    assert given["resolveCorrections"] == [queued] and not given["staleCorrections"]
    assert not set(given["resolveChangedRows"]) & set(queued["rows"])
    (card,) = outbound_cards(data, after)[0]
    assert set(before[0].get("coveredRows", before[0]["rows"])) == set(card["rows"])
    assert "resolve-correction" in card["kinds"]
    assert (card["disposition"], card["blockedReason"]) == ("selected", None)


def test_defer_queues_nothing_and_the_row_stays_blocked(tmp_path: Path) -> None:
    data, history = example("C17a")
    after = kept(data, history, tmp_path, "Defer")
    assert after["corrections"] == []
    (card,) = outbound_cards(data, after)[0]
    assert card["blockedReason"] == RESOLVE_FIRST


def test_an_edit_made_after_the_answer_is_never_overwritten(tmp_path: Path) -> None:
    data, history = example("C17a")
    after = kept(data, history, tmp_path)
    row = next(r for r in data["observation"]["rows"] if r["rowId"] == "r15")
    clip = next(i for i in row["items"] if i.get("changes"))
    clip["changes"]["durationFrames"]["after"] -= 1
    given = outbound_review_input(data, (), after)
    assert given["resolveCorrections"] == [] and given["staleCorrections"] == ["r15"]
    assert given["resolveChangedRows"] == ["r15"]


def test_a_ripple_from_another_row_keeps_the_correction(tmp_path: Path) -> None:
    data, history = example("C18")
    after = kept(data, history, tmp_path)
    for row in data["baselineMap"]["rows"]:
        if row["startFrame"] < 1500:
            continue
        items = next(
            r["items"]
            for r in data["observation"]["rows"]
            if r["rowId"] == row["rowId"]
        )
        for item, saved in zip(items, row["items"], strict=False):
            change = item.setdefault("changes", {}).setdefault(
                "startFrame",
                {"before": saved["startFrame"], "after": saved["startFrame"]},
            )
            change["after"] += 24
            item["status"] = [s for s in item["status"] if s != "unchanged"] or [
                "moved"
            ]
    given = outbound_review_input(data, (), after)
    assert [c["rows"] for c in given["resolveCorrections"]] == [["r6"]]


def test_an_older_memory_file_still_opens(tmp_path: Path) -> None:
    path = tmp_path / "review.json"
    path.write_text('["r13"]\n')
    assert last_review(path) == {
        "deferred": ["r13"],
        "corrections": [],
        "presenter": {},
    }


def test_keeping_a_cut_queues_an_added_transition_for_removal(tmp_path: Path) -> None:
    data = with_transitions(seen=[native()])
    after = kept(data, {}, tmp_path)
    (queued,) = after["corrections"]
    assert queued["rows"] == ["r13|r14"] and queued["resolveItemIds"] == ["native-t"]
    (card,) = outbound_cards(data, after)[0]
    assert card["disposition"] == "selected"


def test_an_unreadable_transition_stays_blocked_after_keep(tmp_path: Path) -> None:
    data = with_transitions(seen=[native(name=None)])
    after = kept(data, {}, tmp_path)
    (card,) = outbound_cards(data, after)[0]
    assert card["blockedReason"] == UNKNOWN_EFFECT
    given = outbound_review_input(data, (), after)
    # Neither row beside it may be written.
    assert given["resolveChangedRows"] == ["r13", "r14"]


def test_correcting_a_row_beside_a_transition_is_blocked(tmp_path: Path) -> None:
    data = with_transitions("C03b", built=[plan()], seen=[native()])
    after = kept(data, {}, tmp_path)
    (card,) = outbound_cards(data, after)[0]
    assert card["rows"] == ["r13"] and card["blockedReason"] == NEIGHBOR_UNPROVED


def test_a_correction_never_outlives_its_build(tmp_path: Path) -> None:
    """The editor deletes the transition again after an update put it back."""
    data = with_transitions(built=[plan()])
    after = kept(data, {}, tmp_path)
    assert outbound_review_input(data, (), after)["resolveCorrections"]
    data["baselineMap"]["buildId"] = "the-next-build"
    given = outbound_review_input(data, (), after)
    assert given["resolveCorrections"] == []
    assert given["staleCorrections"] == given["resolveChangedRows"] == ["r13|r14"]


@pytest.mark.parametrize("dissolve", [KEEP, "Defer"])
def test_correcting_a_row_beside_a_dissolve_added_in_resolve_is_blocked(
    tmp_path: Path, dissolve: str
) -> None:
    data = with_transitions("C03b", seen=[native()])
    answers = {"r13": KEEP, "r13|r14": dissolve}
    path = tmp_path / "review.json"
    remember_review(path, inbound_review(data, {}, answers), data, {})
    after = dict(last_review(path))
    card = next(c for c in outbound_cards(data, after)[0] if c["rows"] == ["r13"])
    assert card["disposition"] == "blocked"
    assert card["blockedReason"] == NEIGHBOR_UNPROVED
    given = outbound_review_input(data, (), after)["resolveCorrections"]
    assert [c["cannotUpdate"] for c in given if c["rows"] == ["r13"]] == [
        NEIGHBOR_UNPROVED
    ]


def test_a_dissolve_added_or_removed_after_the_answer_counts(tmp_path: Path) -> None:
    data = with_transitions("C03b")
    after = kept(data, {}, tmp_path)
    for seen, reason in (([native()], NEIGHBOR_UNPROVED), ([], None)):
        data["observation"]["transitions"] = seen
        (queued,) = outbound_review_input(data, (), after)["resolveCorrections"]
        assert queued["rows"] == ["r13"] and queued["cannotUpdate"] == reason


def test_putting_a_row_back_under_a_dissolve_is_blocked(tmp_path: Path) -> None:
    """The row was deleted, and a dissolve now joins the rows around it."""
    data = with_transitions("C05")
    (gone,) = inbound_review(data)["cards"]
    order = [r["rowId"] for r in data["baselineMap"]["rows"]]
    order.sort(key=lambda r: int(r[1:]))
    row = gone["rows"][0]
    left = order[order.index(row) - 1]
    end = next(
        r["startFrame"] + r["lengthFrames"]
        for r in data["baselineMap"]["rows"]
        if r["rowId"] == left
    )
    data["observation"]["transitions"] = [native(end - 6, end + 6)]
    after = kept(data, {}, tmp_path)
    (queued,) = (c for c in after["corrections"] if c["rows"] == gone["rows"])
    assert queued["cannotUpdate"] == NEIGHBOR_UNPROVED
    card = next(c for c in outbound_cards(data, after)[0] if c["rows"] == gone["rows"])
    assert card["disposition"] == "blocked"
    assert card["blockedReason"] == NEIGHBOR_UNPROVED


@pytest.mark.parametrize(
    ("slides", "boundary"),
    [
        ({"r16": -600, "r14": 300, "r15": 300}, "r13|r16"),
        ({"r16": -900, "r13": 300, "r14": 300, "r15": 300}, "r16|r13"),
    ],
)
def test_correcting_a_trim_away_from_a_dissolve_starts_selected(
    tmp_path: Path, slides: dict[str, int], boundary: str
) -> None:
    """r16 moves beside r13 and gets a dissolve, while r15 is trimmed elsewhere."""
    data = with_transitions("C17a", seen=[native()])
    slide_rows(data, slides)
    cards = inbound_review(data, {})["cards"]
    answers = {c["rows"][0]: "Defer" for c in cards if not c["blocked"]}
    assert {"r15", "r16", boundary} <= set(answers)
    path = tmp_path / "review.json"
    review = inbound_review(data, {}, {**answers, "r15": KEEP})
    remember_review(path, review, data, {})
    after = dict(last_review(path))
    shown = outbound_cards(data, after)[0]
    card = next(c for c in shown if c["rows"] == ["r15"])
    assert (card["disposition"], card["blockedReason"]) == ("selected", None)
    (queued,) = outbound_review_input(data, (), after)["resolveCorrections"]
    assert queued["rows"] == ["r15"] and queued["cannotUpdate"] is None


def slide_rows(data: Json, slides: dict[str, int]) -> None:
    built = {r["rowId"]: r["items"] for r in data["baselineMap"]["rows"]}
    for row in data["observation"]["rows"]:
        for item, saved in zip(row["items"], built[row["rowId"]], strict=True):
            if slide := slides.get(row["rowId"]):
                start = saved["startFrame"]
                item.setdefault("changes", {})["startFrame"] = {
                    "before": start,
                    "after": start + slide,
                }
                item["status"] = [s for s in item["status"] if s != "unchanged"]
                item["status"].append("moved")


def test_returning_a_moved_row_under_a_deferred_dissolve_is_blocked(
    tmp_path: Path,
) -> None:
    data = with_transitions(seen=[native()])
    slide_rows(data, {"r14": 300, "r15": -300})
    answers = {"r14": KEEP, "r13|r15": "Defer"}
    review = inbound_review(data, {}, answers)
    assert {c["rows"][0]: c["decision"] for c in review["cards"]} == answers
    path = tmp_path / "review.json"
    remember_review(path, review, data, {})
    after = dict(last_review(path))
    card = next(c for c in outbound_cards(data, after)[0] if c["rows"] == ["r14"])
    assert (card["disposition"], card["blockedReason"]) == (
        "blocked",
        NEIGHBOR_UNPROVED,
    )
    (queued,) = outbound_review_input(data, (), after)["resolveCorrections"]
    assert queued["rows"] == ["r14"] and queued["cannotUpdate"] == NEIGHBOR_UNPROVED
