"""#2067: transition changes in both reviews (the accepted #137 addendum, T1-T8)."""

import json
import subprocess
from typing import Any

import pytest
from test_inbound_write import ROOT, expand, uid
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.observe_timeline_cli import _observe_transitions
from vera_timeline_agent.review_target_cli import DEFAULT_ROOT
from vera_timeline_agent.review_target_rules import (
    RESOLVE_FIRST,
    inbound_review,
    outbound_cards,
    outbound_resolve_rows,
)
from vera_timeline_agent.review_transitions import (
    NEIGHBOR_UNPROVED,
    NOT_AT_A_DIVIDER,
    ODD_LENGTH,
    REPLACEMENT_UNPROVED,
    UNKNOWN_EFFECT,
    WONT_FIT,
)

Json = dict[str, Any]
CUT = 3900  # r13 ends and r14 starts here.
KEEP, DEFER, ACCEPT = "Keep current script", "Defer", "Accept Resolve"


def plan(**change: Any) -> Json:
    value = {
        "id": "t1",
        "fromRowId": "r13",
        "toRowId": "r14",
        "trackId": "v1",
        "boundaryFrame": CUT,
        "effectIdentity": {"name": "Cross Dissolve"},
        "requestedDurationFrames": 12,
        "alignment": "center",
        "startFrame": CUT - 6,
        "endFrame": CUT + 6,
        "disposition": "apply",
    }
    return {**value, **change}


def intent(**change: Any) -> Json:
    value = {
        "id": "t1",
        "fromRowId": "r13",
        "toRowId": "r14",
        "effect": "Cross Dissolve",
        "settings": {"durationFrames": 12, "alignment": "center"},
        "state": "active",
    }
    return {**value, **change}


def native(start: int = CUT - 6, end: int = CUT + 6, **change: Any) -> Json:
    value = {
        "resolveItemId": "native-t",
        "trackIndex": 1,
        "startFrame": start,
        "endFrame": end,
        "name": "Cross Dissolve",
        "builtIn": True,
    }
    return {**value, **change}


def case(
    name: str = "O01b",
    *,
    built: list[Json] | None = None,
    script: list[Json] | None = None,
    seen: list[Json] | None = None,
) -> Json:
    """An example with these transitions built, compiled now and in Resolve."""
    side = "inbound" if (DEFAULT_ROOT / name / "inbound.json").exists() else "outbound"
    data: Json = json.loads((DEFAULT_ROOT / name / f"{side}.json").read_text())
    data["baselineManifest"]["transitions"] = built or []
    data["currentManifest"]["transitions"] = built or [] if script is None else script
    data["observation"]["transitions"] = seen or []
    if built:
        for doc in ("baselineDocument", "currentDocument"):
            data[doc]["rowTransitions"] = [intent()]
    return data


def test_t1_an_unchanged_transition_makes_no_card() -> None:
    data = case(built=[plan()], seen=[native()])
    review = inbound_review(data)
    assert review["cards"] == [] and "notChecked" not in review
    assert outbound_cards(data, {})[0] == []


def test_t2_an_added_transition_is_its_own_decision() -> None:
    data = case(seen=[native()])
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r13|r14"] and card["boundaryRows"] == ["r13", "r14"]
    assert card["kinds"] == ["transition-added"]
    assert card["choices"] == [ACCEPT, KEEP, DEFER]
    assert card["before"] is None
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r13|r14": ACCEPT}))
    (written,) = result["rowTransitions"]
    assert {k: v for k, v in written.items() if k != "id"} == {
        k: v for k, v in intent().items() if k != "id"
    }
    assert result["activeDraft"] == data["currentDocument"]["activeDraft"]
    assert reconcile_script(script, data, {"r13|r14": KEEP}) == script


def test_t3_a_removed_transition_can_be_accepted_as_cut() -> None:
    data = case(built=[plan()])
    (card,) = inbound_review(data)["cards"]
    assert card["kinds"] == ["transition-removed"] and card["after"] is None
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r13|r14": ACCEPT}))
    assert "rowTransitions" not in result


