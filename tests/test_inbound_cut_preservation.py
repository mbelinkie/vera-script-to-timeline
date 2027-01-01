"""Accepting Resolve changes keeps clip timing it did not decide (#1814).

Every script here is written to disk, read back and compiled, because the lost
timing only shows once the saved cut replaces the authored clips.
"""

import json
import subprocess
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from test_inbound_decisions import example
from test_inbound_review import drag_c13
from test_inbound_write import ROOT, bind, digest, expand, prepare, quiet_edges, uid
from vera_timeline_agent.inbound_write import (
    _persist_wordless_boundary,
    _shortened_wordless_frames,
    _wordless_duration_ms,
    reconcile_script,
)
from vera_timeline_agent.presenter_warning_validation import (
    OutputConsistencyError,
    narration_trim_warnings,
    validate_temporary_presenter_report,
)
from vera_timeline_agent.review_gap_row import _clip
from vera_timeline_agent.review_target_rules import inbound_review
from vera_timeline_agent.v2_package import _compiler_hash

Json = dict[str, Any]
COMPILER = ROOT / "tests/data/authoring_v2/issue_173/compiler"
COMBINE = "Combine both changes"
GRAPHIC_1 = "r15-v2-gfx-slow-then-sudden"
GRAPHIC_2 = "r15-v3-gfx-recorded-signal"


