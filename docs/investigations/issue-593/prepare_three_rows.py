"""Prepare synthetic rows (#593) and compile each script variant offline.

Reuses #327's recipe with a list of rows per variant, so that two rows can
change length independently and one update can choose only one of them.
Usage, from the repository root with PYTHONPATH set to that root:
uv run --frozen python docs/investigations/issue-593/prepare_three_rows.py <new-folder>
Add ``--rows-in-place`` for the changed, added, removed and moved rows
that ``README.md`` checks.
"""

import argparse
import copy
import json
import subprocess
import uuid
from pathlib import Path
from typing import Any

from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.media_preparation import (
    MediaTools,
    PreparationAuthorization,
    inspect_media,
    prepare_media,
    wire,
)
from vera_timeline_agent.narration.models import identity_hash

from scripts.issue326_prepare_music_probe import (
    INPUT_TEMPLATE,
    _refresh_bindings,
    _row_audio,
    _write_pcm_wav,
)

RATE = {"numerator": 24, "denominator": 1}
SOURCE_IN = 24
# variant -> rows of (row label, picture, frames)
Rows = tuple[tuple[str, str, int], ...]
VARIANTS: dict[str, Rows] = {
    "original": (("A", "A", 48), ("B", "B", 48), ("C", "C", 48)),
    "change": (("A", "A", 72), ("B", "B", 48), ("C", "C", 24)),
}
_A, _B, _C, _D, _E = ((name, name, 48) for name in "ABCDE")
ROWS_IN_PLACE: dict[str, Rows] = {
    "original": (_A, _B, _C, _D, _E),
    "longer": (("A", "A", 72), _B, _C, _D, _E),
    "shorter": (("A", "A", 24), _B, _C, _D, _E),
    "added": (_A, ("F", "F", 24), _B, _C, _D, _E),
    "removed": (_A, _C, _D, _E),
    "moved": (_A, _D, _E, _B, _C),
    "mixed": (("A", "A", 72), ("F", "F", 24), _C, _E, _D),
}
# A heading before a row, by the row's label.
HEADINGS = {"A": "Opening", "C": "Middle"}


def uid(run: str, label: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"vera:327:{run}:{label}"))


def write(path: Path, value: object) -> None:
    with path.open("x") as output:
        json.dump(value, output, indent=2, default=str)


