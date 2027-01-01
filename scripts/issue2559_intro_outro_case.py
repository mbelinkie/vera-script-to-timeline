"""Replay the #2559 Intro and Outro check in Resolve using only generated media.

At 24 fps: a red clip, the Intro, On Camera, a green clip, then the Outro under
narration. The stand-in animations count their own frames at 30 fps, and each music
file has one click at its hit. ``--show`` uses a show already set up on this computer
instead, read-only, for a local check.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path
from typing import Any

from issue326_prepare_music_probe import (
    SAMPLES_PER_FRAME,
    _refresh_bindings,
    _row_audio,
    _write_pcm_wav,
)
from issue600_native_prepare import ROOT, _id, _write
from issue1034_edge_wipe_case import prepare
from vera_timeline_agent import graphic_background_native
from vera_timeline_agent.build_timeline_once import (
    _external_resolve,
    exclusive_resolve_build,
)
from vera_timeline_agent.placeholder_slate import render_placeholder_slate
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.quote_box_native import QUOTE_BOX_TEMPLATE_REVISION
from vera_timeline_agent.transition_delivery_v2 import SWISH_BLUR, SWISH_TOOL
from vera_timeline_agent.workflow_package import sha256
from vera_timeline_agent.workflow_v2 import (
    _assert_readback_target,
    _current_readback_target,
    load_verified_package_v2,
    observe_current_timeline_v2,
)

Json = dict[str, Any]
SCRATCH = Path.home() / ".local/share/vera/issue-2559"
OUTRO_FRAMES = 240
VERSION = "made-up-show"
PLACEMENT = {"size": 120, "x": 4, "y": -3, "rotation": 5, "photoBoost": 60}


def _rows(document: Json) -> list[Json]:
    return [r for r in document["activeDraft"]["blocks"] if r["type"] == "narration"]


def customize(root: Path, document: Json, deps: Json) -> None:
    """Make the second row On Camera, and the last a long On Camera row to end on."""
    rows = _rows(document)
    # The shared fixture keeps source sound on A5, which is music's own track.
    next(t for t in deps["tracks"] if t["id"] == "source-audio")["index"] = 2
    size = deps["timeline"]
    picture = root / "assets/on-camera.png"
    picture.parent.mkdir()
    picture.write_bytes(
        render_placeholder_slate("ON CAMERA", size["width"], size["height"])
    )
    for row in (rows[1], rows[3]):
        slot = row["primaryVisualSequence"]["slots"][0]
        dropped = slot["payload"]["payloadId"]
        slot["payload"] = {"kind": "on_camera", "presenterChoiceId": None}
        deps["occurrenceResolutions"] = [
            item
            for item in deps["occurrenceResolutions"]
            if item["payloadId"] != dropped
        ]
    deps["authoringDefaults"]["presenterStill"] = {
        "mediaReferenceId": _id(f"{root.name}:presenter"),
        "artifactId": _id(f"{root.name}:presenter-artifact"),
        "artifactVersion": 1,
        "contentHash": f"sha256:{sha256(picture)}",
        "projectRelativeLocator": "assets/on-camera.png",
        "width": size["width"],
        "height": size["height"],
        "provenance": {"origin": "local_import", "originalFilename": picture.name},
    }


def _music(path: Path, seconds: float, hit: float) -> None:
    """Quiet stereo tones, different on each side, with a click exactly at the hit."""
    total, click = round(seconds * 48_000), round(hit * 48_000)
    with wave.open(str(path), "wb") as wav:
        wav.setparams((2, 3, 48_000, total, "NONE", "not compressed"))
        data = bytearray()
        for index in range(total):
            loud = 0 <= index - click < 48
            left = 0.9 if loud else 0.1 * math.sin(index * math.tau * 220 / 48_000)
            right = 0.9 if loud else 0.05 * math.sin(index * math.tau * 330 / 48_000)
            for value in (left, right):
                data += struct.pack("<i", round(value * 8_388_607) << 8)[1:]
        wav.writeframes(bytes(data))


def make_show(root: Path) -> Path:
    """Stand-ins for a show's files, set up with the script the docs describe."""
    files, assets = root / "show-files", root / "show-assets"
    files.mkdir()
    assets.mkdir(mode=0o700)
    for name, frames, graph in (
        ("shot-1", 161, "testsrc=s=1920x1080:r=30"),
        ("shot-2", 101, "testsrc2=s=1920x1080:r=30"),
        ("closing", 100, "testsrc=s=1920x1080:r=30,hue=h=120"),
    ):
        (files / name).mkdir()
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                graph,
                "-frames:v",
                str(frames),
                "-start_number",
                "0",
                str(files / name / "picture_%05d.png"),
            ],
            check=True,
        )
    for name in ("bubble", "second", "closing"):
        (files / f"{name}.png").write_bytes(render_placeholder_slate(name, 640, 360))
    _music(files / "opening.wav", 9, 32 / 30)
    _music(files / "ending.wav", 18, 10.0075)
    _write(
        files / "version.json",
        {
            "id": VERSION,
            "name": "Made-up Show",
            "framesPerSecond": 30,
            "intro": {
                "shots": ["shot-1", "shot-2"],
                "shotSeconds": [119 / 30, 78 / 30],
                "title": "EV25 Opener Bubble",
                "music": "opening.wav",
                "musicLeadSeconds": 32 / 30,
                "pictures": {"bubble": "bubble.png", "second": "second.png"},
                "bubble": {"left": 60, "top": 40, "width": 50},
            },
            "outro": {
                "animation": "closing",
                "music": "ending.wav",
                "hitSeconds": 10.0075,
                "startSeconds": 5,
                "fadeInSeconds": 1,
                "pictures": {"closing": "closing.png"},
            },
        },
    )
    subprocess.run(
        [
            "node",
            str(ROOT / "scripts/set-up-intro-outro.mjs"),
            str(files / "version.json"),
            str(assets),
        ],
        check=True,
    )
    return assets