def compile_inputs(inputs: Json, part: str = "manifest") -> Json:
    result = subprocess.run(
        [
            "node_modules/.bin/tsx",
            "--eval",
            """
import { compileTimelineV2 } from './packages/contracts/src/compiler-core-v2.ts';
import { readFileSync } from 'node:fs';
const {document, dependencies} = JSON.parse(readFileSync(0, 'utf8'));
const r = compileTimelineV2(document, dependencies);
const all = r.ok ? r.report.diagnostics : r.diagnostics;
const bad = all.filter(d => !r.ok || ['blocking', 'error'].includes(d.severity));
const {manifest, report} = r.ok ? r : {};
console.log(JSON.stringify(bad.length ? bad : {manifest, report}));
""",
        ],
        input=json.dumps(inputs),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    built = json.loads(result.stdout)
    assert isinstance(built, dict), str(built)[:600]
    found: Json = built[part]
    return found


def save_and_reload(script: bytes, folder: Path) -> bytes:
    path = folder / "script.json"
    path.write_bytes(script)
    return path.read_bytes()


def event(case: Json, side: str, key: str) -> Json:
    found: Json = next(e for e in case[side]["events"] if e["eventId"] == key)
    return found


def saved_item(case: Json, key: str) -> Json:
    found: Json = next(
        i
        for r in case["baselineMap"]["rows"]
        for i in r["items"]
        if i["eventId"] == key
    )
    return found


def seen_item(case: Json, key: str) -> Json:
    found: Json = next(
        i
        for r in case["observation"]["rows"]
        for i in r["items"]
        if i.get("eventId") == key
    )
    return found


def cut_of(script: bytes, row: str) -> Json:
    blocks = json.loads(script)["activeDraft"]["blocks"]
    found: Json = next(b for b in blocks if b["id"] == row)["resolveCut"]
    return found


def lengths(manifest: Json, row: str) -> dict[str, tuple[int, int, int, int]]:
    """Clip name to row offset, length and source range."""
    events = [e for e in manifest["events"] if e["provenance"].get("blockId") == row]
    start = next(
        e["recordRange"]["startFrame"] for e in events if e["kind"] == "narration"
    )
    return {
        e["resolveClip"]["name"]: (
            e["recordRange"]["startFrame"] - start,
            e["recordRange"]["endFrame"] - e["recordRange"]["startFrame"],
            e["sourceRange"]["startFrame"],
            e["sourceRange"]["endFrame"],
        )
        for e in events
        if e["kind"] == "resolve_clip"
    }


def native_items(manifest: Json) -> list[Json]:
    """What Resolve would report for a finished build of this manifest."""
    tracks = {t["id"]: t for t in manifest["tracks"]}
    items = []
    for e in manifest["events"]:
        if e["kind"] == "script_marker":
            continue
        clip = e.get("resolveClip", {})
        start = e["recordRange"]["startFrame"]
        length = e["recordRange"]["endFrame"] - start
        first = (e["sourceRange"] or {"startFrame": 0})["startFrame"]
        items.append(
            {
                "eventId": e["eventId"],
                "resolveItemId": "native-" + e["eventId"],
                "name": clip.get("name", e["kind"]),
                "mediaId": clip.get("mediaId", "media-" + e["eventId"]),
                "trackId": e["trackId"],
                "trackKind": tracks[e["trackId"]]["kind"],
                "trackIndex": tracks[e["trackId"]]["index"],
                "startFrame": start,
                "durationFrames": length,
                "sourceStartFrame": first,
                "sourceEndFrame": first + length,
            }
        )
    return items


def unchanged(items: list[Json]) -> list[Json]:
    return [
        {
            "eventId": i["eventId"],
            "resolveItemId": i["resolveItemId"],
            "status": ["unchanged"],
        }
        for i in items
    ]


def repeat_build_case(script: bytes, manifest: Json) -> Json:
    """A new observation of a build produced by the real compiler."""
    rows: dict[str, list[Json]] = {}
    owner = {e["eventId"]: e["provenance"].get("blockId") for e in manifest["events"]}
    for item in native_items(manifest):
        rows.setdefault(owner[item["eventId"]], []).append(item)
    document = json.loads(script)
    return {
        "baselineDocument": document,
        "currentDocument": document,
        "baselineManifest": manifest,
        "currentManifest": manifest,
        "baselineMap": {
            "rows": [
                {
                    "rowId": key,
                    "startFrame": min(i["startFrame"] for i in items),
                    "items": items,
                }
                for key, items in rows.items()
            ]
        },
        "observation": {
            "rows": [
                {"rowId": key, "items": unchanged(items)} for key, items in rows.items()
            ]
        },
    }


def row_event(manifest: Json, row: str, kind: str) -> Json:
    matches: list[Json] = [
        e
        for e in manifest["events"]
        if e["kind"] == kind and e["provenance"].get("blockId") == row
    ]
    (found,) = matches
    return found


@pytest.mark.parametrize(
    "ripple",
    [pytest.param(True, id="ripple"), pytest.param(False, id="deliberate-gap")],
)
@pytest.mark.slow
def test_repeat_wordless_tail_trim(tmp_path: Path, ripple: bool) -> None:
    case, history = example("C04")
    sources = expand(case, history)
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["kinds"] == ["new-row"] and "Accept Resolve" in card["choices"]
    first = save_and_reload(
        reconcile_script(original, case, {card["rows"][0]: "Accept Resolve"}, history),
        tmp_path,
    )
    (wordless,) = [
        b
        for b in json.loads(first)["activeDraft"]["blocks"]
        if b["type"] == "visual_only"
    ]
    row = wordless["id"]
    built = compile_inputs(bind(first, sources))
    assert built["timeline"]["frameRate"] == {"numerator": 24, "denominator": 1}
    before_clip = row_event(built, row, "resolve_clip")
    before_voice = row_event(built, uid("r5"), "narration")
    boundary = before_voice["recordRange"]["startFrame"]
    assert before_clip["recordRange"]["endFrame"] == boundary
    assert wordless["visualOnlyTiming"]["durationOverrideMs"] == 11500

    again = repeat_build_case(first, built)
    assert inbound_review(again)["cards"] == []
    trim = 24
    clip = saved_item(again, before_clip["eventId"])
    assert clip["durationFrames"] == 276
    seen_item(again, clip["eventId"]).update(
        status=["trimmed"],
        changes={
            field: {"before": clip[field], "after": clip[field] - trim}
            for field in ("durationFrames", "sourceEndFrame")
        },
    )
    if ripple:
        for saved_row in again["baselineMap"]["rows"]:
            if saved_row["startFrame"] < boundary:
                continue
            for item in saved_row["items"]:
                seen_item(again, item["eventId"]).update(
                    status=["moved"],
                    changes={
                        "startFrame": {
                            "before": item["startFrame"],
                            "after": item["startFrame"] - trim,
                        }
                    },
                )
    review = inbound_review(again)
    assert review["cannotTell"] == []
    (card,) = review["cards"]
    assert card["rows"] == [row] and not card["blocked"], card
    assert "Accept Resolve" in card["choices"]
    for choice in ("Keep current script", "Defer"):
        assert reconcile_script(first, again, {row: choice}) == first

    second = save_and_reload(
        reconcile_script(first, again, {row: "Accept Resolve"}), tmp_path
    )
    manifest = compile_inputs(bind(second, sources))
    after_clip = row_event(manifest, row, "resolve_clip")
    after_voice = row_event(manifest, uid("r5"), "narration")
    assert (
        after_clip["recordRange"]["startFrame"]
        == before_clip["recordRange"]["startFrame"]
    )
    assert after_clip["recordRange"]["endFrame"] == boundary - trim
    assert after_clip["sourceRange"] == {
        "startFrame": before_clip["sourceRange"]["startFrame"],
        "endFrame": before_clip["sourceRange"]["endFrame"] - trim,
    }
    assert inbound_review(repeat_build_case(second, manifest))["cards"] == []
    # All other native items retain their source, length and placement relative
    # to the unchanged prefix or the first following narration, respectively.
    after_boundary = after_voice["recordRange"]["startFrame"]
    after_items = {i["eventId"]: i for i in native_items(manifest)}
    for saved_row in again["baselineMap"]["rows"]:
        if saved_row["rowId"] == row:
            continue
        for before in saved_row["items"]:
            delta = (
                after_boundary - boundary if saved_row["startFrame"] >= boundary else 0
            )
            assert after_items[before["eventId"]] == dict(
                before, startFrame=before["startFrame"] + delta
            )
    after_block = next(
        b for b in json.loads(second)["activeDraft"]["blocks"] if b["id"] == row
    )
    gap = after_boundary - after_clip["recordRange"]["endFrame"]
    hold = after_block["visualOnlyTiming"]["durationOverrideMs"]
    assert after_boundary == boundary - (trim if ripple else 0)
    assert gap == (0 if ripple else trim)
    assert hold == (10500 if ripple else 11500)


@pytest.mark.parametrize(
    ("shift", "advance", "linked", "problem", "want"),
    [
        (0, 24, False, "", 4000),
        (-30, 24, False, "", 4000),
        (-30, 0, False, "", 5000),
        (10, 12, False, "", 4500),
        (0, 24, True, "", 4000),
        (0, 24, True, "untrimmed-audio", 5000),
        (0, 24, False, "different-successor", 5000),
        (0, 24, False, "unreadable-anchor", 5000),
        (0, 24, False, "missing-anchor", 5000),
        (0, 24, False, "stale-anchor", 5000),
        (0, 24, False, "inserted-row", 5000),
        (0, 24, False, "changed-hold", 6000),
        (0, 24, False, "changed-hold-same-frame", 4999),
        (0, 24, False, "different-final-cut", 5000),
        (0, 24, False, "head-slip", 5000),
        (0, 24, False, "stale-baseline-hold", 6000),
    ],
)
def test_wordless_boundary_evidence(
    shift: int, advance: int, linked: bool, problem: str, want: int
) -> None:
    origin = 100
    video: Json = {
        "eventId": "v",
        "resolveItemId": "v",
        "mediaId": "clip",
        "trackKind": "video",
        "trackIndex": 1,
        "startFrame": origin,
        "durationFrames": 120,
        "sourceStartFrame": 0,
        "sourceEndFrame": 120,
    }
    items = [video]
    if linked:
        items.append(dict(video, eventId="a", resolveItemId="a", trackKind="audio"))
    voice = dict(
        video,
        eventId="n",
        resolveItemId="n",
        mediaId="voice",
        trackKind="audio",
        startFrame=origin + 120,
    )
    base: Json = {
        "id": "w",
        "type": "visual_only",
        "payload": {"pictureKind": "intentional_placeholder"},
        "visualOnlyTiming": {"kind": "visual_only", "durationOverrideMs": 5000},
        "resolveCut": {"clips": [_clip(item, origin) for item in items]},
    }
    if problem == "stale-baseline-hold":
        base["visualOnlyTiming"]["durationOverrideMs"] = 6000
    narration = {"id": "n", "type": "narration"}
    baseline = {"w": base, "n": narration}
    prior = deepcopy(base)
    if problem == "changed-hold":
        prior["visualOnlyTiming"]["durationOverrideMs"] = 6000
    if problem == "changed-hold-same-frame":
        prior["visualOnlyTiming"]["durationOverrideMs"] = 4999
    block = deepcopy(prior)
    saved = {
        "w": {"startFrame": origin, "items": items},
        "n": {"startFrame": origin + 120, "items": [voice]},
    }
    seen: Json = {}
    final: list[Json] = []
    for item in items:
        length = 120 if item["eventId"] == "a" and problem == "untrimmed-audio" else 96
        after = dict(
            item,
            startFrame=origin + shift,
            durationFrames=length,
            sourceEndFrame=length,
        )
        if problem == "head-slip":
            after.update(sourceStartFrame=24, sourceEndFrame=120)
        seen[item["eventId"]] = {
            "eventId": item["eventId"],
            "status": ["trimmed"],
            "changes": {
                field: {"before": item[field], "after": value}
                for field, value in after.items()
                if item[field] != value
            },
        }
        final.append(_clip(after, origin + shift))
    block["resolveCut"]["clips"] = final
    if problem == "different-final-cut":
        final[0]["durationFrames"] -= 1
    next_start = origin + 120 + shift - advance
    seen["n"] = {
        "eventId": "n",
        "status": ["moved"],
        "changes": {"startFrame": {"before": voice["startFrame"], "after": next_start}},
    }
    if problem == "unreadable-anchor":
        seen["n"]["cannotRead"] = ["startFrame"]
    if problem == "missing-anchor":
        del seen["n"]
    if problem == "stale-anchor":
        seen["n"]["changes"]["startFrame"]["before"] -= 1
    changes: Json = {
        "order": ["w", "n"],
        "nowOrder": ["w", "n"],
        "edited": {"w": {"v"}},
        "moved": [],
        "starts": {"w": origin + shift, "n": next_start},
        "added": [],
    }
    if problem == "different-successor":
        changes["nowOrder"] = ["w", "other", "n"]
    if problem == "inserted-row":
        changes["added"] = [{"kind": "new-row", "after": "w"}]
    blocks = [block, deepcopy(narration)]
    case = {
        "baselineManifest": {
            "timeline": {"frameRate": {"numerator": 24, "denominator": 1}}
        },
        "currentDocument": {"activeDraft": {"blocks": [deepcopy(prior), narration]}},
    }
    kinds = {item["eventId"]: "resolve_clip" for item in items} | {"n": "narration"}
    untouched = deepcopy(block)
    _persist_wordless_boundary(
        case, block, prior, blocks, baseline, saved, seen, kinds, changes
    )
    untouched["visualOnlyTiming"]["durationOverrideMs"] = want
    assert block == untouched


@pytest.mark.parametrize(
    ("old_boundary", "new_boundary", "old_tail", "new_tail", "want"),
    [
        (120, 96, 120, 96, 96),
        (120, 120, 120, 96, None),
        (120, 108, 120, 96, 108),
        (120, 90, 120, 96, None),
        (120, 90, 110, 96, None),
        (120, 96, 120, 120, None),
        (120, 0, 120, 0, None),
        (144, 120, 120, 96, 120),
        (144, 110, 120, 96, None),  # More than the trim, without overlap.
        (120, 96, 130, 96, None),
        (120, 130, 120, 96, None),
    ],
)
def test_shortened_wordless_frames(
    old_boundary: int, new_boundary: int, old_tail: int, new_tail: int, want: int | None
) -> None:
    assert (
        _shortened_wordless_frames(
            old_boundary=old_boundary,
            new_boundary=new_boundary,
            old_tail=old_tail,
            new_tail=new_tail,
        )
        == want
    )


@pytest.mark.parametrize(
    "rate",
    [
        {"numerator": 24, "denominator": 1},
        {"numerator": 25, "denominator": 1},
        {"numerator": 30000, "denominator": 1001},
        {"numerator": 60, "denominator": 1},
    ],
)
@pytest.mark.parametrize("frames", [1, 23, 24, 95, 96, 119])
def test_wordless_duration_ms_exact(frames: int, rate: Json) -> None:
    ms = _wordless_duration_ms(frames, rate)
    den = 1000 * rate["denominator"]
    assert ms > 0
    assert (ms * rate["numerator"] + den - 1) // den == frames


@pytest.mark.parametrize(
    ("frames", "rate"),
    [
        (0, {"numerator": 24, "denominator": 1}),
        (-1, {"numerator": 24, "denominator": 1}),
        (1, {"numerator": 0, "denominator": 1}),
        (1, {"numerator": 24, "denominator": 0}),
        (1, {"numerator": 24}),
        (1, {"numerator": 2000, "denominator": 1}),
        (2**53 - 1, {"numerator": 24, "denominator": 1}),
    ],
)
def test_wordless_duration_ms_refuses_inexact_or_invalid(
    frames: int, rate: Json
) -> None:
    with pytest.raises(ValueError):
        _wordless_duration_ms(frames, rate)


def script_shortens_graphic_2(case: Json) -> None:
    graphic = event(case, "currentManifest", GRAPHIC_2)
    graphic["recordRange"]["endFrame"] -= 20
    graphic["sourceRange"]["endFrame"] -= 20


def test_c17a_combine_keeps_each_sides_graphic(tmp_path: Path) -> None:
    case, history = example("C17a")
    script_shortens_graphic_2(case)
    sources = expand(case, history)
    row = uid("r15")
    (card,) = inbound_review(case, history)["cards"]
    assert card["state"] == "both_compatible"
    original = json.dumps(case["currentDocument"]).encode()
    script = save_and_reload(
        reconcile_script(original, case, {row: COMBINE}, history), tmp_path
    )
    manifest = compile_inputs(bind(script, sources))
    clips = lengths(manifest, row)
    # Resolve ended Graphic 1 earlier; the script shortened Graphic 2.
    assert clips["gfx-slow-then-sudden"] == (0, 170, 0, 170)
    assert clips["gfx-recorded-signal"] == (200, 80, 0, 80)
    assert clips["signal-trace_0824"] == (0, 300, 0, 300)


def narration_cut_already_built(case: Json) -> None:
    """The build under review already starts r6's narration 12 frames in."""
    cut = {
        "narrationSourceStartFrame": 12,
        "narrationFrames": 300,
        "narrationAudioHash": "sha256:vo-r6",
        "clips": [
            {
                "offset": item["startFrame"] - 1500,
                **{
                    k: item[k]
                    for k in (
                        "name",
                        "mediaId",
                        "trackIndex",
                        "trackKind",
                        "durationFrames",
                        "sourceStartFrame",
                        "sourceEndFrame",
                    )
                },
            }
            for item in next(
                r["items"] for r in case["baselineMap"]["rows"] if r["rowId"] == "r6"
            )
            if item["trackKind"] == "video"
        ],
    }
    for side in ("baselineDocument", "currentDocument"):
        block = next(b for b in case[side]["activeDraft"]["blocks"] if b["id"] == "r6")
        block["resolveCut"] = deepcopy(cut)
    saved_item(case, "r6-a1-vo-r6").update(sourceStartFrame=12, sourceEndFrame=312)
    for side in ("baselineManifest", "currentManifest"):
        event(case, side, "r6-a1-vo-r6")["sourceRange"] = {
            "startFrame": 12,
            "endFrame": 312,
        }


def test_c03a_overlay_trim_keeps_the_earlier_narration_cut(tmp_path: Path) -> None:
    case, history = example("C03a")
    narration_cut_already_built(case)
    sources = expand(case, history)
    row = uid("r6")
    original = json.dumps(case["currentDocument"]).encode()
    script = save_and_reload(
        reconcile_script(original, case, {row: "Accept Resolve"}, history), tmp_path
    )
    manifest = compile_inputs(bind(script, sources))
    narration = next(
        e
        for e in manifest["events"]
        if e["kind"] == "narration" and e["provenance"]["blockId"] == row
    )
    assert narration["sourceRange"] == {"startFrame": 12, "endFrame": 312}
    span = narration["recordRange"]
    assert span["endFrame"] - span["startFrame"] == 300
    assert lengths(manifest, row)["sensor-opening_0817"] == (0, 186, 0, 186)


def test_c03a_repeat_trim_on_the_next_build(tmp_path: Path) -> None:
    """Accept a narration slip, build it, trim only the overlay, accept again."""
    case, history = example("C03a")
    # The first edit is the narration alone.
    seen_item(case, "r6-v2-sensor-opening_0817").pop("changes")
    seen_item(case, "r6-a1-vo-r6").update(
        status=["cannot tell"],
        changes={
            "sourceStartFrame": {"before": 0, "after": 12},
            "sourceEndFrame": {"before": 300, "after": 312},
        },
    )
    sources = expand(case, history)
    quiet_edges(case)
    row = uid("r6")
    original = json.dumps(case["currentDocument"]).encode()
    first = save_and_reload(
        reconcile_script(original, case, {row: "Accept Resolve"}, history), tmp_path
    )
    built = compile_inputs(bind(first, sources))

    rows: dict[str, list[Json]] = {}
    owner = {e["eventId"]: e["provenance"].get("blockId") for e in built["events"]}
    for item in native_items(built):
        rows.setdefault(owner[item["eventId"]], []).append(item)
    document = json.loads(first)
    again = {
        "baselineDocument": document,
        "currentDocument": document,
        "baselineManifest": built,
        "currentManifest": built,
        "baselineMap": {
            "rows": [
                {
                    "rowId": key,
                    "startFrame": min(i["startFrame"] for i in items),
                    "items": items,
                }
                for key, items in rows.items()
            ]
        },
        "observation": {
            "rows": [
                {"rowId": key, "items": unchanged(items)} for key, items in rows.items()
            ]
        },
    }
    overlay = next(i for i in rows[row] if i["name"] == "sensor-opening_0817")
    seen_item(again, overlay["eventId"]).update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 230, "after": 186},
            "sourceEndFrame": {"before": 230, "after": 186},
        },
    )
    second = save_and_reload(
        reconcile_script(first, again, {row: "Accept Resolve"}), tmp_path
    )
    manifest = compile_inputs(bind(second, sources))
    narration = next(
        e
        for e in manifest["events"]
        if e["kind"] == "narration" and e["provenance"]["blockId"] == row
    )
    assert narration["sourceRange"] == {"startFrame": 12, "endFrame": 312}
    span = narration["recordRange"]
    assert span["endFrame"] - span["startFrame"] == 300
    assert lengths(manifest, row)["sensor-opening_0817"] == (0, 186, 0, 186)


