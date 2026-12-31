"""#2557: Swish is Resolve's Pan Left with its motion blur turned on."""

from __future__ import annotations

import copy
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from test_v2_package import _issue88_signed_case
from test_workflow_v2 import (
    _fractional_narration_proof,
    _fractional_still_proof,
    _issue769_run,
    _issue769_two_sided,
    _video_proof_at_24fps,
)
from vera_timeline_agent import build_timeline_once, workflow_v2
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.review_transitions import _read, planned
from vera_timeline_agent.transition_delivery_v2 import (
    QUALIFIED_SWISH,
    SWISH_BLUR,
    SwishRefusal,
    TransitionRefusal,
    apply_guarded_transition,
    missing_transition_message,
    validate_signed_transitions,
)

TESTED = ("21.2.1", "7")


def _swish(boundary: int = 72, duration: int = 16) -> dict[str, Any]:
    return {
        **_issue769_two_sided(boundary=boundary, duration=duration),
        "effectIdentity": QUALIFIED_SWISH,
    }


class _Tool:
    """Pan Left as Resolve ships it: no blur, and quality 8 when switched on."""

    def __init__(self, stuck: bool = False) -> None:
        self.values = {"Input1": 0.0, "Input2": 8.0, "Input3": 180.0}
        self.stuck = stuck

    def SetInput(self, name: str, value: float) -> None:
        if not self.stuck:
            self.values[name] = value

    def GetInput(self, name: str) -> float:
        return self.values[name]


def _live(
    *, accepts: bool = True, stuck: bool = False, stills: tuple[str, ...] = ()
) -> tuple[Any, list[dict[str, Any]], _Tool]:
    writes: list[dict[str, Any]] = []
    tool = _Tool(stuck)
    placed: list[Any] = []

    def add(request: dict[str, Any]) -> bool | None:
        writes.append(request)
        if not accepts:
            return None
        comp = SimpleNamespace(
            FindTool=lambda name: tool if name == "PanLeft" else None
        )
        placed.append(
            SimpleNamespace(
                GetType=lambda: "transition",
                GetName=lambda: "Pan Left",
                GetFusionCompCount=lambda: 1,
                GetFusionCompByIndex=lambda _index: comp,
                GetStart=lambda: 64,
                GetEnd=lambda: 80,
                GetDuration=lambda: 16,
                GetUniqueId=lambda: "swish-uid",
            )
        )
        return True

    spare = {side: 0 if side in stills else 12 for side in ("outgoing", "incoming")}
    out = SimpleNamespace(
        GetEnd=lambda _=False: 72,
        GetDuration=lambda _=False: 72,
        GetRightOffset=lambda: spare["outgoing"],
        AddTransition=add,
    )
    incoming = SimpleNamespace(
        GetStart=lambda _=False: 72,
        GetDuration=lambda _=False: 72,
        GetLeftOffset=lambda: spare["incoming"],
    )

    def locate(_plan: Any) -> dict[str, Any]:
        return {
            "outgoing": out,
            "incoming": incoming,
            "outgoingId": "out",
            "incomingId": "in",
            "transition": placed[0] if placed else None,
            "stills": stills,
        }

    return locate, writes, tool


@pytest.mark.parametrize("stills", [(), ("incoming",), ("outgoing",)])
def test_places_pan_left_once_and_turns_its_blur_on(stills: tuple[str, ...]) -> None:
    locate, writes, tool = _live(stills=stills)
    assert apply_guarded_transition(_swish(), locate) == "swish-uid"
    assert writes == [
        {
            "type": "Pan Left",
            "category": "fusion",
            "position": "end",
            "alignment": "center",
            "duration": 16,
        }
    ]
    assert tool.values == SWISH_BLUR == {"Input1": 1.0, "Input2": 24.0, "Input3": 360.0}


@pytest.mark.parametrize(
    ("accepts", "code"), [(True, "swish-motion-blur"), (False, "swish-not-placed")]
)
def test_names_why_the_build_stopped(accepts: bool, code: str) -> None:
    locate, writes, _tool = _live(accepts=accepts, stuck=True)
    with pytest.raises(SwishRefusal) as stopped:
        apply_guarded_transition(_swish(), locate)
    assert stopped.value.code == code
    assert len(writes) == 1


