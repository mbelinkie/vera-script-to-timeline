"""Narrow #88 picture-transition contract and guarded direct Studio delivery.

The manifest is an *intent*, never authority to choose a different installed
effect. Portable OTIO remains cut-only. A qualified Edge Wipe is bound to
its own host-local import; direct placement is for Cross Dissolve and Swish.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from fractions import Fraction
from itertools import pairwise
from typing import Any, TypeGuard, cast


class TransitionRefusal(ValueError):
    """No native write is permitted for this transition declaration."""


class SwishRefusal(TransitionRefusal):
    """Resolve did not make the Swish. ``code`` names why in the build result."""

    def __init__(self, code: str, reason: str) -> None:
        self.code = code
        super().__init__(reason)


QUALIFIED_EFFECT: dict[str, str] = {
    "category": "simple",
    "name": "Cross Dissolve",
    "sourceIdentity": "resolve/native/simple/Cross Dissolve",
    "fingerprint": "issue-292/studio-21.1.1.10/native-simple-cross-dissolve",
    "resolveBuild": "21.1.1.10",
    "route": "direct_add_transition",
}


QUALIFIED_EDGE_WIPE: dict[str, str] = {
    "category": "simple",
    "name": "Edge Wipe",
    "sourceIdentity": "resolve/native/simple/13",
    "fingerprint": "issue-1034/studio-21.2.0.6/native-simple-edge-wipe",
    "resolveBuild": "21.2.0.6",
    "route": "seeded_native_otio",
}


# Swish is Resolve's own Pan Left with its motion blur turned on (#2557).
QUALIFIED_SWISH: dict[str, str] = {
    "category": "fusion",
    "name": "Pan Left",
    "sourceIdentity": "resolve/fusion/Pan Left",
    "fingerprint": "issue-2557/studio-21.2.1.7/fusion-pan-left-motion-blur",
    "resolveBuild": "21.2.1.7",
    "route": "direct_add_transition",
}
SWISH_TOOL = "PanLeft"
# Motion Blur on, Quality, Shutter Angle. Resolve's own default is no blur.
SWISH_BLUR: dict[str, float] = {"Input1": 1.0, "Input2": 24.0, "Input3": 360.0}
SWISH_FRAMES = range(6, 17, 2)

_IDENTITIES: dict[str, dict[str, str]] = {
    "Cross Dissolve": QUALIFIED_EFFECT,
    "Edge Wipe": QUALIFIED_EDGE_WIPE,
    "Swish": QUALIFIED_SWISH,
}


def is_edge_wipe(plan: Mapping[str, Any]) -> bool:
    return plan.get("effectIdentity") == QUALIFIED_EDGE_WIPE


def is_swish(plan: Mapping[str, Any]) -> bool:
    return plan.get("effectIdentity") == QUALIFIED_SWISH


def _need(ok: object, reason: str) -> None:
    if not ok:
        raise TransitionRefusal(reason)


def _frame(value: object) -> TypeGuard[int]:
    return type(value) is int and 0 <= value <= 2**53 - 1


def _fraction(value: object) -> Fraction:
    _need(isinstance(value, Mapping), "transition duration or rate is unknown")
    assert isinstance(value, Mapping)
    n, d = value.get("numerator"), value.get("denominator")
    _need(_frame(n) and _frame(d) and n > 0 and d > 0, "transition rational is invalid")
    assert isinstance(n, int) and isinstance(d, int)
    return Fraction(n, d)


def _authored_duration(settings: Mapping[str, Any], rate: Mapping[str, Any]) -> int:
    frames = settings.get("durationFrames")
    seconds = settings.get("durationSeconds")
    _need(
        (frames is None) != (seconds is None), "transition needs exactly one duration"
    )
    if frames is None:
        exact = _fraction(seconds) * _fraction(rate)
        _need(exact.denominator == 1, "transition seconds are not whole frames")
        frames = exact.numerator
    _need(
        _frame(frames) and frames > 0 and frames % 2 == 0,
        "transition duration must be positive even frames",
    )
    return frames


def _required_sides(frames: int, alignment: str) -> tuple[int, int]:
    _need(
        alignment in {"left", "center", "right"}, "transition alignment is unsupported"
    )
    left = (
        frames if alignment == "left" else frames // 2 if alignment == "center" else 0
    )
    return left, frames - left


def _events(manifest: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    entries = manifest.get("events", [])
    _need(isinstance(entries, list), "transition event inventory is missing")
    result: dict[str, Mapping[str, Any]] = {}
    for item in entries:
        _need(
            isinstance(item, Mapping) and isinstance(item.get("eventId"), str),
            "transition event identity is malformed",
        )
        assert isinstance(item, Mapping)
        result[cast(str, item["eventId"])] = item
    _need(len(result) == len(entries), "transition event inventory is ambiguous")
    return result


def _intact_parked_pair(
    pair: Mapping[str, Any],
    draft_rows: list[Mapping[str, Any]],
    stash: object,
) -> bool:
    """Match authored same-bundle adjacency, never a split or opening pair."""
    from_id, to_id = pair.get("fromRowId"), pair.get("toRowId")
    if not (
        isinstance(from_id, str)
        and isinstance(to_id, str)
        and from_id != to_id
        and isinstance(stash, list)
    ):
        return False
    endpoints = {from_id, to_id}
    if any(row.get("id") in endpoints for row in draft_rows):
        return False
    parked_ids: list[str] = []
    adjacent = False
    for bundle in stash:
        if not isinstance(bundle, Mapping) or not isinstance(bundle.get("rows"), list):
            return False
        rows = bundle["rows"]
        if any(
            not isinstance(row, Mapping) or row.get("type") == "section" for row in rows
        ):
            return False
        ids = [row.get("id") for row in rows]
        parked_ids.extend(row_id for row_id in ids if isinstance(row_id, str))
        adjacent |= any(
            left == from_id and right == to_id for left, right in pairwise(ids)
        )
    return adjacent and parked_ids.count(from_id) == parked_ids.count(to_id) == 1


MISSING_TRANSITION_CODE = "ROW_TRANSITION_CUT_MISSING_EFFECT"


def missing_transition_message(pair: Mapping[str, Any]) -> str:
    if pair["effect"] == "Swish":
        return (
            f"Swish ({pair.get('fromRowId', 'opening')} -> {pair['toRowId']}): "
            "this computer's last Resolve check didn't find it in Studio 21.2.1 "
            "build 7, the version it is tested in. Build refused."
        )
    return (
        f"{pair['effect']} ({pair.get('fromRowId', 'opening')} -> {pair['toRowId']}): "
        "missing from this computer's last Resolve check. Build refused."
    )


def validate_signed_transitions(
    document: Mapping[str, Any],
    dependencies: Mapping[str, Any],
    manifest: Mapping[str, Any],
    report: Mapping[str, Any] | None = None,
) -> tuple[Mapping[str, Any], ...]:
    """Independently bind authored adjacent rows to exact signed video events.

    Even if an attacker recomputes the manifest/report hashes, a fabricated,
    dropped or changed transition cannot become native write authority.
    """
    raw = manifest.get("transitions", [])
    _need(isinstance(raw, list), "transition plan is not an array")
    all_rows = document.get("activeDraft", {}).get("blocks", [])
    _need(isinstance(all_rows, list), "authored transition rows are unavailable")
    rows = [
        row
        for row in all_rows
        if isinstance(row, Mapping) and row.get("type") != "section"
    ]
    written = document.get("rowTransitions", [])
    _need(isinstance(written, list), "authored transitions are unavailable")
    authored = [
        pair
        for pair in written
        if isinstance(pair, Mapping)
        and pair.get("state") == "active"
        and pair.get("effect") != "cut"
    ]
    # Check identity uniqueness before excluding parked pairs. The signed
    # plan covers only the Draft, not intact saved relationships in Stash.
    _need(
        len({pair.get("id") for pair in authored}) == len(authored),
        "authored transition identities are ambiguous",
    )
    authored = [
        pair
        for pair in authored
        if not _intact_parked_pair(pair, rows, document.get("stash", []))
    ]
    missing_effects = dependencies.get("missingResolveTransitions", [])
    omitted = {
        pair["id"]: missing_transition_message(pair)
        for pair in authored
        if pair["effect"] in missing_effects
    }
    if report is not None:
        warnings = [
            diagnostic
            for diagnostic in report.get("diagnostics", [])
            if diagnostic.get("code") == MISSING_TRANSITION_CODE
        ]
        _need(
            len(warnings) == len(omitted)
            and {d["entity"]["id"]: d["message"] for d in warnings} == omitted
            and all(d.get("severity") == "warning" for d in warnings),
            "missing transition warnings differ from the authored transitions "
            "and inventory",
        )
    authored = [pair for pair in authored if pair["id"] not in omitted]
    _need(
        len(authored) == len(raw),
        "signed transition plan differs from authored active row pairs",
    )
    by_id = {pair.get("id"): pair for pair in authored}
    _events(manifest)
    tracks = {track.get("id"): track for track in manifest.get("tracks", [])}
    root_track = manifest.get("roles", {}).get("primaryRootTrackId")
    _need(
        not raw or (root_track in tracks and tracks[root_track].get("kind") == "video"),
        "transition root track is missing",
    )
    bindings = {
        b.get("requirementKey"): b for b in dependencies.get("preparedMedia", [])
    }
    by_event = {
        item.get("eventId"): item
        for item in manifest.get("events", [])
        if isinstance(item, Mapping)
    }
    occurrences = {
        item.get("payloadId"): item
        for item in dependencies.get("occurrenceResolutions", [])
    }
    has_opening = any("fromRowId" not in pair for pair in authored)
    seen_ids: set[str] = set()
    seen_edges: set[tuple[str, int]] = set()
    for plan in raw:
        _need(isinstance(plan, Mapping), "transition plan entry is malformed")
        ident = plan.get("id")
        _need(
            isinstance(ident, str) and ident in by_id and ident not in seen_ids,
            "transition plan identity was forged or repeated",
        )
        seen_ids.add(ident)
        pair = by_id[ident]
        effect = pair.get("effect")
        edge_wipe = effect == "Edge Wipe"
        swish = effect == "Swish"
        _need(
            plan.get("fromRowId") == pair.get("fromRowId")
            and plan.get("toRowId") == pair.get("toRowId")
            and effect in _IDENTITIES,
            "transition row pair or effect differs from authoring",
        )
        _need(
            plan.get("effectIdentity") == _IDENTITIES[cast(str, effect)],
            "transition category, fingerprint or Studio build is unqualified",
        )
        settings = pair.get("settings")
        _need(isinstance(settings, Mapping), "authored transition settings are missing")
        assert isinstance(settings, Mapping)
        duration = _authored_duration(settings, manifest["timeline"]["frameRate"])
        opening = "fromRowId" not in pair
        alignment = settings.get("alignment", "right" if opening else "center")
        left, right = _required_sides(duration, alignment)
        if edge_wipe:
            angle = settings.get("angle")
            _need(
                not opening
                and duration == 24
                and alignment == "center"
                and _fraction(manifest["timeline"]["frameRate"]) == 24
                and type(angle) is int
                and angle in (90, 180)
                and type(plan.get("angle")) is int
                and plan["angle"] == angle
                and set(settings)
                <= {
                    "angle",
                    "durationFrames",
                    "durationSeconds",
                    "alignment",
                },
                "signed Edge Wipe Angle or placement differs from the request",
            )
        else:
            _need("angle" not in plan, "Cross Dissolve has no qualified Angle setting")
        if swish:
            _need(
                not opening
                and duration in SWISH_FRAMES
                and alignment == "center"
                and _fraction(manifest["timeline"]["frameRate"]) == 24
                and set(settings) <= {"durationFrames", "durationSeconds", "alignment"},
                "signed Swish length or placement is outside what was measured",
            )
        if opening:
            first = next(
                (
                    row
                    for row in rows
                    if row.get("type") == "visual_only"
                    or (row.get("type") == "narration" and row.get("state") == "active")
                ),
                {},
            )
            opening_clip = by_event.get(plan.get("incomingEventId"), {})
            record = opening_clip.get("recordRange", {})
            source = opening_clip.get("sourceRange") or {}
            source_start = source.get("startFrame")
            source_end = source.get("endFrame")
            opening_source: Mapping[str, Any] = next(
                (
                    entry
                    for entry in manifest.get("sources", [])
                    if entry.get("id")
                    == opening_clip.get("provenance", {}).get("sourceId")
                ),
                {},
            )
            opening_binding = bindings.get(
                opening_source.get("preparationRequirementKey"), {}
            )
            decoded_frames = opening_binding.get("verification", {}).get(
                "decodedFrameCount"
            )
            _need(
                _fraction(manifest["timeline"]["frameRate"]) == 24
                and duration == 24
                and alignment == "right"
                and first.get("id") == pair["toRowId"]
                and plan.get("trackId") == root_track
                and plan.get("boundaryFrame") == plan.get("startFrame") == 0
                and plan.get("endFrame")
                == plan.get("requestedDurationFrames")
                == duration
                and plan.get("alignment") == alignment
                and plan.get("disposition") == "apply"
                and "fromRowId" not in plan
                and "outgoingEventId" not in plan
                and "reason" not in plan
                and (root_track, 0) not in seen_edges
                and opening_clip.get("kind") == "primary_visual"
                and opening_clip.get("trackRole") == "primary_root"
                and opening_clip.get("trackId") == root_track
                and opening_clip.get("provenance", {}).get("blockId") == pair["toRowId"]
                and record.get("startFrame") == 0
                and _frame(record.get("endFrame"))
                and record["endFrame"] >= duration
                and _frame(source_start)
                and _frame(source_end)
                and _frame(decoded_frames)
                and duration <= source_start < source_end <= decoded_frames
                and source_end - source_start == record["endFrame"]
                and opening_binding.get("mode") == "verified_reuse",
                "signed opening fade differs from the qualified frame-zero placement",
            )
            seen_edges.add((root_track, 0))
            continue
        from_row, to_row = pair["fromRowId"], pair["toRowId"]
        candidates = [
            index
            for index, row in enumerate(rows[:-1])
            if row.get("id") == from_row
            and rows[index + 1].get("id") == to_row
            and all(
                side.get("type") == "visual_only"
                or (side.get("type") == "narration" and side.get("state") == "active")
                for side in (row, rows[index + 1])
            )
        ]
        _need(len(candidates) == 1, "transition authored rows are no longer adjacent")
        outgoing = by_event.get(plan.get("outgoingEventId"))
        incoming = by_event.get(plan.get("incomingEventId"))
        _need(
            isinstance(outgoing, Mapping)
            and isinstance(incoming, Mapping)
            and outgoing is not incoming,
            "transition event identities are unknown",
        )
        assert isinstance(outgoing, Mapping) and isinstance(incoming, Mapping)
        boundary = plan.get("boundaryFrame")
        disposition = plan.get("disposition")
        _need(
            disposition in {"apply", "cut_insufficient_handles"},
            "transition disposition is unsupported",
        )
        # A named cut records the authored request, not an applied effect.
        # Its requested left span is clipped at frame zero by the compiler.
        is_cut = disposition == "cut_insufficient_handles"
        _need(
            _frame(boundary)
            and (is_cut or boundary >= left)
            and _frame(plan.get("startFrame"))
            and _frame(plan.get("endFrame"))
            and plan["startFrame"]
            == (max(0, boundary - left) if is_cut else boundary - left)
            and plan["endFrame"] == boundary + right
            and plan.get("requestedDurationFrames") == duration
            and plan.get("alignment") == alignment,
            "signed transition duration or boundary span differs from authoring",
        )
        _need(
            (root_track, boundary) not in seen_edges,
            "transition boundary is claimed more than once",
        )
        seen_edges.add((root_track, boundary))
        for event, row_id, end_side in (
            (outgoing, from_row, True),
            (incoming, to_row, False),
        ):
            record = event.get("recordRange", {})
            provenance = event.get("provenance", {})
            _need(
                (
                    (
                        event.get("kind") == "primary_visual"
                        and isinstance(event.get("sourceRange"), Mapping)
                    )
                    or (swish and _on_camera_still(event))
                )
                and event.get("trackId") == root_track
                and event.get("trackRole") == "primary_root"
                and provenance.get("blockId") == row_id
                and (record.get("endFrame") if end_side else record.get("startFrame"))
                == boundary,
                "signed transition does not identify exact adjacent root video events",
            )
        _need(
            plan.get("trackId") == root_track
            and outgoing["recordRange"]["endFrame"]
            == incoming["recordRange"]["startFrame"]
            and outgoing["recordRange"]["endFrame"] == boundary,
            "transition track or cut geometry changed",
        )
        if disposition == "apply":
            _need("reason" not in plan, "applicable transition has a cut reason")
            _need(
                not has_opening or (boundary > 24 and plan["startFrame"] >= 24),
                "the opening fade is too close to the next transition",
            )
            _need(
                not swish
                or not any(
                    other.get("kind") == "lower_third"
                    and other["recordRange"]["startFrame"] < plan["endFrame"]
                    and other["recordRange"]["endFrame"] > plan["startFrame"]
                    for other in manifest.get("events", [])
                ),
                "a lower third overlaps the Swish",
            )
            for event, needed, side in (
                (outgoing, right, "postHandle"),
                (incoming, left, "preHandle"),
            ):
                if _on_camera_still(event):
                    # A still lasts as long as it is asked to, but the shared
                    # length rule below still needs the row to cover the effect.
                    record = event["recordRange"]
                    _need(
                        record["endFrame"] - record["startFrame"] >= duration,
                        "On Camera row is shorter than its transition",
                    )
                    continue
                source = event["sourceRange"]
                source_id = event["provenance"].get("sourceId")
                manifest_source = next(
                    (
                        s
                        for s in manifest.get("sources", [])
                        if s.get("id") == source_id
                    ),
                    None,
                )
                _need(
                    isinstance(manifest_source, Mapping),
                    "transition source is not manifest-bound",
                )
                assert isinstance(manifest_source, Mapping)
                key = manifest_source.get("preparationRequirementKey")
                binding = bindings.get(key)
                _need(
                    isinstance(binding, Mapping),
                    "transition source has no verified preparation",
                )
                assert isinstance(binding, Mapping)
                selected = (
                    source.get("startFrame")
                    if side == "preHandle"
                    else source.get("endFrame")
                )
                count = binding.get("verification", {}).get("decodedFrameCount")
                _need(
                    _frame(selected)
                    and _frame(count)
                    and _frame(source.get("startFrame"))
                    and _frame(source.get("endFrame"))
                    and source["endFrame"] <= count
                    and (
                        selected >= needed
                        if side == "preHandle"
                        else count - selected >= needed
                    ),
                    "transition delivered source handles are insufficient",
                )
                need_seconds = Fraction(needed, 1) / _fraction(
                    manifest["timeline"]["frameRate"]
                )
                _need(
                    _fraction(binding.get("requestedRange", {}).get(side))
                    >= need_seconds
                    if needed
                    else True,
                    "transition preparation did not request full source handles",
                )
        else:
            _need(
                isinstance(plan.get("reason"), str)
                and str(ident) in plan["reason"]
                and str(from_row) in plan["reason"]
                and str(to_row) in plan["reason"],
                "named cut lacks exact authored pair warning",
            )
            # A cut is the *known-short* fallback, not a way to hide a valid
            # authored dissolve or a source whose available handles are unknown.
            shortage: list[bool] = []
            for event, needed, outgoing_side in (
                (outgoing, right, True),
                (incoming, left, False),
            ):
                if _on_camera_still(event):
                    continue
                provenance = event["provenance"]
                descriptor = occurrences.get(provenance.get("payloadId"))
                _need(
                    isinstance(descriptor, Mapping),
                    "named cut has no known original source extent",
                )
                assert isinstance(descriptor, Mapping)
                logical = descriptor.get("logicalSourceBounds")
                _need(
                    isinstance(logical, Mapping),
                    "named cut source bounds are unknown",
                )
                assert isinstance(logical, Mapping)
                in_frame = descriptor.get("occurrenceSourceInFrame")
                low, high = logical.get("startFrame"), logical.get("endFrame")
                _need(
                    _frame(in_frame) and _frame(low) and _frame(high),
                    "named cut source frames are unknown",
                )
                assert isinstance(in_frame, int)
                assert isinstance(low, int) and isinstance(high, int)
                rate = _fraction(logical.get("frameRate"))
                timeline_rate = _fraction(manifest["timeline"]["frameRate"])
                extra = (Fraction(needed, 1) * rate / timeline_rate).__ceil__()
                record = event["recordRange"]
                source_duration = (
                    Fraction(record["endFrame"] - record["startFrame"], 1)
                    * rate
                    / timeline_rate
                ).__ceil__()
                shortage.append(
                    in_frame + source_duration + extra > high
                    if outgoing_side
                    else in_frame - extra < low
                )
            record_too_short = any(
                event["recordRange"]["endFrame"] - event["recordRange"]["startFrame"]
                < duration
                for event in (outgoing, incoming)
            )
            _need(
                any(shortage) or record_too_short,
                "named cut has sufficient source handles",
            )
            if report is not None:
                warnings = [
                    d
                    for d in report.get("diagnostics", [])
                    if d.get("code") == "ROW_TRANSITION_CUT_SHORT_HANDLES"
                    and d.get("entity", {}).get("id") == ident
                    and d.get("severity") == "warning"
                    and d.get("message") == plan["reason"]
                ]
                _need(
                    len(warnings) == 1,
                    "named cut lacks its typed compiler report warning",
                )
    _need(
        seen_ids == set(by_id), "signed transition plan omitted an authored transition"
    )
    if report is not None:
        warnings = [
            d
            for d in report.get("diagnostics", [])
            if d.get("code") == "ROW_TRANSITION_CUT_SHORT_HANDLES"
        ]
        _need(
            len(warnings)
            == sum(p["disposition"] == "cut_insufficient_handles" for p in raw),
            "named cut warning inventory does not match signed plans",
        )
    return tuple(raw)


def _on_camera_still(event: Mapping[str, Any]) -> bool:
    """The temporary presenter picture. It has no source frames to run short of."""
    return (
        event.get("kind") == "placeholder"
        and event.get("sourceRange") is None
        and (event.get("pictureTreatment") or {}).get("kind") == "still"
    )


def _swish_tool(item: Any) -> Any:
    comp = item.GetFusionCompByIndex(1)
    tool = comp.FindTool(SWISH_TOOL) if comp is not None else None
    if tool is None:
        raise SwishRefusal("swish-motion-blur", "Swish has no Pan Left controls")
    return tool


def swish_blur_matches(item: Any) -> bool:
    """The three values that make Pan Left a Swish, read back from Resolve."""
    tool = _swish_tool(item)
    return all(
        type(actual := tool.GetInput(name)) in (int, float) and actual == value
        for name, value in SWISH_BLUR.items()
    )


def set_swish_blur(item: Any) -> None:
    tool = _swish_tool(item)
    for name, value in SWISH_BLUR.items():
        tool.SetInput(name, value)
    # What Resolve reports back is the proof, not what the call returned.
    if not swish_blur_matches(item):
        raise SwishRefusal(
            "swish-motion-blur", "Resolve did not keep the Swish motion blur"
        )


def observe_native_transition(item: Any, plan: Mapping[str, Any]) -> bool:
    """Only real getters, not AddTransition's boolean, prove exact geometry."""
    swish = is_swish(plan)
    return (
        item is not None
        and item.GetType() == "transition"
        and item.GetName()
        == (
            QUALIFIED_EDGE_WIPE["name"]
            if is_edge_wipe(plan)
            else QUALIFIED_SWISH["name"]
            if swish
            else QUALIFIED_EFFECT["name"]
        )
        and (
            not is_edge_wipe(plan)
            or item.GetProperties().get("TransitionCategory") == "simple"
        )
        and item.GetFusionCompCount() == (1 if swish else 0)
        and item.GetStart() == plan["startFrame"]
        and item.GetEnd() == plan["endFrame"]
        and item.GetDuration() == plan["requestedDurationFrames"]
        and isinstance(item.GetUniqueId(), str)
        and bool(item.GetUniqueId())
    )