def test_narration_tail_trim_keeps_the_accepted_in_point() -> None:
    case, history = example("C03a")
    quiet_edges(case)
    narration_cut_already_built(case)
    seen_item(case, "r6-a1-vo-r6").update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 300, "after": 290},
            "sourceEndFrame": {"before": 312, "after": 302},
        },
    )
    original = json.dumps(case["currentDocument"]).encode()
    cut = cut_of(
        reconcile_script(original, case, {"r6": "Accept Resolve"}, history), "r6"
    )
    assert cut["narrationSourceStartFrame"] == 12
    assert cut["narrationFrames"] == 290


def test_resolve_can_restore_the_narration_head() -> None:
    case, history = example("C03a")
    narration_cut_already_built(case)
    seen_item(case, "r6-a1-vo-r6").update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 300, "after": 312},
            "sourceStartFrame": {"before": 12, "after": 0},
        },
    )
    original = json.dumps(case["currentDocument"]).encode()
    cut = cut_of(
        reconcile_script(original, case, {"r6": "Accept Resolve"}, history), "r6"
    )
    assert (cut["narrationSourceStartFrame"], cut["narrationFrames"]) == (0, 312)


def test_unrelated_accept_does_not_freeze_untouched_narration() -> None:
    case, history = example("C03a")
    original = json.dumps(case["currentDocument"]).encode()
    cut = cut_of(
        reconcile_script(original, case, {"r6": "Accept Resolve"}, history), "r6"
    )
    assert cut.keys() == {"clips"}