def add_intro_outro(root: Path, assets: Path, picture: Path | None) -> None:
    """Put an Intro before On Camera and an Outro on the last row, as the app does."""
    inputs = root / "inputs"
    document = json.loads((inputs / "script-document.json").read_bytes())
    deps = json.loads((inputs / "compiler-dependencies.json").read_bytes())
    paths = json.loads((inputs / "media-paths.json").read_bytes())
    rows = _rows(document)
    camera, ending = rows[1], rows[3]

    audio = root / "media/narration-ending.wav"
    _write_pcm_wav(audio, [(550, OUTRO_FRAMES * SAMPLES_PER_FRAME)], 0.12)
    long = _row_audio(root.name, "E", ending["id"], "D", audio, OUTRO_FRAMES)
    ending["tokens"] = long["row"]["tokens"]
    short = next(
        entry
        for entry in deps["narrationTimingMaps"]
        if entry["blockId"] == ending["id"]
    )
    del paths[f"source:{short['narrationAssetId']}"]
    deps["narrationTimingMaps"] = [
        entry
        for entry in deps["narrationTimingMaps"]
        if entry["blockId"] != ending["id"]
    ] + [long["timing"]]
    paths[f"source:{long['assetId']}"] = str(audio)

    show = json.loads((assets / "intro-outro/versions.json").read_bytes())
    version = next(v for v in show["versions"] if v["id"] == show["current"])
    pin = {"id": version["id"], "name": version["name"]}
    picture_id = _id(f"{root.name}:bubble-picture")
    if picture is None:
        picture = root / "bubble-picture.png"
        graph = "smptehdbars=s=1280x720"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                graph,
                "-frames:v",
                "1",
                str(picture),
            ],
            check=True,
        )
    locator = f"intro-pictures/{picture_id}{picture.suffix.lower()}"
    # A real host already has this folder. Leave what is in it alone.
    host = root / "host"
    saved = host / document["projectId"] / locator
    saved.parent.mkdir(parents=True)
    saved.write_bytes(picture.read_bytes())
    shutil.copytree(assets / "intro-outro", host / "intro-outro")

    intro_row = {
        **camera,
        "id": _id(f"{root.name}:intro-row"),
        "orderKey": camera["orderKey"],
        "text": "",
        "tokens": [],
        # An untouched empty row is On Camera by default.
        "primaryVisualSequence": {
            **camera["primaryVisualSequence"],
            "id": _id(f"{root.name}:intro-sequence"),
            "slots": [
                {
                    **camera["primaryVisualSequence"]["slots"][0],
                    "id": _id(f"{root.name}:intro-slot"),
                }
            ],
        },
    }
    camera["orderKey"] += "1"
    blocks = document["activeDraft"]["blocks"]
    blocks.insert(blocks.index(camera), intro_row)
    word = camera["tokens"][0]
    document["introOutro"] = [
        {
            "id": _id(f"{root.name}:intro"),
            "kind": "intro",
            "rowId": intro_row["id"],
            "version": pin,
            "placement": PLACEMENT,
            "picture": {
                "mediaReferenceId": picture_id,
                "artifactId": picture_id,
                "artifactVersion": 1,
                "contentHash": f"sha256:{sha256(picture)}",
                "projectRelativeLocator": locator,
                "width": 1280,
                "height": 720,
                "provenance": {
                    "origin": "local_import",
                    "originalFilename": "picture" + picture.suffix,
                },
            },
        },
        {
            "id": _id(f"{root.name}:outro"),
            "kind": "outro",
            "rowId": ending["id"],
            "version": pin,
            "musicStart": {
                "blockId": camera["id"],
                "tokenId": word["id"],
                "quotedWord": word["value"],
                "wordsBefore": 0,
                "followingTokenIds": [],
                "nextBlockId": None,
            },
        },
    ]
    document["rowTransitions"] = [
        {
            "id": _id(f"{root.name}:swish"),
            "fromRowId": intro_row["id"],
            "toRowId": camera["id"],
            "effect": "Swish",
            "settings": {"durationFrames": 16, "alignment": "center"},
            "state": "active",
        }
    ]
    _refresh_bindings(document, deps)
    _write(inputs / "script-document.json", document)
    _write(inputs / "compiler-dependencies.json", deps)
    _write(inputs / "media-paths.json", paths)