def _signed() -> tuple[Any, Any, Any, Any]:
    document, deps, manifest, report = copy.deepcopy(_issue88_signed_case())
    pair, plan = document["rowTransitions"][0], manifest["transitions"][0]
    half = 8
    pair.update(
        effect="Swish", settings={"durationFrames": 2 * half, "alignment": "center"}
    )
    boundary = plan["boundaryFrame"]
    plan.update(
        effectIdentity=QUALIFIED_SWISH,
        requestedDurationFrames=2 * half,
        startFrame=boundary - half,
        endFrame=boundary + half,
    )
    return document, deps, manifest, report


def test_signed_plan_is_bound_to_the_measured_swish() -> None:
    document, deps, manifest, report = _signed()
    plan = manifest["transitions"][0]
    assert validate_signed_transitions(document, deps, manifest, report) == (plan,)

    incoming = next(
        e for e in manifest["events"] if e["eventId"] == plan["incomingEventId"]
    )
    presenter = {
        **incoming,
        "kind": "placeholder",
        "sourceRange": None,
        "pictureTreatment": {"kind": "still"},
    }
    on_camera = copy.deepcopy(manifest)
    on_camera["events"][manifest["events"].index(incoming)] = presenter
    assert validate_signed_transitions(document, deps, on_camera, report) == (plan,)

    on_camera["events"].append(
        {
            "eventId": "lower",
            "kind": "lower_third",
            "recordRange": {
                "startFrame": plan["endFrame"] - 1,
                "endFrame": plan["endFrame"] + 72,
            },
        }
    )
    with pytest.raises(TransitionRefusal, match="lower third overlaps"):
        validate_signed_transitions(document, deps, on_camera, report)
    on_camera["events"][-1]["recordRange"]["startFrame"] += 1
    assert validate_signed_transitions(document, deps, on_camera, report) == (plan,)

    document["rowTransitions"][0]["settings"]["durationFrames"] = 24
    with pytest.raises(TransitionRefusal, match="outside what was measured"):
        validate_signed_transitions(document, deps, manifest, report)


def test_builds_on_the_tested_resolve_only_when_a_swish_needs_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result, adapter = _issue769_run(tmp_path / "a", monkeypatch, TESTED, [_swish()])
    assert result["status"] == "verified"
    assert adapter.calls.count("apply_v2_transition") == 1

    result, adapter = _issue769_run(tmp_path / "b", monkeypatch, TESTED, [])
    assert result["status"] == "stopped_safely"
    assert "unsupported connected Resolve" in result["refusal"]

    # A Swish that became a named Cut still builds there, and places nothing.
    short = {**_swish(), "disposition": "cut_insufficient_handles", "reason": "short"}
    result, adapter = _issue769_run(tmp_path / "c", monkeypatch, TESTED, [short])
    assert result["status"] == "verified"
    assert "apply_v2_transition" not in adapter.calls

    def asked_for_swish(package: Any) -> None:
        object.__setattr__(package, "swish_cut", True)

    result, adapter = _issue769_run(
        tmp_path / "d", monkeypatch, TESTED, [], configure_package=asked_for_swish
    )
    assert result["status"] == "verified"
    assert "apply_v2_transition" not in adapter.calls


@pytest.mark.parametrize(
    "change",
    [
        {"identity": ("21.2.0", "6")},
        {"external_scripting": "None"},
        {"rate": (25, 1)},
        {"existing_project": "Existing"},
        {"plans": [_swish(72), _issue769_two_sided(boundary=144)]},
    ],
)
def test_refuses_every_other_route_before_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, change: dict[str, Any]
) -> None:
    options: dict[str, Any] = {"identity": TESTED, "plans": [_swish()], **change}
    result, adapter = _issue769_run(tmp_path, monkeypatch, **options)
    assert result["status"] == "stopped_safely"
    assert result["refusal"].startswith("Swish is unavailable for this Build.")
    assert adapter.calls == ["connected_facts"]
    with pytest.raises(NeedsAction, match="Change it to Cut"):
        build_timeline_once._require_workflow_status(result, "verified")


def test_reviews_call_it_swish_and_messages_match_the_compiler() -> None:
    plan = _swish()
    assert planned({"transitions": [plan]})["row-a|row-b"]["effect"] == "Swish"
    found = {
        "resolveItemId": "x",
        "startFrame": 64,
        "endFrame": 80,
        "name": "Pan Left",
        "builtIn": False,
    }
    assert _read(found, 72)["effect"] == "Swish"
    assert missing_transition_message(
        {"effect": "Swish", "fromRowId": "a", "toRowId": "b"}
    ) == (
        "Swish (a -> b): this computer's last Resolve check didn't find it in Studio "
        "21.2.1 build 7, the version it is tested in. Built as Cut."
    )