def c17a_with_script_timing() -> tuple[Json, Json, bytes]:
    case, history = example("C17a")
    script_shortens_graphic_2(case)
    return case, history, json.dumps(case["currentDocument"]).encode()


def test_accept_resolve_still_takes_only_resolves_timing() -> None:
    case, history, original = c17a_with_script_timing()
    script = reconcile_script(original, case, {"r15": "Accept Resolve"}, history)
    clips = {c["name"]: c for c in cut_of(script, "r15")["clips"]}
    assert clips["gfx-slow-then-sudden"]["durationFrames"] == 170
    assert clips["gfx-recorded-signal"]["durationFrames"] == 100


def test_combine_applies_script_timing_after_a_ripple() -> None:
    """The row slid in Resolve; the script's change stays relative to the row."""
    case, history, original = c17a_with_script_timing()
    graphic = event(case, "currentManifest", GRAPHIC_2)
    graphic["recordRange"]["startFrame"] += 10
    graphic["sourceRange"]["startFrame"] += 10
    row = next(r for r in case["observation"]["rows"] if r["rowId"] == "r15")
    for item in row["items"]:
        start = saved_item(case, item["eventId"])["startFrame"]
        item.setdefault("changes", {})["startFrame"] = {
            "before": start,
            "after": start - 44,
        }
    clips = {
        c["name"]: c
        for c in cut_of(
            reconcile_script(original, case, {"r15": COMBINE}, history), "r15"
        )["clips"]
    }
    graphic_2 = clips["gfx-recorded-signal"]
    assert (graphic_2["offset"], graphic_2["durationFrames"]) == (210, 70)
    assert (graphic_2["sourceStartFrame"], graphic_2["sourceEndFrame"]) == (10, 80)
    assert clips["gfx-slow-then-sudden"]["offset"] == 0


def test_combine_drops_a_clip_the_script_removed() -> None:
    case, history, original = c17a_with_script_timing()
    case["currentManifest"]["events"].remove(event(case, "currentManifest", GRAPHIC_2))
    script = reconcile_script(original, case, {"r15": COMBINE}, history)
    names = {c["name"] for c in cut_of(script, "r15")["clips"]}
    assert names == {"signal-trace_0824", "gfx-slow-then-sudden"}


@pytest.mark.parametrize(
    ("problem", "message"),
    [
        ("shared", "share one identity"),
        ("added", "added a clip"),
        ("restyled", "look, sound or media"),
        ("on its page", "look, sound or media"),
        ("highlight moved", "look, sound or media"),
        ("resounded", "look, sound or media"),
        ("sound in point", "look, sound or media"),
        ("earlier", "more source than"),
        ("longer", "more source than"),
        ("overlap", "overlap on one track"),
    ],
)
def test_combine_refuses_what_it_cannot_identify(problem: str, message: str) -> None:
    case, history, original = c17a_with_script_timing()
    graphic = event(case, "currentManifest", GRAPHIC_2)
    if problem == "shared":
        case["currentManifest"]["events"].append(deepcopy(graphic))
    elif problem == "added":
        case["currentManifest"]["events"].append(dict(graphic, eventId="new-graphic"))
    elif problem == "restyled":
        graphic["pictureTreatment"] = {"kind": "slate"}
    elif problem == "on its page":
        # #165: a native cut has only the bare clip, not its YouTube page.
        graphic["youtubePageComposite"] = {"version": 1}
    elif problem == "highlight moved":
        event(case, "baselineManifest", GRAPHIC_2)["pageSpotlight"] = {
            "cues": [{"frame": 1}]
        }
        graphic["pageSpotlight"] = {"cues": [{"frame": 2}]}
    elif problem == "resounded":
        graphic["audio"] = {"audioPolicy": "full", "gainDb": 0}
    elif problem == "sound in point":
        graphic["audio"] = {"sampleRange": {"startFrame": 24000, "endFrame": 48000}}
    elif problem == "longer":
        # The build gave Resolve a 100 frame file.
        graphic["recordRange"]["endFrame"] += 40
        graphic["sourceRange"]["endFrame"] += 40
    elif problem == "overlap":
        # Resolve ends Graphic 1 at 170; the script moves Graphic 2 onto it.
        graphic["trackId"] = "v2"
        graphic["recordRange"] = {"startFrame": 4360, "endFrame": 4440}
        for manifest in ("baselineManifest", "currentManifest"):
            case[manifest]["tracks"] = [{"id": "v2", "index": 2}]
    else:
        base = event(case, "baselineManifest", GRAPHIC_2)
        rate = {"numerator": 24, "denominator": 1}
        for side, seconds in ((base, 2), (graphic, 1)):
            side["sourceTimeMapping"] = {
                "sourceOrigin": {"numerator": seconds, "denominator": 1},
                "deliveredRate": rate,
            }
    with pytest.raises(ValueError, match=message):
        reconcile_script(original, case, {"r15": COMBINE}, history)
    # The other answers still work.
    reconcile_script(original, case, {"r15": "Accept Resolve"}, history)


@pytest.mark.parametrize("change", ["level", "length"])
def test_combine_keeps_a_music_span_the_script_changed(change: str) -> None:
    case, history, _ = c17a_with_script_timing()
    span = {"id": "bed-1", "startRowId": "r15", "endRowId": "r15"}
    case["currentDocument"]["rowAudioSpans"] = [span]
    music = {"spanId": "bed-1", "startRowId": "r15", "endRowId": "r15"}
    bed: Json = {
        "eventId": "r15-bed",
        "kind": "music",
        "trackId": "a3",
        "provenance": {"blockId": "r15", "deliveredSourceHash": "sha256:bed"},
        "recordRange": {"startFrame": 4200, "endFrame": 4500},
        "sourceRange": {"startFrame": 0, "endFrame": 300},
        "music": dict(music, gainDb=-18, requestedEndFrame=4500),
    }
    changed = deepcopy(bed)
    if change == "level":
        changed["music"]["gainDb"] = -24
    else:
        # The bed still fills its row, which the script made longer.
        changed["recordRange"]["endFrame"] = 4560
        changed["music"]["requestedEndFrame"] = 4560
    case["baselineManifest"]["events"].append(bed)
    case["currentManifest"]["events"].append(changed)
    item = {
        **saved_item(case, "r15-a1-vo-r15"),
        "eventId": "r15-bed",
        "resolveItemId": "res-bed",
        "name": "bed",
        "mediaId": "media-bed",
        "trackIndex": 3,
    }
    next(r for r in case["baselineMap"]["rows"] if r["rowId"] == "r15")["items"].append(
        item
    )
    next(r for r in case["observation"]["rows"] if r["rowId"] == "r15")["items"].append(
        {"eventId": "r15-bed", "resolveItemId": "res-bed", "status": ["unchanged"]}
    )
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {"r15": COMBINE}, history)
    # The authored bed plays once, as the script now has it.
    assert json.loads(script)["rowAudioSpans"] == [span]
    assert "bed" not in {c["name"] for c in cut_of(script, "r15")["clips"]}