def edge_wipe_otio(angle: int) -> dict[str, Any]:
    """Resolve 21.2's native 24-frame seed shape from the #1034 export."""

    def parameter(key: str, value: int | float, kind: str) -> dict[str, Any]:
        return {
            "Parameter ID": key,
            "Parameter Value": value,
            "Variant Type": kind,
            "Default Parameter Value": 0 if kind == "Int" else 0.0,
            "Key Frames": {},
        }

    _need(type(angle) is int and angle in (90, 180), "unqualified Edge Wipe Angle")
    offset = {"OTIO_SCHEMA": "RationalTime.1", "rate": 24.0, "value": 12.0}
    return {
        "OTIO_SCHEMA": "Transition.1",
        "name": "Edge Wipe",
        "transition_type": "Custom_Transition",
        "in_offset": offset,
        "out_offset": dict(offset),
        "metadata": {
            "Resolve_OTIO": {
                "Transition Type": "Edge Wipe",
                "Effects": {
                    "Type": 13,
                    "Name": "Edge Wipe",
                    "Effect Name": "Edge Wipe",
                    "Enabled": True,
                    "Display Type": 1,
                    "Parameters": [
                        {
                            **parameter(
                                "transitionCustomCurvesKeyframes", 0.0, "Double"
                            ),
                            "minValue": 0.0,
                            "maxValue": 1.0,
                            "Key Frames": {
                                "0": {"Value": 0.0, "Variant Type": "Double"},
                                "24": {"Value": 1.0, "Variant Type": "Double"},
                            },
                        },
                        {
                            **parameter("angle", angle, "Int"),
                            "minValue": -360.0,
                            "maxValue": 360.0,
                        },
                    ],
                },
            }
        },
    }


