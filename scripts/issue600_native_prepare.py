"""Prepare generated letterbox/pillarbox clips for the normal v2 Studio build.

This is an offline fixture builder. It never imports Resolve or performs a
native operation. The resulting inputs are consumed by build_timeline_cli.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import subprocess
import uuid
from fractions import Fraction
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.media_preparation import (
    MediaPreparationError,
    MediaTools,
    PreparationAuthorization,
    inspect_media,
    prepare_media,
    wire,
)
from vera_timeline_agent.narration.models import canonical_json_bytes, identity_hash
from vera_timeline_agent.native_image_motion import DEFAULT_IMAGE_MOTION
from vera_timeline_agent.prep_media_inputs import prepare_still_media
from vera_timeline_agent.v2_package import _compiler_hash

ROOT = Path(__file__).resolve().parents[1]
NODE_BIN = (
    "/Users/matthewbelinkie/.local/share/vera/toolchains/node-v24.19.0-darwin-x64/bin"
)
TEMPLATE = ROOT / (
    "tests/data/authoring_v2/issue_173/compiler/selected-clip-ntsc.input.golden.json"
)
RATE = Fraction(24, 1)
FRAME_COUNT = 72
CLIPS = {
    "letterbox": "testsrc2=size=320x140:rate=24:duration=3,pad=320:180:0:20:black",
    "pillarbox": "testsrc2=size=272x180:rate=24:duration=3,pad=320:180:24:0:black",
}
CONTROLS = {
    "near-black": "color=c=0x101010:s=320x180:r=24:d=3",
    "changing": (
        "testsrc2=size=320x140:rate=24:duration=1.5,pad=320:180:0:20:black[a];"
        "testsrc2=size=320x180:rate=24:duration=1.5[b];[a][b]concat=n=2:v=1:a=0"
    ),
    "ambiguous": (
        "color=c=0x080808:s=320x180:r=24:d=3,"
        "drawbox=x=120:y=60:w=80:h=60:color=white:t=fill"
    ),
    "override": CLIPS["letterbox"],
}
EXTRA_CLIPS = {
    "uneven-letterbox": "testsrc2=s=320x140:r=24:d=3,pad=320:180:0:8:black",
    "uneven-pillarbox": "testsrc2=s=272x180:r=24:d=3,pad=320:180:10:0:black",
    "four-by-three": "testsrc2=s=320x180:r=24:d=3,pad=320:240:0:30:black",
}
ACTIVE_RECTS = {
    "letterbox": (0, 20, 320, 140),
    "pillarbox": (24, 0, 272, 180),
    "uneven-letterbox": (0, 8, 320, 140),
    "uneven-pillarbox": (10, 0, 272, 180),
    "four-by-three": (0, 30, 320, 180),
    "still-default": (0, 100, 1600, 700),
    "still-override": (0, 100, 1600, 700),
    "still-authored-motion": (0, 100, 1600, 700),
}
Json = dict[str, Any]


def _id(label: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"vera:issue600-native:{label}"))


def _write(path: Path, value: object) -> None:
    path.write_bytes(canonical_json_bytes(value))


def _refresh_document_binding(document: Json, dependencies: Json) -> None:
    document["liveContentHash"] = _compiler_hash(
        {key: value for key, value in document.items() if key != "liveContentHash"}
    )
    text_hash = "sha256:" + hashlib.sha256(b"").hexdigest()
    dependencies["document"].update(
        {
            "documentId": document["id"],
            "projectId": document["projectId"],
            "liveHeadSequence": document["liveHeadSequence"],
            "contentHash": document["liveContentHash"],
            "textHash": text_hash,
            "settingsHash": dependencies["authoringDefaults"]["settingsHash"],
        }
    )


def _generate_clip(path: Path, graph: str, rate: Fraction = RATE) -> None:
    if rate != RATE:
        graph = graph.replace(":rate=24:", f":rate={rate}:").replace(
            ":r=24:", f":r={rate}:"
        )
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-n",
            "-f",
            "lavfi",
            "-i",
            graph,
            "-frames:v",
            str(FRAME_COUNT),
            "-an",
            "-c:v",
            "libx264",
            "-threads",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-color_range",
            "tv",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-x264-params",
            "colorprim=bt709:transfer=bt709:colormatrix=bt709",
            "-r",
            str(rate),
            "-movflags",
            "+faststart",
            str(path),
        ],
        check=True,
        capture_output=True,
        timeout=120,
    )


def prepare(
    root: Path,
    *,
    hide_encoded_bars: bool = False,
    controls: bool = False,
    framing_matrix: str | None = None,
    rate: Fraction = RATE,
) -> Path:
    if root.exists() or root.is_symlink():
        raise ValueError("choose a new, unused fixture directory")
    root = root.absolute()
    media = root / "media"
    inputs = root / "inputs"
    media.mkdir(parents=True)
    inputs.mkdir()

    tools = MediaTools()
    tool_hash = identity_hash(tools.fingerprint())
    authorization = PreparationAuthorization(
        reference=f"issue600-generated-{uuid.uuid4().hex[:12]}",
        read_roots=(media,),
        write_root=root / "preparation",
        tool_hash=tool_hash,
    )
    original_paths: dict[str, Path] = {}
    inspections = {}
    clips = {**CLIPS, **CONTROLS} if controls else CLIPS
    if framing_matrix == "direct":
        clips = {**clips, **EXTRA_CLIPS}
    for name, graph in clips.items():
        path = media / f"issue600-{name}.mp4"
        _generate_clip(path, graph, rate)
        inspection = inspect_media(
            path, video_stream_index=0, audio_stream_index=None, tools=tools
        )
        if (
            inspection.rate != rate
            or len(inspection.video_frames) != FRAME_COUNT
            or inspection.video["width"] != 320
            or inspection.video["height"] != (240 if name == "four-by-three" else 180)
            or inspection.audio is not None
        ):
            raise ValueError(f"generated {name} fixture failed media inspection")
        original_paths[name] = path
        inspections[name] = inspection

    still_probes = {}
    if framing_matrix == "mixed":
        image = Image.new("RGB", (1600, 900))
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 100, 1599, 799), fill="#b6cedb")
        draw.rectangle((980, 450, 1500, 750), fill="#417397")
        for name, color in (
            ("still-default", "#d06436"),
            ("still-override", "#bb5529"),
            ("still-authored-motion", "#a74020"),
        ):
            draw.rectangle((100, 150, 520, 430), fill=color)
            path = media / f"issue635-{name}.png"
            image.save(path)
            original_paths[name] = path
            still_probes[name] = {
                "kind": "image",
                "demuxer": "image2pipe",
                "codec": "png",
                "width": image.width,
                "height": image.height,
                "frames": 1,
            }

    source_template = json.loads(TEMPLATE.read_bytes())
    document = copy.deepcopy(source_template["document"])
    dependencies = copy.deepcopy(source_template["dependencies"])
    if hide_encoded_bars:
        dependencies["authoringDefaults"]["hideEncodedBars"] = True
    dependencies["authoringDefaults"]["visualOnlyStillDurationMs"] = round(
        FRAME_COUNT * 1000 / rate
    )
    run_id = uuid.uuid4().hex[:12]
    document.update(
        id=_id(f"document:{run_id}"),
        projectId=_id(f"project:{run_id}"),
        title=f"Issue {635 if framing_matrix else 600} generated bars {run_id}",
    )
    dependencies["build"] = {
        "buildId": _id(f"build:{run_id}"),
        "manifestId": _id(f"manifest:{run_id}"),
        "reportId": _id(f"report:{run_id}"),
        "buildClass": "preview",
    }
    dependencies["timeline"].update(
        frameRate=wire(rate), durationFrames=FRAME_COUNT * len(original_paths)
    )
    blocks = []
    occurrence_templates = []
    for index, name in enumerate(original_paths):
        block = copy.deepcopy(source_template["document"]["activeDraft"]["blocks"][0])
        block_id = _id(f"block:{run_id}:{name}")
        payload_id = _id(f"payload:{run_id}:{name}")
        reference_id = _id(f"reference:{run_id}:{name}")
        block.update(id=block_id, orderKey=f"a{index}")
        block["payload"].update(
            payloadId=payload_id,
            audioPolicy="mute",
            source={"kind": "media_reference", "mediaReferenceId": reference_id},
        )
        block["payload"].pop("framingPolicy", None)
        if name in {"override", "still-override"}:
            block["payload"]["framingPolicy"] = "contain"
        probe = still_probes.get(name)
        if probe is None:
            block["visualOnlyTiming"]["selectedSourceRange"] = {
                "startFrame": 0,
                "durationFrames": FRAME_COUNT,
            }
            original = inspections[name]
            source_hash, probe_hash = original.content_hash, original.probe_hash
            origin, time_base = original.pts_origin, original.time_base
            frame_count = FRAME_COUNT
        else:
            block["payload"]["pictureKind"] = "image"
            block["visualOnlyTiming"].pop("selectedSourceRange")
            if name == "still-override":
                block["payload"]["imageMotion"] = {"mode": "none"}
            elif name == "still-authored-motion":
                block["payload"]["imageMotion"] = DEFAULT_IMAGE_MOTION
            source_hash = (
                "sha256:"
                + hashlib.sha256(original_paths[name].read_bytes()).hexdigest()
            )
            probe_hash = identity_hash(probe)
            origin, time_base = Fraction(0), 1 / rate
            frame_count = 1
        snapshot = {
            "system": "local_import",
            "snapshotId": _id(f"snapshot:{run_id}:{name}"),
            "version": 1,
            "packageId": _id(f"package:{run_id}:{name}"),
            "contentHash": source_hash,
            "probeHash": probe_hash,
        }
        occurrence = copy.deepcopy(
            source_template["dependencies"]["occurrenceResolutions"][0]
        )
        occurrence.update(
            payloadId=payload_id,
            owner={"kind": "visual_only_block", "blockId": block_id},
            mediaReferenceId=reference_id,
            sourceSnapshot=snapshot,
            logicalSourceBounds={
                "startFrame": 0,
                "endFrame": frame_count,
                "frameRate": wire(rate),
            },
            sourceFrameMap={
                "packageFrameZeroLogicalFrame": 0,
                "packageVideoPtsOrigin": wire(origin),
                "loggedTimeAtPackageFrameZero": wire(origin),
                "decodedPackageFrameRate": wire(rate),
                "decodedPackageFrameCount": frame_count,
                "packageVideoTimeBase": wire(time_base),
                "sourceAudioStreamMappings": [],
                "descriptorHash": (
                    probe_hash
                    if probe is None
                    else identity_hash({"snapshot": snapshot, "probe": probe})
                ),
                "probeHash": probe_hash,
            },
            occurrenceSourceInFrame=0,
            selectedSourceRange=(
                {"startFrame": 0, "endFrame": FRAME_COUNT} if probe is None else None
            ),
            preparedMediaRequirementKey=None,
        )
        occurrence_templates.append((name, occurrence))
        blocks.append(block)

    document["activeDraft"]["blocks"] = blocks
    dependencies["occurrenceResolutions"] = [item for _, item in occurrence_templates]
    dependencies["preparedMedia"] = []
    _refresh_document_binding(document, dependencies)
    script_path = inputs / "script-document.json"
    dependencies_path = inputs / "compiler-dependencies.json"
    needs_dependencies_path = inputs / "unprepared-compiler-dependencies.json"
    _write(script_path, document)
    _write(needs_dependencies_path, dependencies)
    needs = invoke_bridge("needs", script_path, needs_dependencies_path).needs

    prepared: dict[str, Any] = {}
    for request in needs["requirements"]:
        name, occurrence = next(
            (name, item)
            for name, item in occurrence_templates
            if item["payloadId"] == request["payloadId"]
        )
        if name in still_probes:
            result = prepare_still_media(
                original_paths[name],
                occurrence,
                request["requestedRange"],
                wire(rate),
                authorization=authorization,
                tools=tools,
            )
        else:
            result = prepare_media(
                original_paths[name],
                occurrence,
                request["requestedRange"],
                wire(rate),
                authorization=authorization,
                video_stream_index=0,
                audio_stream_index=None,
                tools=tools,
            )
        occurrence["preparedMediaRequirementKey"] = result.binding["requirementKey"]
        dependencies["preparedMedia"].append(result.binding)
        prepared[result.binding["requirementKey"]] = result

    _refresh_document_binding(document, dependencies)
    _write(script_path, document)
    _write(dependencies_path, dependencies)
    compiled = invoke_bridge("compile", script_path, dependencies_path).result
    if not compiled.get("ok"):
        raise ValueError(f"generated v2 build inputs did not compile: {compiled}")

    media_paths: dict[str, str] = {}
    preparation_paths: dict[str, str] = {}
    for source in compiled["manifest"]["sources"]:
        key = source.get("preparationRequirementKey")
        if key:
            result = prepared[key]
            media_paths[f"source:{source['id']}"] = str(result.video_path)
            media_paths[f"original:{source['id']}"] = str(
                original_paths[
                    next(
                        name
                        for name, occurrence in occurrence_templates
                        if occurrence["mediaReferenceId"] == source["mediaReferenceId"]
                    )
                ]
            )
            preparation_paths[key] = str(result.receipt_path)
    _write(inputs / "media-paths.json", media_paths)
    _write(inputs / "preparation-paths.json", preparation_paths)
    _write(inputs / "expected-manifest.json", compiled["manifest"])
    _write(
        root / "fixture.json",
        {
            "schemaVersion": "issue600-normal-build-fixture/v1",
            "projectTitle": document["title"],
            "timeline": {"width": 1920, "height": 1080, "frameRate": wire(rate)},
            "clips": [
                {
                    "name": name,
                    "path": str(original_paths[name]),
                    "sha256": occurrence["sourceSnapshot"]["contentHash"],
                    "usedFrames": FRAME_COUNT,
                    "expectedActiveRect": (
                        dict(
                            zip(
                                ("x", "y", "width", "height"),
                                ACTIVE_RECTS[name],
                                strict=True,
                            )
                        )
                        if name in ACTIVE_RECTS
                        else None
                    ),
                }
                for name, occurrence in occurrence_templates
            ],
            "normalBuildCommand": (
                f'PATH="{NODE_BIN}:$PATH" ctx-wire run uv run --frozen python -m '
                f"vera_timeline_agent.build_timeline_cli --script {script_path} "
                f"--inputs {inputs} --output {root / 'built'}"
            ),
        },
    )
    return root


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="new disposable fixture directory")
    parser.add_argument("--hide-encoded-bars", action="store_true")
    parser.add_argument("--controls", action="store_true")
    parser.add_argument("--framing-matrix", choices=("direct", "mixed"))
    parser.add_argument("--frame-rate", choices=("24", "24000/1001"), default="24")
    args = parser.parse_args()
    try:
        root = prepare(
            args.root,
            hide_encoded_bars=args.hide_encoded_bars,
            controls=args.controls,
            framing_matrix=args.framing_matrix,
            rate=Fraction(args.frame_rate),
        )
    except (
        MediaPreparationError,
        OSError,
        ValueError,
        subprocess.SubprocessError,
    ) as error:
        parser.error(f"fixture preparation failed: {error}")
    print(f"Prepared offline Studio build fixture at {root}")
    print(
        f'Run: PATH="{NODE_BIN}:$PATH" ctx-wire run '
        "uv run --frozen python -m vera_timeline_agent.build_timeline_cli "
        f"--script {root / 'inputs/script-document.json'} "
        f"--inputs {root / 'inputs'} --output {root / 'built'}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