@pytest.mark.slow
@pytest.mark.parametrize("change", ["unchanged", "trimmed", "removed"])
def test_joined_rows_compile_one_music_representation(
    change: str, tmp_path: Path
) -> None:
    """A real authored bed must not also become a native cut on a row join."""
    fixture, _ = example("C12")
    fixture["baselineDocument"]["activeDraft"]["blocks"] = [
        b
        for b in fixture["baselineDocument"]["activeDraft"]["blocks"]
        if b["id"] in {"r8", "r9", "r10"}
    ]
    frozen = prepare(fixture, "baselineDocument")
    document, deps = frozen["document"], frozen["dependencies"]
    first, second, third = document["activeDraft"]["blocks"]
    row, absorbed, later = first["id"], second["id"], third["id"]
    # The abbreviated C12 fixture imports M1 as native media. In this real
    # baseline it is an authored cue only, with a ready WAV binding.
    first["resolveCut"]["clips"] = [
        c
        for c in first["resolveCut"]["clips"]
        if c["mediaId"] != "media-harbor-tide-bed"
    ]
    source = {
        "mediaReferenceId": uid("c12-media"),
        "artifactId": uid("c12-wav"),
        "artifactVersion": 1,
        "contentHash": digest("c12 synthetic WAV"),
    }
    span = {
        "id": uid("c12-m1"),
        "startRowId": row,
        "endRowId": absorbed,
        "source": source,
        "settings": {"gainDb": -14, "fadeInMs": 250, "fadeOutMs": 500},
    }
    # An independent occurrence of the same source must survive the join.
    other = dict(deepcopy(span), id=uid("c12-other"), startRowId=later, endRowId=later)
    document["rowAudioSpans"] = [span, other]
    deps["roles"]["musicTrackId"] = "music"
    deps["musicBindings"] = [
        {
            "spanId": s["id"],
            "source": deepcopy(source),
            "displayFilename": "bed.wav",
            "status": "ready",
            "sampleRate": 48000,
            "channels": 1,
            "durationSamples": 48000 * 30,
        }
        for s in (span, other)
    ]
    baseline = compile_inputs(frozen)
    (bed,) = [
        e for e in baseline["events"] if e.get("music", {}).get("spanId") == span["id"]
    ]
    assert bed["recordRange"] == {"startFrame": 0, "endFrame": 600}
    assert bed["sourceRange"] == {"startFrame": 0, "endFrame": 600}
    assert bed["music"]["gainDb"] == -14
    assert (bed["music"]["fadeInFrames"], bed["music"]["fadeOutFrames"]) == (6, 12)
    (other_event,) = [
        e for e in baseline["events"] if e.get("music", {}).get("spanId") == other["id"]
    ]
    assert len([e for e in baseline["events"] if e["trackRole"] == "music"]) == 2

    items = native_items(baseline)
    owners = {e["eventId"]: e["provenance"]["blockId"] for e in baseline["events"]}
    rows = [
        {
            "rowId": key,
            "startFrame": start,
            "items": [i for i in items if owners[i["eventId"]] == key],
        }
        for key, start in ((row, 0), (absorbed, 300), (later, 600))
    ]
    case = {
        "baselineDocument": document,
        "currentDocument": deepcopy(document),
        "baselineManifest": baseline,
        "currentManifest": deepcopy(baseline),
        "baselineMap": {"rows": rows},
        "observation": {
            "rows": [
                {"rowId": r["rowId"], "items": unchanged(r["items"])} for r in rows
            ]
        },
    }
    case["observation"]["rows"].append(
        {
            "rowId": None,
            "items": [
                {
                    "resolveItemId": "new-bridging-graphic",
                    "mediaId": "graphic-media",
                    "name": "bridging Graphic",
                    "trackKind": "video",
                    "trackIndex": 3,
                    "startFrame": 150,
                    "durationFrames": 300,
                    "sourceStartFrame": 0,
                    "sourceEndFrame": 300,
                    "status": ["added"],
                }
            ],
        }
    )
    native = saved_item(case, bed["eventId"])
    seen = seen_item(case, bed["eventId"])
    if change == "trimmed":
        seen.update(
            status=["trimmed"],
            changes={
                "durationFrames": {"before": 600, "after": 480},
                "sourceStartFrame": {"before": 0, "after": 24},
                "sourceEndFrame": {"before": 600, "after": 504},
            },
        )
    elif change == "removed":
        seen["status"] = ["removed"]
    (card,) = inbound_review(case)["cards"]
    assert card["coveredRows"] == [row, absorbed]
    assert "Accept Resolve" in card["choices"]
    saved = save_and_reload(
        reconcile_script(json.dumps(document).encode(), case, {row: "Accept Resolve"}),
        tmp_path,
    )
    rebuilt = bind(saved, (deps, deps))
    result_doc = rebuilt["document"]
    assert [b["id"] for b in result_doc["activeDraft"]["blocks"]] == [row, later]
    live_ids = {s["id"] for s in result_doc["rowAudioSpans"]}
    rebuilt["dependencies"]["musicBindings"] = [
        binding for binding in deps["musicBindings"] if binding["spanId"] in live_ids
    ]
    manifest = compile_inputs(rebuilt)
    sounds = [e for e in manifest["events"] if e["trackRole"] == "music"]
    assert other_event in sounds
    sounds.remove(other_event)
    if change == "removed":
        assert sounds == []
        assert live_ids == {other["id"]}
    else:
        (cue,) = sounds
        if change == "unchanged":
            assert live_ids == {span["id"], other["id"]}
            assert cue == {**bed, "music": {**bed["music"], "endRowId": row}}
        else:
            assert live_ids == {other["id"]}
            assert cue["kind"] == "resolve_clip"
            assert cue["resolveClip"]["mediaId"] == native["mediaId"]
            assert cue["recordRange"] == {"startFrame": 0, "endFrame": 480}
            assert cue["sourceRange"] == {"startFrame": 24, "endFrame": 504}