def prepare(
    root: Path,
    variants: dict[str, Rows] = VARIANTS,
    headings: dict[str, str] | None = None,
) -> None:
    root.mkdir()
    media = root / "media"
    media.mkdir()
    run = f"VERA-327-{uuid.uuid4().hex[:8]}"
    tools = MediaTools()
    authorization = PreparationAuthorization(
        reference=run,
        read_roots=(media,),
        write_root=root / "preparation",
        tool_hash=identity_hash(tools.fingerprint()),
    )
    descriptors = {}
    used = sorted({name for rows in variants.values() for _, name, _ in rows})
    for name, hue in ((n, 53 * index) for index, n in enumerate([*used, "Spare"])):
        picture = media / f"{name}.mp4"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=24",
                "-vf",
                f"hue=h={hue}",
                "-frames:v",
                "24" if name == "Spare" else "192",
                "-c:v",
                "libx264",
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
                "-threads",
                "2",
                str(picture),
            ],
            check=True,
            timeout=60,
        )
        if name == "Spare":
            continue
        probe = inspect_media(
            picture, video_stream_index=0, audio_stream_index=None, tools=tools
        )
        descriptors[name] = {
            "mediaReferenceId": uid(run, f"media-{name}"),
            "sourceSnapshot": {
                "system": "local_import",
                "snapshotId": uid(run, f"snapshot-{name}"),
                "version": 1,
                "packageId": uid(run, f"package-{name}"),
                "contentHash": probe.content_hash,
                "probeHash": probe.probe_hash,
            },
            "logicalSourceBounds": {
                "startFrame": 0,
                "endFrame": 192,
                "frameRate": RATE,
            },
            "sourceFrameMap": {
                "packageFrameZeroLogicalFrame": 0,
                "packageVideoPtsOrigin": wire(probe.pts_origin),
                "loggedTimeAtPackageFrameZero": wire(probe.pts_origin),
                "decodedPackageFrameRate": RATE,
                "decodedPackageFrameCount": 192,
                "packageVideoTimeBase": wire(probe.time_base),
                "sourceAudioStreamMappings": [],
                "descriptorHash": probe.probe_hash,
                "probeHash": probe.probe_hash,
            },
            "occurrenceSourceInFrame": SOURCE_IN,
            "selectedSourceRange": None,
            "preparedMediaRequirementKey": None,
        }

    for variant_rows in variants.values():
        for label, _, frames in variant_rows:
            hz = 220 + 110 * used.index(label)
            path = media / f"{label}-{frames}.wav"
            if not path.exists():
                _write_pcm_wav(path, [(hz, frames * 2000)], 0.12)

    template = json.loads(INPUT_TEMPLATE.read_bytes())
    for revision, (variant, variant_rows) in enumerate(variants.items(), start=1):
        inputs = root / variant
        inputs.mkdir()
        document = copy.deepcopy(template["document"])
        document.update(
            id=uid(run, "document"), projectId=uid(run, "project"), title=run
        )
        dependencies = copy.deepcopy(template["dependencies"])
        dependencies["build"] = {
            "buildId": uid(run, f"{variant}-build"),
            "manifestId": uid(run, f"{variant}-manifest"),
            "reportId": uid(run, f"{variant}-report"),
            "buildClass": "preview",
        }
        dependencies["document"]["revision"] = revision
        dependencies["timeline"].update(
            frameRate=RATE,
            durationFrames=sum(frames for _, _, frames in variant_rows),
            width=640,
            height=360,
        )
        dependencies.update(
            narrationTimingMaps=[], occurrenceResolutions=[], preparedMedia=[]
        )
        blocks = document["activeDraft"]["blocks"]
        blocks.clear()
        media_paths: dict[str, Path] = {}
        originals = {}
        for index, (label, name, frames) in enumerate(variant_rows):
            tone = media / f"{label}-{frames}.wav"
            info = _row_audio(run, label, uid(run, f"row-{label}"), label, tone, frames)
            row, timing = info["row"], info["timing"]
            row["orderKey"] = f"a{index}"
            sequence = row["primaryVisualSequence"]
            slot = sequence["slots"][0]
            descriptor = copy.deepcopy(descriptors[name])
            descriptor.update(
                payloadId=slot["payload"]["payloadId"],
                owner={
                    "kind": "primary_slot",
                    "sequenceId": sequence["id"],
                    "slotId": slot["id"],
                },
            )
            slot["payload"].update(
                pictureKind="clip",
                source={
                    "kind": "media_reference",
                    "mediaReferenceId": descriptor["mediaReferenceId"],
                },
                sourceUsage={"sourceInFrame": SOURCE_IN},
            )
            if headings and label in headings:
                blocks.append(
                    {
                        "id": uid(run, f"heading-{label}"),
                        "type": "section",
                        "version": 1,
                        "orderKey": f"a{index}0",
                        "title": headings[label],
                    }
                )
            blocks.append(row)
            dependencies["narrationTimingMaps"].append(timing)
            dependencies["occurrenceResolutions"].append(descriptor)
            media_paths[f"source:{info['assetId']}"] = tone
            originals[descriptor["mediaReferenceId"]] = media / f"{name}.mp4"
        _refresh_bindings(document, dependencies)
        script = inputs / "script-document.json"
        deps = inputs / "compiler-dependencies.json"
        unprepared = inputs / "unprepared.json"
        write(script, document)
        write(unprepared, dependencies)
        needs = invoke_bridge("needs", script, unprepared).needs
        prepared: dict[str, Any] = {}
        for request in needs["requirements"]:
            descriptor = next(
                item
                for item in dependencies["occurrenceResolutions"]
                if item["payloadId"] == request["payloadId"]
            )
            result = prepare_media(
                originals[request["mediaReferenceId"]],
                descriptor,
                request["requestedRange"],
                RATE,
                authorization=authorization,
                video_stream_index=0,
                audio_stream_index=None,
                tools=tools,
            )
            key = result.binding["requirementKey"]
            descriptor["preparedMediaRequirementKey"] = key
            dependencies["preparedMedia"].append(result.binding)
            prepared[key] = result
        write(deps, dependencies)
        compiled = invoke_bridge("compile", script, deps).result
        if not compiled["ok"]:
            raise ValueError(compiled)
        manifest = compiled["manifest"]
        for source in manifest["sources"]:
            if key := source.get("preparationRequirementKey"):
                media_paths[f"source:{source['id']}"] = prepared[key].video_path
                media_paths[f"original:{source['id']}"] = originals[
                    source["mediaReferenceId"]
                ]
        write(inputs / "media-paths.json", media_paths)
        write(
            inputs / "preparation-paths.json",
            {key: item.receipt_path for key, item in prepared.items()},
        )
        write(inputs / "expected-manifest.json", manifest)
        print(f"{variant}: {manifest['timeline']['durationFrames']} frames")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--rows-in-place", action="store_true")
    args = parser.parse_args()
    if args.rows_in_place:
        prepare(args.root.resolve(), ROWS_IN_PLACE, HEADINGS)
    else:
        prepare(args.root.resolve())