def verify_reopened(root: Path, app: Path, quote_background: str | None = None) -> None:
    build = root / "built"
    saved = json.loads((build / "row-timeline-map.json").read_bytes())
    attestation = build / "v2-attestation.json"
    package = load_verified_package_v2(attestation, sha256(attestation))
    plans = package.manifest.get("transitions", [])
    with exclusive_resolve_build():
        resolve = _external_resolve(app)
        manager, timeline, project_uid, timeline_uid = _current_readback_target(
            resolve,
            project_name=saved["projectName"],
            timeline_name=saved["timelineName"],
            project_uid=saved["resolveProjectId"],
            timeline_uid=saved["timelineId"],
        )
        observe_current_timeline_v2(
            resolve,
            package.view,
            project_name=saved["projectName"],
            timeline_name=saved["timelineName"],
            project_uid=project_uid,
            timeline_uid=timeline_uid,
            transition_plans=plans,
        )
        if quote_background:
            (quote,) = graphic_background_native.enabled_graphics(package.view)
            start, end = graphic_background_native._bounds(quote)
            overlaps = [
                plan
                for plan in plans
                if plan["disposition"] == "apply"
                and plan["startFrame"] < end
                and start < plan["endFrame"]
            ]
            placement = graphic_background_native.observed_plan(package.view, timeline)
            assert not overlaps and placement is not None
            copies = graphic_background_native.verify(placement, package.view, timeline)
            (segment,) = placement.segments
            (uid,) = copies
            copy = next(
                item
                for item in timeline.GetItemListInTrack("video", placement.lane)
                if item.GetUniqueId() == uid
            )
            original = graphic_background_native._item(
                package.view, timeline, segment.picture
            )
            for key in ("Pan", "Tilt", "ZoomX", "ZoomY", "RotationAngle", "Scaling"):
                assert copy.GetProperty(key) == original.GetProperty(key)
            comp = copy.GetFusionCompByIndex(1)
            frame = comp.GetAttrs()["COMPN_RenderStart"] + 17
            blur = comp.FindTool("VERABackgroundBlur").GetInput("XBlurSize", frame)
            gain = comp.FindTool("VERABackgroundDarken").GetInput("Gain", frame)
            assert abs(blur - 16.2) < 0.01 and abs(gain - 0.6) < 0.01
            print(f"Linked quote background {start} to {end}, blur {blur}, gain {gain}")
        for kind in ("video", "audio"):
            for track in range(1, timeline.GetTrackCount(kind) + 1):
                for item in timeline.GetItemListInTrack(kind, track):
                    line = f"{kind} {track}: {item.GetStart()} to {item.GetEnd()} "
                    if kind == "video" and item.GetType() == "transition":
                        tool = item.GetFusionCompByIndex(1).FindTool(SWISH_TOOL)
                        blur = [tool.GetInput(name) for name in SWISH_BLUR]
                        print(line + f"{item.GetName()} {blur}")
                        continue
                    source = item.GetSourceStartFrame(), item.GetSourceEndFrame()
                    sound = (
                        (item.GetProperties()["AudioVolume"], item.GetFades())
                        if kind == "audio"
                        else ""
                    )
                    print(line + f"source {source} {sound}")
        _assert_readback_target(manager, project_uid, timeline_uid)