def test_combine_with_compiler_made_event_ids(tmp_path: Path) -> None:
    """The same case from two real compiles, not hand-written event IDs."""
    frozen = json.loads(
        (COMPILER / "root-child-overlay-return.input.golden.json").read_text()
    )
    baseline = compile_inputs(frozen)
    current = deepcopy(frozen)
    block = current["document"]["activeDraft"]["blocks"][0]
    # The script starts the clip half a second later in its source and shortens
    # it to 2 s, so preparation makes a new file that Resolve has never seen.
    overlay = block["overlayEvents"][0]
    overlay["timing"]["durationMs"] = 2000
    overlay["payload"]["sourceUsage"]["sourceInFrame"] = 75
    current["dependencies"]["occurrenceResolutions"][1]["occurrenceSourceInFrame"] = 75
    prepared = current["dependencies"]["preparedMedia"][1]
    prepared["requestedRange"].update(
        sourceInFrame=75, duration={"numerator": 2, "denominator": 1}
    )
    prepared["timeMapping"]["sourceOrigin"] = {"numerator": 5, "denominator": 2}
    prepared["verification"].update(
        deliveredHash="sha256:" + "a" * 64, decodedFrameCount=48
    )
    prepared["derivation"]["outputHash"] = "sha256:" + "a" * 64
    row = block["id"]
    after = compile_inputs(current)
    items = native_items(baseline)
    seen = unchanged(items)
    root = next(i for i, item in enumerate(items) if item["name"] == "primary_visual")
    seen[root].update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 96, "after": 80},
            "sourceEndFrame": {"before": 96, "after": 80},
        },
    )
    case = {
        "baselineDocument": frozen["document"],
        "currentDocument": current["document"],
        "baselineManifest": baseline,
        "currentManifest": after,
        "baselineMap": {"rows": [{"rowId": row, "startFrame": 0, "items": items}]},
        "observation": {"rows": [{"rowId": row, "items": seen}]},
    }
    script = save_and_reload(
        reconcile_script(
            json.dumps(current["document"]).encode(), case, {row: COMBINE}
        ),
        tmp_path,
    )
    document = json.loads(script)
    dependencies = deepcopy(current["dependencies"])
    dependencies["document"]["contentHash"] = document["liveContentHash"]
    # Native clips need no prepared media.
    dependencies["occurrenceResolutions"] = dependencies["preparedMedia"] = []
    clips = lengths(
        compile_inputs({"document": document, "dependencies": dependencies}), row
    )
    assert clips["primary_visual"] == (0, 80, 0, 80)
    # Half a second is 12 frames of the file Resolve already has.
    assert clips["overlay_visual"] == (24, 48, 12, 60)
    assert clips["placeholder"] == (24, 24, 0, 24)


def test_combine_refuses_a_merge_when_an_earlier_row_changed_length() -> None:
    case, history = example("C12")
    row_8 = [
        e
        for e in case["currentManifest"]["events"]
        if e["provenance"].get("blockId") == "r8" and e["kind"] == "narration"
    ]
    row_8[0]["recordRange"]["endFrame"] += 60
    (card,) = inbound_review(case, history)["cards"]
    assert COMBINE in card["choices"]
    original = json.dumps(case["currentDocument"]).encode()
    with pytest.raises(ValueError, match="joined row changed length"):
        reconcile_script(original, case, {"r8": COMBINE}, history)


def rebound(script: bytes, sources: Json) -> Json:
    """Compiler inputs for a saved script whose clips are all native."""
    document = json.loads(script)
    dependencies = deepcopy(sources)
    dependencies["document"].update(
        contentHash=document["liveContentHash"],
        textHash=digest(document["activeDraft"]["blocks"][0]["text"]),
    )
    dependencies["occurrenceResolutions"] = dependencies["preparedMedia"] = []
    return {"document": document, "dependencies": dependencies}


def recorded_again(
    inputs: Json, text: str, audio: str, frames: int, direction: str | None = None
) -> Json:
    """The next saved script: these words, spoken in this recording.

    ``direction`` marks one already bracketed word as a stage direction, as the
    product does: the text stays, but the word is no longer spoken.
    """
    after = deepcopy(inputs)
    document, dependencies = after["document"], after["dependencies"]
    block = document["activeDraft"]["blocks"][0]
    (timing,) = dependencies["narrationTimingMaps"]
    if text != block["text"]:
        # Words are added at the end, so the visuals keep the words they hang on.
        assert text.startswith(block["text"] + " ")
        for word in (
            text[len(block["text"]) :].replace("[", "").replace("]", "").split()
        ):
            token = {
                "value": word,
                "startOffset": text.index(word),
                "endOffset": text.index(word) + len(word),
            }
            block["tokens"].append({"id": uid(word), **token})
            timing["tokens"].append(
                {
                    "tokenId": uid(word),
                    "quotedText": word,
                    "startOffset": token["startOffset"],
                    "endOffset": token["endOffset"],
                    "startTime": {"numerator": len(timing["tokens"]), "denominator": 1},
                    "endBasis": "unknown",
                }
            )
        block["text"] = text
        timing["textHash"] = digest(text)
    if direction:
        (token,) = [t for t in block["tokens"] if t["value"] == direction]
        token["spoken"] = False
        timing["tokens"] = [t for t in timing["tokens"] if t["tokenId"] != token["id"]]
    # Narration makes a new asset for every row revision, even for the same audio.
    block["version"] += 1
    timing["blockRevision"] = block["version"]
    asset = uid(f"{audio}-{block['version']}")
    sound = {"narrationAssetId": asset, "audioHash": "sha256:" + audio * 64}
    timing.update(sound)
    timing["audio"].update(sound, durationSamples=frames * 2000)
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    dependencies["document"].update(
        contentHash=document["liveContentHash"], textHash=digest(block["text"])
    )
    return after


def edited_by_the_product(document: Json, inserted: str) -> Json:
    """The script after the app's own text edit adds words at the end of its row."""
    result = subprocess.run(
        [
            "node_modules/.bin/tsx",
            "--eval",
            """
import { createRowEditSessionV2 } from './packages/contracts/src/authoring-v2.ts';
import { readFileSync } from 'node:fs';
const {document, inserted, editId} = JSON.parse(readFileSync(0, 'utf8'));
const row = document.activeDraft.blocks[0];
const end = row.text.length;
console.log(JSON.stringify(createRowEditSessionV2(document).apply({
  kind: 'edit_narration_text', rowId: row.id, startOffset: end, endOffset: end,
  insertedText: inserted, editId,
})));
""",
        ],
        input=json.dumps(
            {"document": document, "inserted": inserted, "editId": uid("added word")}
        ),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    edited = json.loads(result.stdout)
    assert edited["ok"], str(edited["diagnostics"])
    found: Json = edited["document"]
    return found


def bound_take(document: Json, sources: Json, audio: str, frames: int) -> Json:
    """Compiler inputs once this recording of the row's present words is bound."""
    row = document["activeDraft"]["blocks"][0]
    inputs = rebound(json.dumps(document).encode(), sources)
    (timing,) = inputs["dependencies"]["narrationTimingMaps"]
    sound = {
        "narrationAssetId": uid(f"{audio}-{row['version']}"),
        "audioHash": "sha256:" + audio * 64,
    }
    timing.update(
        sound,
        blockRevision=row["version"],
        textHash=digest(row["text"]),
        tokens=[
            {
                "tokenId": token["id"],
                "quotedText": token["value"],
                "startOffset": token["startOffset"],
                "endOffset": token["endOffset"],
                "startTime": {"numerator": second, "denominator": 1},
                "endBasis": "unknown",
            }
            for second, token in enumerate(row["tokens"])
        ],
    )
    timing["audio"].update(sound, durationSamples=frames * 2000)
    return inputs


def review_of(baseline: Json, built: Json, current: Json, after: Json) -> Json:
    """A finished build of ``baseline``, untouched in Resolve so far."""
    row = baseline["document"]["activeDraft"]["blocks"][0]["id"]
    items = native_items(built)
    case = {
        "baselineDocument": baseline["document"],
        "currentDocument": current["document"],
        "baselineManifest": built,
        "currentManifest": after,
        "baselineMap": {"rows": [{"rowId": row, "startFrame": 0, "items": items}]},
        "observation": {"rows": [{"rowId": row, "items": unchanged(items)}]},
    }
    quiet_edges(case)
    return case


def spoken(manifest: Json) -> tuple[int, int]:
    """First source frame and length of the row's narration."""
    (narration,) = [e for e in manifest["events"] if e["kind"] == "narration"]
    span = narration["recordRange"]
    first = (narration["sourceRange"] or {"startFrame": 0})["startFrame"]
    return first, span["endFrame"] - span["startFrame"]


def narration_trim_built(
    folder: Path, text: str | None = None, golden: str = "root-child-overlay-return"
) -> tuple[Json, Json]:
    """Accept a 12 frame head trim of a 96 frame narration, then build it."""
    frozen = json.loads((COMPILER / f"{golden}.input.golden.json").read_text())
    if text:
        frozen = recorded_again(frozen, text, "f", 96)
    built = compile_inputs(frozen)
    assert spoken(built) == (0, 96)
    case = review_of(frozen, built, frozen, built)
    narration = next(e for e in built["events"] if e["kind"] == "narration")
    seen_item(case, narration["eventId"]).update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 96, "after": 80},
            "sourceStartFrame": {"before": 0, "after": 12},
            "sourceEndFrame": {"before": 96, "after": 92},
        },
    )
    row = frozen["document"]["activeDraft"]["blocks"][0]["id"]
    script = save_and_reload(
        reconcile_script(
            json.dumps(frozen["document"]).encode(), case, {row: "Accept Resolve"}
        ),
        folder,
    )
    accepted = rebound(script, frozen["dependencies"])
    manifest = compile_inputs(accepted)
    assert spoken(manifest) == (12, 80)
    return accepted, manifest


