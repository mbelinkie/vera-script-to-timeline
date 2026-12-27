import json
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.review_target_cli import (
    DEFAULT_ROOT,
    judge_inbound,
    scenario_history,
)
from vera_timeline_agent.review_target_rules import inbound_review


def example(name: str) -> tuple[dict[str, Any], dict[str, Any]]:
    folder = DEFAULT_ROOT / name
    return json.loads((folder / "inbound.json").read_text()), scenario_history(folder)


@pytest.mark.parametrize("path", sorted(DEFAULT_ROOT.glob("*/inbound.json")))
def test_initial(path: Path) -> None:
    name = path.parent.name
    review = inbound_review(*example(name))
    cards = review["cards"]
    assert not judge_inbound(
        json.loads(path.with_name("design.json").read_text())["inbound"], cards
    )
    # Blocked cards never hold Reconcile back; I01 has only a Blocked card.
    assert review["canReconcile"] == all(c["blocked"] for c in cards)
    for card in cards:
        if card["blocked"]:
            assert card["blockedReason"] and not card["choices"]
            assert card["decision"] is None
        else:
            assert card["decision"] == "Undecided"
    if name == "I03":
        assert cards[0]["fulfils"]


def test_mixed_review() -> None:
    args = example("CR-I")
    answers = {r: "Defer" for r in ("r18", "r3", "r6", "r13")}
    assert not inbound_review(*args, answers)["canReconcile"]
    answers["r15"] = "Combine both changes"
    assert inbound_review(*args, answers)["canReconcile"]
    with pytest.raises(ValueError):
        inbound_review(*args, dict(answers, r9="Accept Resolve"))


def test_conflict_and_passage() -> None:
    with pytest.raises(ValueError):
        inbound_review(*example("C17b"), {"r15": "Combine both changes"})
    assert inbound_review(*example("C06"), {"r11": "Keep current script"})[
        "canReconcile"
    ]
    assert inbound_review(*example("C07"), {"r5": "Accept Resolve"})["canReconcile"]


@pytest.mark.parametrize("guard", ["enabledUnread", "unreadable", "turnedOff"])
def test_gap_conflict_preserves_native_read_guards(guard: str) -> None:
    case, history = example("C04")
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    key = card["rows"][0]
    first = reconcile_script(original, case, {key: "Accept Resolve"}, history)
    old_ids = {b["id"] for b in case["currentDocument"]["activeDraft"]["blocks"]}
    case["currentDocument"] = json.loads(first)
    (row,) = [
        b
        for b in case["currentDocument"]["activeDraft"]["blocks"]
        if b["id"] not in old_ids
    ]
    row["payload"]["source"]["text"] = "Edited"
    item = case["observation"]["rows"][-1]["items"][0]
    if guard == "enabledUnread":
        case["observation"]["enabledUnread"] = True
        item["enabled"] = None
    elif guard == "unreadable":
        item["mediaId"] = None
    else:
        item["enabled"] = False
    (card,) = inbound_review(case, {**history, "deferred": [key]})["cards"]
    assert card["rows"] == [key] and card["carriedOver"]
    if guard == "enabledUnread":
        assert not card["blocked"]
        assert "doesn't say which clips" in card["cannotAccept"]
        assert card["choices"] == ["Keep current script", "Defer"]
    else:
        assert card["blocked"] and not card["choices"]
        assert ("fully report" if guard == "unreadable" else "turned off") in card[
            "blockedReason"
        ]
    with pytest.raises(ValueError):
        inbound_review(case, history, {key: "Accept Resolve"})


def test_deferred_passage_survives_rebuild_but_stays_with_its_timeline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent.review_memory import (
        last_review,
        memory_path,
        remember_review,
    )

    monkeypatch.setenv("HOME", str(tmp_path))
    case, _ = example("C06")
    document = case["currentDocument"]
    saved = case["baselineMap"]
    path = memory_path(document, saved)
    remember_review(path, inbound_review(case, answers={"r11": "Defer"}), case)
    rebuilt = memory_path(document, dict(saved, buildId="next"))
    history = last_review(rebuilt)
    assert history["deferred"] == ["r11", "r12", "r13"]
    assert inbound_review(example("C03b")[0], history)["cards"][0]["carriedOver"]
    assert not last_review(memory_path(document, dict(saved, timelineId="other")))[
        "deferred"
    ]
    assert not last_review(memory_path(dict(document, id="other"), saved))["deferred"]


def test_joined_away_legacy_row_does_not_restrict_unrelated_card() -> None:
    case, history = example("C02")
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    survivor = next(b for b in blocks if b["id"] == "r7")
    removed = next(b for b in blocks if b["id"] == "r8")
    survivor["text"] += " " + removed["text"]
    blocks.remove(removed)
    r3 = next(r for r in case["observation"]["rows"] if r["rowId"] == "r3")
    clip = next(i for i in r3["items"] if "-v1-" in i["eventId"])
    clip.update(
        status=["slipped"],
        changes={
            "sourceStartFrame": {"before": 0, "after": 1},
            "sourceEndFrame": {"before": 300, "after": 301},
        },
    )
    cards = {c["rows"][0]: c for c in inbound_review(case, history)["cards"]}
    assert set(cards) == {"r3", "r8"}
    assert cards["r8"]["choices"] == ["Keep current script", "Defer"]
    assert cards["r8"]["cannotAccept"]
    assert not cards["r8"]["blocked"]
    assert "Accept Resolve" in cards["r3"]["choices"]
    assert "cannotAccept" not in cards["r3"]
    assert inbound_review(case, history, {"r3": "Accept Resolve", "r8": "Defer"})[
        "canReconcile"
    ]
    with pytest.raises(ValueError, match="Invalid choice for r8"):
        inbound_review(case, history, {"r3": "Accept Resolve", "r8": "Accept Resolve"})


def test_joined_away_covered_row_restricts_whole_merge_card() -> None:
    case, history = example("C12")
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    survivor = next(b for b in blocks if b["id"] == "r8")
    removed = next(b for b in blocks if b["id"] == "r9")
    survivor["text"] += " " + removed["text"]
    blocks.remove(removed)
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"]
    assert card["coveredRows"] == ["r8", "r9"]
    assert "merge" in card["kinds"]
    assert card["state"] == "both_conflict"
    assert not card["blocked"]
    assert card["choices"] == ["Keep current script", "Defer"]
    assert card["cannotAccept"]
    with pytest.raises(ValueError, match="Invalid choice for r8"):
        inbound_review(case, history, {"r8": "Accept Resolve"})


def test_joined_away_row_does_not_prevent_native_deletion() -> None:
    case, history = example("C05")
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    survivor = next(b for b in blocks if b["id"] == "r10")
    removed = next(b for b in blocks if b["id"] == "r11")
    survivor["text"] += " " + removed["text"]
    blocks.remove(removed)
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r11", "r12", "r13"]
    assert "rows-removed" in card["kinds"]
    assert "merge" not in card["kinds"]
    assert "Accept Resolve" in card["choices"]
    assert inbound_review(case, history, {"r11": "Accept Resolve"})["canReconcile"]


def test_stashed_row_is_not_a_genuine_deletion() -> None:
    case, history = example("C02")
    document = case["currentDocument"]
    blocks = document["activeDraft"]["blocks"]
    removed = next(b for b in blocks if b["id"] == "r8")
    blocks.remove(removed)
    document["stash"] = [{"rows": [removed]}]
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"]
    assert not card["blocked"]
    assert card["choices"] == ["Keep current script", "Defer"]
    assert card["cannotAccept"]