def _matches(proof: tuple[Any, ...], **changes: Any) -> bool:
    event, source, manifest_source, timeline, observations, *bindings = proof
    return workflow_v2._fractional_source_range_matches(
        event=event,
        source=source,
        manifest_source=manifest_source,
        preparation_bindings=bindings[0] if bindings else {},
        timeline={**timeline, "frameRate": {"numerator": 24, "denominator": 1}},
        allow_24fps=True,
        **{**observations, **changes},
    )


def _times(start: float, end: float) -> dict[str, float]:
    return {"GetSourceStartTime": start, "GetSourceEndTime": end}


@pytest.mark.parametrize(
    ("first", "handles", "times"),
    [
        (24, (0, 3), (1.0, 4.125)),
        (24, (3, 0), (0.875, 4.0)),
        (4, (0, 8), (0.16666666666666666, 3.5)),
    ],
)
def test_clips_read_back_as_resolve_reported_them(
    first: int, handles: tuple[int, int], times: tuple[float, float]
) -> None:
    # The December 31, 2026 reading on Studio 21.2.1 build 7: 72-frame clips.
    proof = _video_proof_at_24fps(start=first, decoded_frame_count=120)
    event, observations = proof[0], proof[4]
    event["sourceRange"]["durationFrames"] = 72
    event["v2Event"]["sourceRange"]["endFrame"] = first + 72
    observations.update(actual_end=first + 72, record_duration=72)
    observations["media_properties"] = {"Frames": "120", "FPS": 24.0}
    observations["source_times"] = _times(*times)
    assert _matches(proof, transition_handles=handles)
    assert not _matches(proof)


def test_on_camera_still_reads_back_as_resolve_reported_it() -> None:
    assert _matches(
        _fractional_still_proof(),
        actual_start=226,
        actual_end=226,
        source_times=_times(0.0, 0.041666666666666664),
        speed={"Percentage": 0.0},
        media_properties={"Frames": "1", "FPS": 24.0},
    )


def test_narration_may_name_the_frame_after_its_last_only_where_measured() -> None:
    # Studio 21.2.1 build 7 read 72-frame narration at 24 fps as 0 to 72, ending at 3.0.
    whole = _fractional_narration_proof(sample_count=144_000, duration_frames=72)
    longer = _fractional_narration_proof(sample_count=200_000, duration_frames=72)
    for proof in (whole, longer):
        exact: dict[str, Any] = {"actual_end": 72, "source_times": _times(0.0, 3.0)}
        assert not _matches(proof, **exact)
        assert _matches(proof, **exact, exclusive_narration_end=True)
        # The end time still has to prove it, and no other frame is taken.
        early = {**exact, "source_times": _times(0.0, 3.0 - 2 / 48_000)}
        assert not _matches(proof, **early, exclusive_narration_end=True)
        late = {**exact, "actual_end": 73}
        assert not _matches(proof, **late, exclusive_narration_end=True)


@pytest.mark.parametrize(
    ("identity", "plans", "exclusive"),
    [(TESTED, [_swish()], True), (("21.2.0", "6"), [], False)],
)
def test_only_the_swish_resolve_version_reads_narration_that_way(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    identity: tuple[str, str],
    plans: list[dict[str, Any]],
    exclusive: bool,
) -> None:
    result, adapter = _issue769_run(tmp_path, monkeypatch, identity, plans)
    assert result["status"] == "verified"
    assert vars(adapter)["_exclusive_narration_end"] is exclusive


@pytest.mark.parametrize(
    ("identity", "effect", "missing", "cut"),
    [
        (("21.2.0", "6"), "Swish", None, ["Swish"]),
        (("21.2.0", "6"), "Swish", ["Edge Wipe"], ["Edge Wipe", "Swish"]),
        (TESTED, "Swish", None, None),
        (("21.2.0", "6"), "Cross Dissolve", None, None),
        # An unknown version is left to the check at the Build itself.
        (None, "Swish", None, None),
    ],
)
def test_the_installed_version_decides_the_cut_before_compiling(
    identity: tuple[str, str] | None,
    effect: str,
    missing: list[str] | None,
    cut: list[str] | None,
) -> None:
    dependencies = {"missingResolveTransitions": missing} if missing else {}
    changed = build_timeline_once._cut_unmeasured_swish(
        {"rowTransitions": [{"effect": effect}]}, dependencies, identity
    )
    assert changed is (cut is not None)
    assert dependencies.get("missingResolveTransitions") == cut