def add_quote_background(root: Path, scenario: str) -> None:
    inputs = root / "inputs"
    script = inputs / "script-document.json"
    dependencies = inputs / "compiler-dependencies.json"
    document = json.loads(script.read_bytes())
    deps = json.loads(dependencies.read_bytes())
    _, intro, _, video, _ = _rows(document)
    word = video["tokens"][0]
    anchor = {
        "blockId": video["id"],
        "tokenId": word["id"],
        "quotedWord": word["value"],
        "anchorVersion": video["version"],
        "affinity": "before",
    }
    video["overlayEvents"].append(
        {
            "id": _id(f"{root.name}:quote"),
            "version": 1,
            "payload": {
                "kind": "visual",
                "payloadId": _id(f"{root.name}:quote-payload"),
                "pictureKind": "graphic",
                "source": {
                    "kind": "graphic_revision",
                    "graphicId": _id("synthetic-quote"),
                    "revisionId": _id("synthetic-quote:rev"),
                },
                "sourceUsage": None,
                "audioPolicy": "mute",
                "framingPolicy": "contain",
            },
            "timing": {
                "kind": "timed",
                "start": {"kind": "word", "anchor": anchor},
                "durationMs": 1500,
            },
            "quoteBox": {
                "researchQuoteId": _id(f"{root.name}:quotation"),
                "displayText": "A generated sample quote.",
                "speakerName": "Test speaker",
                "speakerTitle": "Test title",
                "citationText": "Generated fixture",
                "italicSpan": None,
                "templateRevision": QUOTE_BOX_TEMPLATE_REVISION,
                "backgroundPayloadId": video["primaryVisualSequence"]["slots"][0][
                    "payload"
                ]["payloadId"],
            },
            "backgroundEffect": {"enabled": True, "blur": 0.015, "darken": 0.4},
        }
    )
    if scenario == "outro-only":
        document["activeDraft"]["blocks"].remove(intro)
        document["introOutro"] = [
            item for item in document["introOutro"] if item["kind"] == "outro"
        ]
        document["rowTransitions"] = []
    _refresh_bindings(document, deps)
    _write(script, document)
    _write(dependencies, deps)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help=f"unused directory in {SCRATCH}")
    parser.add_argument(
        "--show", type=Path, help="a private asset folder already set up"
    )
    parser.add_argument("--picture", type=Path, help="a picture for the bubble")
    parser.add_argument("--quote-background", choices=("away", "outro-only"))
    route = parser.add_mutually_exclusive_group(required=True)
    route.add_argument("--prepare-only", action="store_true")
    route.add_argument("--resolve-app", type=Path)
    args = parser.parse_args()
    root = args.directory.resolve()
    if root.parent != SCRATCH.resolve() or root.exists():
        parser.error(f"choose an unused child directory of {SCRATCH}")
    if args.quote_background and (args.show or args.picture):
        parser.error("the quote background replay uses synthetic assets")
    root.mkdir(parents=True)
    tempfile.tempdir = str(root)
    prepare(root, wipes=False, customize=customize)
    assets = args.show.resolve(strict=True) if args.show else make_show(root)
    add_intro_outro(root, assets, args.picture)
    if args.quote_background:
        add_quote_background(root, args.quote_background)
    prepared = prepare_project(
        root / "inputs/script-document.json",
        root / "inputs",
        root,
        acquire=lambda _snapshot: None,
        narration=lambda *_: None,
        show_files=root / "host",
    )
    if args.prepare_only:
        return
    app = args.resolve_app.resolve(strict=True)
    options = {
        "--script": prepared / "script.json",
        "--inputs": prepared,
        "--output": root / "built",
        "--package-cache": root / "package-cache",
        "--resolve-app": app,
    }
    subprocess.run(
        [sys.executable, "-m", "vera_timeline_agent.build_timeline_cli"]
        + [str(part) for option in options.items() for part in option],
        check=True,
        cwd=ROOT,
        env={**os.environ, "TMPDIR": str(root)},
    )
    verify_reopened(root, app, args.quote_background)
    print("Intro and Outro match after reopen. The disposable project is still open.")


if __name__ == "__main__":
    main()
