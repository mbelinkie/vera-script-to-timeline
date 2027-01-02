"""Generate a disposable two-clip 24 fps transition package; never opens Resolve."""

from __future__ import annotations

import argparse
import copy
import json
import subprocess
import uuid
from pathlib import Path

from issue600_native_prepare import (
    RATE,
    TEMPLATE,
    _id,
    _refresh_document_binding,
    _write,
)
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.media_preparation import (
    MediaTools,
    PreparationAuthorization,
    _prepare_media,
    inspect_media,
    wire,
)
from vera_timeline_agent.narration.models import identity_hash
from vera_timeline_agent.v2_package import _compiler_hash, build_v2_package


def prepare(root: Path, effect: str, sound: str) -> Path:
    root = root.absolute()
    root.mkdir()
    media, inputs = root / "media", root / "inputs"
    media.mkdir()
    inputs.mkdir()
    tools = MediaTools()
    run_id = uuid.uuid4().hex
    auth = PreparationAuthorization(
        reference=f"issue2572-generated-{run_id}",
        read_roots=(media,),
        write_root=root / "preparation",
        tool_hash=identity_hash(tools.fingerprint()),
    )
    template = json.loads(TEMPLATE.read_bytes())
    document = copy.deepcopy(template["document"])
    deps = copy.deepcopy(template["dependencies"])
    document.update(
        id=_id(run_id + ":doc"),
        projectId=_id(run_id + ":project"),
        title=f"Issue 2572 disposable {effect} {sound} {run_id[:8]}",
    )
    deps["build"] = {
        **deps["build"],
        **{
            key: _id(run_id + ":" + key)
            for key in ("buildId", "manifestId", "reportId")
        },
    }
    deps["timeline"].update(frameRate=wire(RATE), durationFrames=144)
    blocks, occurrences, originals = [], [], {}
    for index, (side, color, frequency) in enumerate(
        (("outgoing", "red", 440), ("incoming", "blue", 550))
    ):
        path = media / f"{side}.mov"
        # One second of lead/tail at deliberately different tones, three
        # seconds of body. The borrowed picture handles must not play these.
        expression = f"0.2*sin(2*PI*if(lt(t,1),900,if(lt(t,4),{frequency},1200))*t)"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-n",
                "-f",
                "lavfi",
                "-i",
                f"color={color}:s=320x180:r=24:d=5",
                "-f",
                "lavfi",
                "-i",
                f"aevalsrc='{expression}':s=48000:d=5",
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
                "-c:a",
                "pcm_s24le",
                str(path),
            ],
            check=True,
            timeout=120,
        )
        facts = inspect_media(
            path, video_stream_index=0, audio_stream_index=1, tools=tools
        )
        assert facts.rate == RATE and len(facts.video_frames) == 120
        assert facts.audio_origin is not None and facts.audio_hash is not None
        block = copy.deepcopy(template["document"]["activeDraft"]["blocks"][0])
        occurrence = copy.deepcopy(template["dependencies"]["occurrenceResolutions"][0])
        block_id, payload_id, ref = (
            _id(run_id + ":" + side + ":" + kind)
            for kind in ("block", "payload", "reference")
        )
        block.update(id=block_id, orderKey=f"a{index}")
        block["payload"].update(
            payloadId=payload_id,
            source={"kind": "media_reference", "mediaReferenceId": ref},
            audioPolicy="full" if sound in (side, "both") else "mute",
        )
        block["visualOnlyTiming"]["selectedSourceRange"] = {
            "startFrame": 24,
            "durationFrames": 72,
        }
        occurrence.update(
            payloadId=payload_id,
            owner={"kind": "visual_only_block", "blockId": block_id},
            mediaReferenceId=ref,
            sourceSnapshot={
                "system": "local_import",
                "snapshotId": _id(ref + ":snapshot"),
                "version": 1,
                "packageId": _id(ref + ":package"),
                "contentHash": facts.content_hash,
                "probeHash": facts.probe_hash,
            },
            logicalSourceBounds={
                "startFrame": 0,
                "endFrame": 120,
                "frameRate": wire(RATE),
            },
            sourceFrameMap={
                "packageFrameZeroLogicalFrame": 0,
                "packageVideoPtsOrigin": wire(facts.pts_origin),
                "loggedTimeAtPackageFrameZero": wire(facts.pts_origin),
                "decodedPackageFrameRate": wire(RATE),
                "decodedPackageFrameCount": 120,
                "packageVideoTimeBase": wire(facts.time_base),
                "sourceAudioStreamMappings": [
                    {
                        "streamIndex": 1,
                        "sampleRate": 48000,
                        "packagePtsOrigin": wire(facts.audio_origin),
                        "loggedTimeAtPackageOrigin": wire(facts.audio_origin),
                        "audioHash": facts.audio_hash,
                        "probeHash": facts.probe_hash,
                    }
                ],
                "descriptorHash": facts.probe_hash,
                "probeHash": facts.probe_hash,
            },
            occurrenceSourceInFrame=24,
            selectedSourceRange={"startFrame": 24, "endFrame": 96},
            preparedMediaRequirementKey=None,
        )
        blocks.append(block)
        occurrences.append(occurrence)
        originals[ref] = path
    document["activeDraft"]["blocks"] = blocks
    settings = {
        "durationFrames": 16 if effect == "Swish" else 24,
        "alignment": "center",
    }
    if effect == "Edge Wipe":
        settings["angle"] = 180
    document["rowTransitions"] = [
        {
            "id": _id(run_id + ":transition"),
            "fromRowId": blocks[0]["id"],
            "toRowId": blocks[1]["id"],
            "state": "active",
            "effect": effect,
            "settings": settings,
        }
    ]
    deps["occurrenceResolutions"], deps["preparedMedia"] = occurrences, []
    _refresh_document_binding(document, deps)
    script, dependency = (
        inputs / "script-document.json",
        inputs / "compiler-dependencies.json",
    )
    _write(script, document)
    _write(dependency, deps)
    needs = invoke_bridge("needs", script, dependency).needs
    prepared = {}
    for request in needs["requirements"]:
        occurrence = next(
            o for o in occurrences if o["payloadId"] == request["payloadId"]
        )
        result = _prepare_media(
            originals[occurrence["mediaReferenceId"]],
            occurrence,
            request["requestedRange"],
            wire(RATE),
            authorization=auth,
            video_stream_index=0,
            audio_stream_index=1,
            tools=tools,
            qualification_run=True,
        )
        key = result.binding["requirementKey"]
        occurrence["preparedMediaRequirementKey"] = key
        deps["preparedMedia"].append(result.binding)
        prepared[key] = result
    _write(dependency, deps)
    compiled = invoke_bridge("compile", script, dependency).result
    if not compiled.get("ok"):
        raise ValueError(f"fixture compilation refused: {compiled}")
    manifest, report = inputs / "manifest.json", inputs / "report.json"
    _write(manifest, compiled["manifest"])
    _write(report, compiled["report"])
    paths, prep_paths = {}, {}
    for source in compiled["manifest"]["sources"]:
        key = source.get("preparationRequirementKey")
        if key:
            result = prepared[key]
            paths[f"source:{source['id']}"] = result.video_path
            paths[f"original:{source['id']}"] = originals[source["mediaReferenceId"]]
            prep_paths[key] = result.receipt_path
    for event in compiled["manifest"]["events"]:
        if event["kind"] == "source_audio":
            result = next(
                p
                for p in prepared.values()
                if _compiler_hash(p.binding) == event["preparationBindingHash"]
            )
            assert result.audio_path is not None
            paths[f"event:{event['eventId']}"] = result.audio_path
    _write(inputs / "media-paths.json", {k: str(v) for k, v in paths.items()})
    _write(
        inputs / "preparation-paths.json", {k: str(v) for k, v in prep_paths.items()}
    )
    return build_v2_package(
        manifest,
        report,
        script,
        dependency,
        root / "package",
        media_paths=paths,
        preparation_paths=prep_paths,
    ).project_root


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument(
        "--effect", choices=("Cross Dissolve", "Edge Wipe", "Swish"), required=True
    )
    parser.add_argument(
        "--sound", choices=("outgoing", "incoming", "both"), required=True
    )
    args = parser.parse_args()
    print(prepare(args.root, args.effect, args.sound))