def add_edge_wipes_to_otio(
    document: dict[str, Any], plans: Sequence[Mapping[str, Any]]
) -> None:
    """Insert each effect only between its two signed event IDs."""
    pending = {plan["incomingEventId"]: plan for plan in plans}
    for track in document["tracks"]["children"]:
        children = track["children"]
        result: list[dict[str, Any]] = []
        prior_id = None
        for child in children:
            event_id = child["metadata"].get("vera", {}).get("event_id")
            plan = pending.pop(event_id, None)
            if plan is not None:
                _need(
                    prior_id == plan["outgoingEventId"]
                    and track["metadata"]["vera"]["track_id"] == plan["trackId"],
                    "Edge Wipe OTIO boundary differs from the signed pair",
                )
                result.append(edge_wipe_otio(plan["angle"]))
            result.append(child)
            prior_id = event_id
        track["children"] = result
    _need(not pending, "Edge Wipe OTIO omitted a signed pair")


def verify_edge_wipe_otio(
    document: Mapping[str, Any], plans: Sequence[Mapping[str, Any]], track_index: int
) -> None:
    """Compare exported effect metadata against the signed frame and Angle."""
    actual: list[tuple[int, int, int]] = []
    for index, track in enumerate(
        (t for t in document["tracks"]["children"] if t["kind"] == "Video"), 1
    ):
        start = document["global_start_time"]
        _need(start["rate"] == 24, "Edge Wipe export has a wrong rate")
        cursor = start["value"]
        for item in track["children"]:
            if item["OTIO_SCHEMA"] != "Transition.1":
                duration = item["source_range"]["duration"]
                _need(duration["rate"] == 24, "Edge Wipe export item has a wrong rate")
                cursor += duration["value"]
                continue
            metadata = item["metadata"]["Resolve_OTIO"]
            effect = metadata["Effects"]
            angles = [p for p in effect["Parameters"] if p["Parameter ID"] == "angle"]
            _need(
                index == track_index
                and item["transition_type"] == "Custom_Transition"
                and item["name"]
                == metadata["Transition Type"]
                == effect["Effect Name"]
                == "Edge Wipe"
                and type(effect["Type"]) is int
                and effect["Type"] == 13
                and effect["Name"] == "Edge Wipe"
                and effect["Enabled"] is True
                and all(
                    item[side]["rate"] == 24 and item[side]["value"] == 12
                    for side in ("in_offset", "out_offset")
                )
                and len(angles) == 1
                and angles[0]["Variant Type"] == "Int"
                and type(angles[0]["Parameter Value"]) is int,
                "Edge Wipe export identity, Angle type or duration differs",
            )
            actual.append((index, cursor, angles[0]["Parameter Value"]))
    _need(
        sorted(actual)
        == sorted((track_index, p["boundaryFrame"], p["angle"]) for p in plans),
        "Edge Wipe export boundary or Angle differs",
    )