def trim_overlay(case: Json, built: Json) -> int:
    """The editor ends the overlay 10 frames early. Returns its old length."""
    overlay = next(i for i in native_items(built) if i["name"] == "overlay_visual")
    length: int = overlay["durationFrames"]
    seen_item(case, overlay["eventId"]).update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": length, "after": length - 10},
            "sourceEndFrame": {
                "before": overlay["sourceEndFrame"],
                "after": overlay["sourceEndFrame"] - 10,
            },
        },
    )
    return length


SAME_WORDS = "alpha beta gamma"
NEW_WORDS = SAME_WORDS + " delta"


@pytest.mark.parametrize(
    ("answer", "text", "audio", "frames", "expected"),
    [
        # The rewritten row has a new recording, so none of it is cut.
        pytest.param(COMBINE, NEW_WORDS, "d", 144, (0, 144), id="rewritten"),
        pytest.param(COMBINE, NEW_WORDS, "d", 76, (0, 76), id="rewritten shorter"),
        pytest.param(COMBINE, SAME_WORDS, "d", 100, (0, 100), id="new voice"),
        # The script changed something else; the audio is the same bytes.
        pytest.param(COMBINE, SAME_WORDS, "f", 96, (12, 80), id="same audio"),
        # Resolve's version brings back the old words, which the cut was made for.
        pytest.param("Accept Resolve", NEW_WORDS, "d", 144, (12, 80), id="old words"),
        # The old words come back, but in the new voice.
        pytest.param("Accept Resolve", SAME_WORDS, "d", 100, (0, 100), id="old voice"),
    ],
)
def test_an_earlier_narration_cut_applies_only_to_its_own_recording(
    answer: str,
    text: str,
    audio: str,
    frames: int,
    expected: tuple[int, int],
    tmp_path: Path,
) -> None:
    """Accept a narration trim, build, change the row, then trim its overlay."""
    accepted, built = narration_trim_built(tmp_path)
    current = recorded_again(accepted, text, audio, frames)
    case = review_of(accepted, built, current, compile_inputs(current))
    length = trim_overlay(case, built)
    row = current["document"]["activeDraft"]["blocks"][0]["id"]
    (card,) = inbound_review(case, {})["cards"]
    assert card["state"] == "both_compatible"
    script = save_and_reload(
        reconcile_script(json.dumps(current["document"]).encode(), case, {row: answer}),
        tmp_path,
    )
    saved = json.loads(script)["activeDraft"]["blocks"][0]
    # The next build speaks the saved words: the old ones are still cached.
    sources = current if saved["text"] == text else accepted
    (timing,) = sources["dependencies"]["narrationTimingMaps"]
    timing["blockRevision"] = saved["version"]
    manifest = compile_inputs(rebound(script, sources["dependencies"]))
    assert spoken(manifest) == expected
    assert lengths(manifest, row)["overlay_visual"][1] == length - 10


@pytest.mark.parametrize(
    ("text", "audio", "frames", "expected"),
    [
        pytest.param(NEW_WORDS, "d", 144, (0, 144), id="rewritten"),
        pytest.param(SAME_WORDS, "d", 100, (0, 100), id="new voice"),
        pytest.param(SAME_WORDS, "d", 76, (0, 76), id="shorter"),
        pytest.param(SAME_WORDS, "f", 96, (12, 80), id="same audio"),
    ],
)
def test_the_next_build_cuts_only_the_recording_the_trim_was_made_for(
    text: str, audio: str, frames: int, expected: tuple[int, int], tmp_path: Path
) -> None:
    """Accept a narration trim, change the row, build. No second review (#1995)."""
    accepted, _ = narration_trim_built(tmp_path)
    current = recorded_again(accepted, text, audio, frames)
    assert spoken(compile_inputs(current)) == expected


def test_a_row_rewritten_in_the_app_after_accept_resolve_plays_in_full(
    tmp_path: Path,
) -> None:
    """The four steps of #1995, each done by the product's own code."""
    # 1 and 2: compile the 96 frame row, then accept the trim to 12 and 80.
    # The app cannot edit the other tests' row: it holds a cutaway in a visual.
    accepted, built = narration_trim_built(tmp_path, golden="flat")
    assert spoken(built) == (12, 80)
    document = accepted["document"]
    row = document["activeDraft"]["blocks"][0]
    # 3: add a word with the app's own edit. The accepted trim stays on the row.
    edited = edited_by_the_product(document, " delta")
    rewritten = edited["activeDraft"]["blocks"][0]
    assert rewritten["text"] == row["text"] + " delta"
    assert rewritten["version"] == row["version"] + 1
    assert rewritten["resolveCut"] == row["resolveCut"]
    # 4: bind the new 144 frame recording and compile.
    script = save_and_reload(json.dumps(edited).encode(), tmp_path)
    take = bound_take(json.loads(script), accepted["dependencies"], "d", 144)
    assert spoken(compile_inputs(take)) == (0, 144)


BRACKETED = SAME_WORDS + " [softly]"


@pytest.mark.parametrize(
    ("before", "after", "direction", "voice", "expected"),
    [
        # The old words come back, but the voice is new: nothing may be cut.
        pytest.param(SAME_WORDS, NEW_WORDS, None, "e", (0, 100), id="words and voice"),
        # Only what is spoken changed. The old recording comes back with its trim.
        pytest.param(BRACKETED, BRACKETED, "softly", "f", (12, 80), id="direction"),
    ],
)
def test_accept_resolve_restores_a_trim_only_with_its_recording(
    before: str,
    after: str,
    direction: str | None,
    voice: str,
    expected: tuple[int, int],
    tmp_path: Path,
) -> None:
    """Follow-ups from #1989: ``voice`` speaks the restored row in the next build."""
    accepted, built = narration_trim_built(tmp_path, before)
    current = recorded_again(accepted, after, "d", 144, direction)
    case = review_of(accepted, built, current, compile_inputs(current))
    trim_overlay(case, built)
    row = current["document"]["activeDraft"]["blocks"][0]["id"]
    script = save_and_reload(
        reconcile_script(
            json.dumps(current["document"]).encode(), case, {row: "Accept Resolve"}
        ),
        tmp_path,
    )
    saved = json.loads(script)["activeDraft"]["blocks"][0]
    assert saved["tokens"] == accepted["document"]["activeDraft"]["blocks"][0]["tokens"]
    sources = deepcopy(accepted["dependencies"])
    (timing,) = sources["narrationTimingMaps"]
    timing["blockRevision"] = saved["version"]
    if voice != "f":
        timing["audioHash"] = timing["audio"]["audioHash"] = "sha256:" + voice * 64
        timing["audio"]["durationSamples"] = 100 * 2000
    assert spoken(compile_inputs(rebound(script, sources))) == expected