@pytest.mark.parametrize(
    ("span", "duration", "alignment"),
    [
        ((CUT - 12, CUT + 12), 24, "center"),
        ((CUT - 12, CUT), 12, "left"),
        ((CUT, CUT + 12), 12, "right"),
    ],
)
def test_t4_a_changed_transition_shows_and_writes_new_values(
    span: tuple[int, int], duration: int, alignment: str
) -> None:
    data = case(built=[plan()], seen=[native(*span)])
    (card,) = inbound_review(data)["cards"]
    assert card["kinds"] == ["transition-changed"]
    assert card["before"]["durationFrames"] == 12
    assert (card["after"]["durationFrames"], card["after"]["alignment"]) == (
        duration,
        alignment,
    )
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r13|r14": ACCEPT}))
    (written,) = result["rowTransitions"]
    assert written["settings"] == {"durationFrames": duration, "alignment": alignment}


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"name": None}, UNKNOWN_EFFECT),
        ({"name": "Push"}, UNKNOWN_EFFECT),
        ({"name": "Edge Wipe"}, UNKNOWN_EFFECT),
        ({"builtIn": False}, UNKNOWN_EFFECT),
        ({"builtIn": None}, UNKNOWN_EFFECT),
        ({"startFrame": CUT - 3}, UNKNOWN_EFFECT),
        ({"startFrame": CUT, "endFrame": CUT + 11}, ODD_LENGTH),
    ],
)
@pytest.mark.parametrize("built", [[], [plan()]])
def test_t8_an_unreadable_transition_can_never_be_accepted(
    change: Json, reason: str, built: list[Json]
) -> None:
    data = case(built=built, seen=[native(**change)])
    (card,) = inbound_review(data)["cards"]
    assert card["kinds"] == ["transition-unknown"]
    assert card["cannotAccept"] == reason and card["choices"] == [KEEP, DEFER]
    with pytest.raises(ValueError, match="Invalid choice"):
        inbound_review(data, answers={"r13|r14": ACCEPT})
    # Nothing may be written beside it either.
    assert {"r13", "r14", "r13|r14"} <= outbound_resolve_rows(data)


def test_a_transition_inside_a_row_is_named_and_not_accepted() -> None:
    data = case(seen=[native(CUT + 100, CUT + 112)])
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r14|r14"] and card["cannotAccept"] == NOT_AT_A_DIVIDER


@pytest.mark.parametrize("field", ["startFrame", "endFrame"])
def test_a_transition_nobody_can_place_stops_both_reviews(field: str) -> None:
    data = case("C01", seen=[{**native(), field: None}])
    review = inbound_review(data, {}, {})
    assert review["cannotTell"] == ["native-t"] and not review["canReconcile"]
    with pytest.raises(ValueError, match="readable timing"):
        outbound_resolve_rows(data)


def test_an_edge_wipe_with_its_built_span_says_its_angle_was_not_checked() -> None:
    wipe = plan(effectIdentity={"name": "Edge Wipe"}, angle=180)
    review = inbound_review(case(built=[wipe], seen=[native(name="Edge Wipe")]))
    assert review["cards"] == []
    assert review["notChecked"] == ["the angle of the Edge Wipe at r13|r14"]


def test_an_older_read_says_transitions_were_not_checked() -> None:
    data = case(built=[plan()])
    del data["observation"]["transitions"]
    review = inbound_review(data)
    assert review["cards"] == [] and review["notChecked"] == ["transitions"]


def test_t5_a_moved_neighbor_parts_its_transition() -> None:
    # C06 moves r11-r13 after r16, so r13 and r14 no longer meet.
    data = case("C06", built=[plan()])
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r11", "r12", "r13"]
    assert card["partedTransitions"] == ["r13|r14"]
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r11": ACCEPT}))
    assert result["rowTransitions"] == [intent(state="needs_review")]


def test_t5_a_removed_neighbor_takes_its_transition_with_it() -> None:
    data = case("C05", built=[plan()])
    (card,) = inbound_review(data)["cards"]
    assert card["partedTransitions"] == ["r13|r14"]
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r11": ACCEPT}))
    assert "rowTransitions" not in result


def test_a_transition_at_a_new_divider_needs_its_row_move_accepted() -> None:
    # After C06, r10 is followed by r14, at frame 3000.
    data = case("C06", seen=[native(2994, 3006)])
    cards = inbound_review(data)["cards"]
    assert [c["rows"][0] for c in cards] == ["r11", "r10|r14"]
    script = json.dumps(data["currentDocument"]).encode()
    with pytest.raises(ValueError, match="Accept their move first"):
        reconcile_script(script, data, {"r11": KEEP, "r10|r14": ACCEPT})
    result = json.loads(
        reconcile_script(script, data, {"r11": ACCEPT, "r10|r14": ACCEPT})
    )
    assert result["rowTransitions"][0]["fromRowId"] == "r10"


