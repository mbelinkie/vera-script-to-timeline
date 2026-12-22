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
from test_inbound_write import ROOT, bind, expand, uid
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.review_target_rules import inbound_review

Json = dict[str, Any]
COMPILER = ROOT / "tests/data/authoring_v2/issue_173/compiler"
COMBINE = "Combine both changes"
GRAPHIC_1 = "r15-v2-gfx-slow-then-sudden"
GRAPHIC_2 = "r15-v3-gfx-recorded-signal"


def compile_inputs(inputs: Json) -> Json:
    result = subprocess.run(
        [
            "node_modules/.bin/tsx",
            "--eval",
            """
import { compileTimelineV2 } from './packages/contracts/src/compiler-core-v2.ts';
import { readFileSync } from 'node:fs';
const {document, dependencies} = JSON.parse(readFileSync(0, 'utf8'));
const r = compileTimelineV2(document, dependencies);
console.log(JSON.stringify(r.ok ? r.manifest : r.diagnostics));
""",
        ],
        input=json.dumps(inputs),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    manifest = json.loads(result.stdout)
    assert isinstance(manifest, dict), str(manifest)[:600]
    return manifest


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