def without_recording(inputs: Json) -> Json:
    """The same script as saved before a trim named its recording."""
    older = deepcopy(inputs)
    document = older["document"]
    del document["activeDraft"]["blocks"][0]["resolveCut"]["narrationAudioHash"]
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    older["dependencies"]["document"]["contentHash"] = document["liveContentHash"]
    return older


def test_an_older_unnamed_trim_is_never_guessed_to_fit(tmp_path: Path) -> None:
    """The build under review was cut by it, but maybe wrongly: see #1995."""
    accepted, built = narration_trim_built(tmp_path)
    older = without_recording(accepted)
    assert spoken(compile_inputs(older)) == (0, 96)
    # ``built`` is what the compiler of that time made: starts at 12, lasts 80.
    case = review_of(older, built, older, built)
    trim_overlay(case, built)
    row = older["document"]["activeDraft"]["blocks"][0]["id"]
    original = json.dumps(older["document"]).encode()
    script = save_and_reload(
        reconcile_script(original, case, {row: "Accept Resolve"}), tmp_path
    )
    cut = cut_of(script, row)
    # Still there and still unnamed, so every build goes on warning about it.
    assert (cut["narrationSourceStartFrame"], cut["narrationFrames"]) == (12, 80)
    assert "narrationAudioHash" not in cut
    assert spoken(compile_inputs(rebound(script, older["dependencies"]))) == (0, 96)


@pytest.mark.parametrize(
    ("start", "length", "expected"),
    [
        # Frames 12 to 92 of a 144 frame recording were built. The edge the
        # editor left alone came from the older trim, which may be another
        # recording's, so it goes back to the recording's own edge.
        pytest.param(12, 70, (0, 82), id="tail"),
        pytest.param(20, 72, (20, 124), id="head"),
        pytest.param(20, 60, (20, 60), id="both"),
    ],
)
def test_a_retrim_keeps_only_the_edges_the_editor_moved_from_an_unnamed_trim(
    start: int, length: int, expected: tuple[int, int], tmp_path: Path
) -> None:
    accepted, _ = narration_trim_built(tmp_path)
    older = without_recording(recorded_again(accepted, NEW_WORDS, "d", 144))
    # The compiler of that time cut the new recording with the old bounds.
    built = compile_inputs(older)
    (narration,) = [e for e in built["events"] if e["kind"] == "narration"]
    narration["sourceRange"] = {"startFrame": 12, "endFrame": 92}
    narration["recordRange"] = {"startFrame": 0, "endFrame": 80}
    case = review_of(older, built, older, built)
    now = {
        "durationFrames": (80, length),
        "sourceStartFrame": (12, start),
        "sourceEndFrame": (92, start + length),
    }
    seen_item(case, narration["eventId"]).update(
        status=["trimmed"],
        changes={
            k: {"before": was, "after": to} for k, (was, to) in now.items() if was != to
        },
    )
    row = older["document"]["activeDraft"]["blocks"][0]["id"]
    script = save_and_reload(
        reconcile_script(
            json.dumps(older["document"]).encode(), case, {row: "Accept Resolve"}
        ),
        tmp_path,
    )
    assert cut_of(script, row)["narrationAudioHash"] == "sha256:" + "d" * 64
    assert spoken(compile_inputs(rebound(script, older["dependencies"]))) == expected


def test_a_trim_of_the_new_recording_forgets_the_old_ones_start(tmp_path: Path) -> None:
    accepted, _ = narration_trim_built(tmp_path)
    current = recorded_again(accepted, NEW_WORDS, "d", 144)
    built = compile_inputs(current)
    case = review_of(current, built, current, built)
    narration = next(e for e in built["events"] if e["kind"] == "narration")
    seen_item(case, narration["eventId"]).update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 144, "after": 130},
            "sourceEndFrame": {"before": 144, "after": 130},
        },
    )
    row = current["document"]["activeDraft"]["blocks"][0]["id"]
    script = save_and_reload(
        reconcile_script(
            json.dumps(current["document"]).encode(), case, {row: "Accept Resolve"}
        ),
        tmp_path,
    )
    cut = cut_of(script, row)
    assert cut["narrationAudioHash"] == "sha256:" + "d" * 64
    assert "narrationSourceStartFrame" not in cut
    manifest = compile_inputs(rebound(script, current["dependencies"]))
    assert spoken(manifest) == (0, 130)


@pytest.mark.parametrize("named", [True, False])
def test_packaging_admits_only_the_true_trim_warning(
    named: bool, tmp_path: Path
) -> None:
    """An unknown warning would stop the build that now plays every word."""
    accepted, built = narration_trim_built(tmp_path)
    inputs = (
        recorded_again(accepted, NEW_WORDS, "d", 144)
        if named
        else without_recording(accepted)
    )
    document, manifest = inputs["document"], compile_inputs(inputs)
    report = compile_inputs(inputs, "report")
    # The native clips cover the row's presenter still, which packaging refuses
    # for its own reasons. Only the narration is checked here.
    for script in (document, accepted["document"]):
        del script["activeDraft"]["blocks"][0]["primaryVisualSequence"]
    assert [d["severity"] for d in report["diagnostics"]] == ["warning"]
    assert validate_temporary_presenter_report(document, manifest, report) == set()
    (said,) = narration_trim_warnings(report)
    assert said.endswith(report["diagnostics"][0]["message"])

    changed = deepcopy(report)
    changed["diagnostics"][0]["message"] = "Something else."
    twice = dict(report, diagnostics=report["diagnostics"] * 2)
    for bad in (changed, twice):
        with pytest.raises(OutputConsistencyError, match="narration trim warning"):
            validate_temporary_presenter_report(document, manifest, bad)
    # The trim does fit this recording, so the same warning would be false.
    with pytest.raises(OutputConsistencyError, match="narration trim warning"):
        validate_temporary_presenter_report(accepted["document"], built, report)


def test_a_dragged_trade_keeps_its_pictures_when_a_row_moves_later() -> None:
    """C13 made by dragging: the next build and a later row move both follow it."""
    case, history = example("C13")
    drag_c13(case)
    sources = expand(case, history)
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    answers = {card["rows"][0]: "Accept Resolve"}
    script = reconcile_script(original, case, answers, history)

    def pictures(source: bytes) -> dict[str, list[tuple[str, int]]]:
        manifest = compile_inputs(bind(source, sources))
        starts = {
            e["provenance"]["blockId"]: e["recordRange"]["startFrame"]
            for e in manifest["events"]
            if e["kind"] == "narration"
        }
        return {
            key: sorted(
                (e["resolveClip"]["name"], e["recordRange"]["startFrame"] - starts[row])
                for e in manifest["events"]
                if e.get("resolveClip") and e["provenance"]["blockId"] == row
            )
            for key, row in (("r6", uid("r6")), ("r7", uid("r7")))
        }

    want = {
        "r6": [("channel-light_0818", 0), ("oc-dock", 0)],
        "r7": [("oc-dock-2", 0), ("sensor-opening_0817", 0)],
    }
    assert pictures(script) == want
    document = json.loads(script)
    blocks = document["activeDraft"]["blocks"]
    at = next(i for i, b in enumerate(blocks) if b["id"] == uid("r7"))
    blocks.insert(at + 1, blocks.pop(at))
    for index, block in enumerate(blocks):
        block["orderKey"] = f"a{index:08d}"
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    assert pictures(json.dumps(document).encode()) == want