def apply_guarded_transition(plan: Mapping[str, Any], locate_boundary: Any) -> str:
    """Precheck live UID/stamp/adjacency/handles; single write; no retry/rollback."""
    _need(
        plan["disposition"] == "apply"
        and plan.get("effectIdentity") in (QUALIFIED_EFFECT, QUALIFIED_SWISH),
        "only exact qualified direct plans may be applied",
    )
    before = locate_boundary(plan)
    _need(before["transition"] is None, "transition already occupies the boundary")
    if "outgoingEventId" not in plan:
        inc = before["incoming"]
        duration = plan["requestedDurationFrames"]
        _need(
            before["incomingId"] == plan["incomingEventId"]
            and inc.GetStart(False) == 0
            and inc.GetLeftOffset() >= duration
            and inc.GetDuration(False) >= duration,
            "live opening clip identity, frame or handle differs",
        )
        result = inc.AddTransition(
            {
                "type": QUALIFIED_EFFECT["name"],
                "category": QUALIFIED_EFFECT["category"],
                "position": "start",
                "alignment": "right",
                "duration": duration,
            }
        )
        _need(
            result is not None and result is not False,
            "Opening AddTransition was uncertain; no retry",
        )
        after = locate_boundary(plan)
        actual = after["transition"]
        _need(
            after["incomingId"] == before["incomingId"]
            and observe_native_transition(actual, plan),
            "native opening fade did not retain exact geometry or identity",
        )
        return str(actual.GetUniqueId())
    out, inc = before["outgoing"], before["incoming"]
    _need(
        before["outgoingId"] == plan["outgoingEventId"]
        and before["incomingId"] == plan["incomingEventId"],
        "live event marker identity changed",
    )
    _need(
        out.GetEnd(False) == inc.GetStart(False) == plan["boundaryFrame"],
        "native boundary is no longer adjacent",
    )
    left = plan["boundaryFrame"] - plan["startFrame"]
    right = plan["endFrame"] - plan["boundaryFrame"]
    # Resolve's own answer below decides for a still, whose offsets say nothing.
    stills = before.get("stills", ()) if is_swish(plan) else ()
    _need(
        ("outgoing" in stills or out.GetRightOffset() >= right)
        and ("incoming" in stills or inc.GetLeftOffset() >= left)
        and min(out.GetDuration(False), inc.GetDuration(False))
        >= plan["requestedDurationFrames"],
        "live transition handles or clip duration are insufficient",
    )
    # No probes or mutation after this point may be retried automatically.
    result = out.AddTransition(
        {
            "type": plan["effectIdentity"]["name"],
            "category": plan["effectIdentity"]["category"],
            "position": "end",
            "alignment": plan["alignment"],
            "duration": plan["requestedDurationFrames"],
        }
    )
    if is_swish(plan) and (result is None or result is False):
        raise SwishRefusal(
            "swish-not-placed",
            "Resolve did not place the Swish, usually for want of spare frames",
        )
    _need(
        result is not None and result is not False,
        "AddTransition was uncertain; no retry",
    )
    after = locate_boundary(plan)
    _need(
        after["outgoingId"] == before["outgoingId"]
        and after["incomingId"] == before["incomingId"],
        "native boundary changed after transition write",
    )
    actual = after["transition"]
    _need(
        observe_native_transition(actual, plan),
        "native transition did not retain exact geometry or identity",
    )
    if is_swish(plan):
        set_swish_blur(actual)
    return str(actual.GetUniqueId())