@pytest.mark.parametrize(
    ("built", "script", "kind", "reason"),
    [
        ([], [plan()], "transition-added", None),
        ([plan()], [], "transition-removed", None),
        (
            [plan()],
            [plan(requestedDurationFrames=24)],
            "transition-changed",
            REPLACEMENT_UNPROVED,
        ),
        (
            [],
            [plan(disposition="cut_insufficient_handles")],
            "transition-added",
            WONT_FIT,
        ),
    ],
)
def test_outbound_transition_cards(
    built: list[Json], script: list[Json], kind: str, reason: str | None
) -> None:
    seen = [native()] if built else []
    data = case(built=built, script=script, seen=seen)
    (card,) = outbound_cards(data, {})[0]
    assert card["rows"] == ["r13|r14"] and card["kinds"] == [kind]
    assert card["blockedReason"] == reason
    assert card["disposition"] == ("blocked" if reason else "selected")
    # The editor's own change to it is reviewed first.
    data["observation"]["transitions"] = [native(CUT - 20, CUT + 20)]
    (card,) = outbound_cards(data, {})[0]
    assert card["blockedReason"] == RESOLVE_FIRST


@pytest.mark.parametrize("name", ["C05", "C06"])
def test_outbound_t5_a_row_beside_a_transition_is_blocked(name: str) -> None:
    data = json.loads((DEFAULT_ROOT / name / "outbound.json").read_text())
    data["baselineManifest"]["transitions"] = [plan()]
    data["observation"]["transitions"] = [native()]
    (card,) = outbound_cards(data, {})[0]
    assert card["rows"] == ["r11", "r12", "r13"]
    assert card["blockedReason"] == NEIGHBOR_UNPROVED


class _Native:
    def __init__(self, name: str | None, comps: int | None, start: int | None) -> None:
        self.values = {
            "GetType": "transition",
            "GetUniqueId": "native-t",
            "GetName": name,
            "GetFusionCompCount": comps,
            "GetStart": start,
            "GetEnd": 72,
        }

    def __getattr__(self, name: str) -> Any:
        return lambda: self.values[name]


class _Timeline:
    def __init__(self, item: _Native) -> None:
        self.item = item

    def GetTrackCount(self, kind: str) -> int:
        return 1

    def GetItemListInTrack(self, kind: str, index: int) -> list[_Native]:
        return [self.item]


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        (("Cross Dissolve", 0, 60), ("Cross Dissolve", True, 60)),
        (("Cross Dissolve", 1, 60), ("Cross Dissolve", False, 60)),
        ((None, None, None), (None, None, None)),
    ],
)
def test_the_read_back_reports_only_what_resolve_said(
    args: Any, expected: tuple[Any, ...]
) -> None:
    (found,) = _observe_transitions(_Timeline(_Native(*args)))
    assert (found["name"], found["builtIn"], found["startFrame"]) == expected


def test_an_accepted_transition_is_one_the_script_page_accepts() -> None:
    """The full-size v2 script, checked by the product's own validator."""
    data = case(seen=[native()])
    expand(data, {})
    original = json.dumps(data["currentDocument"]).encode()
    key = f"{uid('r13')}|{uid('r14')}"
    result = reconcile_script(original, data, {key: ACCEPT})
    checked = subprocess.run(
        [
            "node_modules/.bin/tsx",
            "--eval",
            """
import { validateScriptDocumentV2 as check } from
  './packages/contracts/src/authoring-v2-validation.ts';
import { readFileSync } from 'node:fs';
console.log(JSON.stringify(check(JSON.parse(readFileSync(0, 'utf8')))));
""",
        ],
        input=result,
        capture_output=True,
        check=True,
        cwd=ROOT,
    )
    assert json.loads(checked.stdout)["valid"], checked.stdout[:600]
    assert json.loads(result)["rowTransitions"][0]["toRowId"] == uid("r14")


def test_moving_only_the_narration_leaves_the_transition_alone() -> None:
    data = case(built=[plan()], seen=[native()])
    row = next(r for r in data["observation"]["rows"] if r["rowId"] == "r14")
    voice = next(i for i in row["items"] if "-a1-" in i["eventId"])
    voice.update(
        status=["moved"], changes={"startFrame": {"before": CUT, "after": CUT + 10}}
    )
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r14"]]


def test_a_transition_that_lost_its_cut_is_unknown_not_removed() -> None:
    data = case(built=[plan()], seen=[native()])
    row = next(r for r in data["observation"]["rows"] if r["rowId"] == "r14")
    picture = next(i for i in row["items"] if "-v1-" in i["eventId"])
    picture.update(
        status=["moved"], changes={"startFrame": {"before": CUT, "after": CUT + 3}}
    )
    cards = inbound_review(data)["cards"]
    (card,) = [c for c in cards if "boundaryRows" in c]
    assert card["rows"] == ["r13|r14"] and card["kinds"] == ["transition-unknown"]
