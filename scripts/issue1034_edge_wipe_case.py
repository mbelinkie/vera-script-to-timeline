"""Replay the #1034 Resolve structural case using only generated media."""

from __future__ import annotations

import argparse
import copy
import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from itertools import pairwise
from pathlib import Path
from typing import Any, cast

import issue600_native_prepare
from issue326_prepare_music_probe import (
    SAMPLES_PER_FRAME,
    _refresh_bindings,
    _row_audio,
    _write_pcm_wav,
)
from issue600_native_prepare import (
    RATE,
    ROOT,
    TEMPLATE,
    _generate_clip,
    _id,
    _write,
)
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_timeline_once import (
    _external_resolve,
    exclusive_resolve_build,
)
from vera_timeline_agent.generated.contracts.compiler_dependencies_v2_schema import (
    OccurrenceMediaResolutionV2,
    RationalRate,
)
from vera_timeline_agent.media_preparation import (
    MediaTools,
    PreparationAuthorization,
    _prepare_media,
    inspect_media,
    wire,
)
from vera_timeline_agent.narration.models import identity_hash
from vera_timeline_agent.row_timeline_map import compare_reopened_row_map
from vera_timeline_agent.transition_delivery_v2 import verify_edge_wipe_otio
from vera_timeline_agent.workflow_package import sha256
from vera_timeline_agent.workflow_v2 import (
    _assert_readback_target,
    _current_readback_target,
    load_verified_package_v2,
    observe_current_timeline_v2,
)

Json = dict[str, Any]
DURATION = 72
SOURCE_FRAMES = 120
COLORS = ("red", "blue", "green", "yellow")
SECTION = ROOT / (
    "tests/data/authoring_v2/issue_173/compiler/named-section-markers.input.golden.json"
)


def prepare(
    root: Path,
    *,
    wipes: bool = True,
    customize: Callable[[Path, Json, Json], None] | None = None,
) -> None:
    issue600_native_prepare.FRAME_COUNT = SOURCE_FRAMES
    media = root / "media"
    inputs = root / "inputs"
    media.mkdir(parents=True)
    inputs.mkdir()
    template = json.loads(TEMPLATE.read_bytes())
    document, deps = template["document"], template["dependencies"]
    document.update(
        id=_id(f"{root.name}:doc"),
        projectId=_id(f"{root.name}:project"),
        title=root.name,
    )
    deps["build"] = {
        key: _id(f"{root.name}:{key}") for key in ("buildId", "manifestId", "reportId")
    }
    deps["build"]["buildClass"] = "preview"
    deps["timeline"].update(frameRate=wire(RATE), durationFrames=DURATION * len(COLORS))
    row_template = document["activeDraft"]["blocks"][0]
    source_template = deps["occurrenceResolutions"][0]
    deps.update(occurrenceResolutions=[], preparedMedia=[], narrationTimingMaps=[])
    rows = []
    paths: dict[str, str] = {}
    originals: dict[str, tuple[Path, Json]] = {}
    intents: list[Json] = []
    tools = MediaTools()
    auth = PreparationAuthorization(
        reference=root.name,
        read_roots=(media,),
        write_root=root / "preparation",
        tool_hash=identity_hash(tools.fingerprint()),
    )
    for index, (label, color) in enumerate(zip("ABCD", COLORS, strict=True)):
        audio = media / f"narration-{label}.wav"
        _write_pcm_wav(audio, [(440 + index * 110, DURATION * SAMPLES_PER_FRAME)], 0.12)
        row_id = _id(f"{root.name}:{label}:row")
        narration = _row_audio(root.name, label, row_id, label, audio, DURATION)
        paths[f"source:{narration['assetId']}"] = str(audio)
        deps["narrationTimingMaps"].append(narration["timing"])
        row = narration["row"]
        row["orderKey"] = f"a{index}"
        slot = row["primaryVisualSequence"]["slots"][0]
        payload = copy.deepcopy(row_template["payload"])
        payload_id = _id(f"{root.name}:{label}:picture")
        reference = _id(f"{root.name}:{label}:source")
        source_in = 8 if label == "C" else 24
        payload.update(
            payloadId=payload_id,
            audioPolicy="mute",
            framingPolicy="contain",
            source={"kind": "media_reference", "mediaReferenceId": reference},
            sourceUsage={"sourceInFrame": source_in},
        )
        slot["payload"] = payload
        rows.append(row)
        video = media / f"{label}.mp4"
        _generate_clip(video, f"color=c={color}:s=320x180:r=24:d=5")
        facts = inspect_media(
            video, video_stream_index=0, audio_stream_index=None, tools=tools
        )
        assert (
            facts.rate == RATE
            and len(facts.video_frames) == SOURCE_FRAMES
            and facts.audio is None
        )
        occurrence = copy.deepcopy(source_template)
        occurrence.update(
            payloadId=payload_id,
            owner={
                "kind": "primary_slot",
                "sequenceId": row["primaryVisualSequence"]["id"],
                "slotId": slot["id"],
            },
            mediaReferenceId=reference,
            sourceSnapshot={
                "system": "local_import",
                "snapshotId": _id(f"{root.name}:{label}:snapshot"),
                "version": 1,
                "packageId": _id(f"{root.name}:{label}:package"),
                "contentHash": facts.content_hash,
                "probeHash": facts.probe_hash,
            },
            logicalSourceBounds={
                "startFrame": 0,
                "endFrame": SOURCE_FRAMES,
                "frameRate": wire(RATE),
            },
            sourceFrameMap={
                "packageFrameZeroLogicalFrame": 0,
                "packageVideoPtsOrigin": wire(facts.pts_origin),
                "loggedTimeAtPackageFrameZero": wire(facts.pts_origin),
                "decodedPackageFrameRate": wire(RATE),
                "decodedPackageFrameCount": SOURCE_FRAMES,
                "packageVideoTimeBase": wire(facts.time_base),
                "sourceAudioStreamMappings": [],
                "descriptorHash": facts.probe_hash,
                "probeHash": facts.probe_hash,
            },
            occurrenceSourceInFrame=source_in,
            selectedSourceRange=None,
            preparedMediaRequirementKey=None,
        )
        deps["occurrenceResolutions"].append(occurrence)
        originals[payload_id] = video, occurrence
    for index, (outgoing, incoming) in enumerate(pairwise(rows)):
        intents.append(
            {
                "id": _id(f"{root.name}:pair:{index}"),
                "fromRowId": outgoing["id"],
                "toRowId": incoming["id"],
                "effect": "Edge Wipe",
                "state": "active",
                "settings": {
                    "durationFrames": 24,
                    "alignment": "center",
                    "angle": (90, 180, 180)[index],
                },
            }
        )
    section = json.loads(SECTION.read_bytes())["document"]["activeDraft"]["blocks"][0]
    rows.insert(
        3,
        {
            **section,
            "id": _id(f"{root.name}:section"),
            "title": "Act two",
            "orderKey": "a2z",
        },
    )
    document["activeDraft"]["blocks"] = rows
    document["rowTransitions"] = intents if wipes else []
    if customize:
        customize(root, document, deps)
    _refresh_bindings(document, deps)
    script = inputs / "script-document.json"
    dependencies = inputs / "compiler-dependencies.json"
    _write(script, document)
    _write(dependencies, deps)
    needs = invoke_bridge("needs", script, dependencies).needs
    prepared = {}
    assert needs is not None
    for request in needs["requirements"]:
        video, occurrence = originals[request["payloadId"]]
        result = _prepare_media(
            video,
            cast(OccurrenceMediaResolutionV2, occurrence),
            request["requestedRange"],
            cast(RationalRate, wire(RATE)),
            authorization=auth,
            video_stream_index=0,
            audio_stream_index=None,
            tools=tools,
            # This run qualifies a disposable fixture, never production media.
            qualification_run=True,
        )
        key = result.binding["requirementKey"]
        occurrence["preparedMediaRequirementKey"] = key
        deps["preparedMedia"].append(result.binding)
        prepared[key] = video, result
    _write(dependencies, deps)
    compiled = invoke_bridge("compile", script, dependencies).result
    assert compiled is not None
    receipts = {}
    for source in compiled["manifest"]["sources"]:
        key = source.get("preparationRequirementKey")
        if key:
            video, result = prepared[key]
            paths[f"source:{source['id']}"] = str(result.video_path)
            paths[f"original:{source['id']}"] = str(video)
            receipts[key] = str(result.receipt_path)
    for event in compiled["manifest"]["events"]:
        still = event.get("pictureTreatment", {}).get("reference")
        if event["kind"] == "placeholder" and still:
            paths[f"event:{event['eventId']}"] = str(
                root / still["projectRelativeLocator"]
            )
    _write(inputs / "media-paths.json", paths)
    _write(inputs / "preparation-paths.json", receipts)


def verify_reopened(root: Path, app: Path) -> None:
    build = root / "built"
    saved = json.loads((build / "row-timeline-map.json").read_bytes())
    with exclusive_resolve_build():
        resolve = _external_resolve(app)
        manager, timeline, project_uid, timeline_uid = _current_readback_target(
            resolve,
            project_name=saved["projectName"],
            timeline_name=saved["timelineName"],
            project_uid=saved["resolveProjectId"],
            timeline_uid=saved["timelineId"],
        )
        project = manager.GetCurrentProject()
        assert project.GetTimelineCount() == 1 and not project.IsRenderingInProgress()
        try:
            attestation = build / "v2-attestation.json"
            package = load_verified_package_v2(attestation, sha256(attestation))
            plans = package.manifest["transitions"]
            assert [
                (p["boundaryFrame"], p["angle"], p["disposition"]) for p in plans
            ] == [
                (72, 90, "apply"),
                (144, 180, "cut_insufficient_handles"),
                (216, 180, "apply"),
            ]
            snapshot = observe_current_timeline_v2(
                resolve,
                package.view,
                project_name=saved["projectName"],
                timeline_name=saved["timelineName"],
                project_uid=project_uid,
                timeline_uid=timeline_uid,
                transition_plans=plans,
            )
            assert (
                compare_reopened_row_map(
                    package.manifest,
                    package.view,
                    snapshot["observed"],
                    project_name=saved["projectName"],
                    resolve_project_id=project_uid,
                    timeline_name=saved["timelineName"],
                    timeline_id=timeline_uid,
                    saved_map=saved,
                )
                == "saved-uid-match"
            )

            # The cut control measured stereo tracks and a mono source patch.
            # Compare source bytes and native settings without a playback/render pass.
            assert timeline.GetTrackCount("audio") == 5
            for index in range(1, 6):
                assert timeline.GetTrackSubType("audio", index) == "stereo"
                assert timeline.GetIsTrackEnabled("audio", index)
                if index != 1:
                    assert not timeline.GetItemListInTrack("audio", index)
            narration = sorted(
                timeline.GetItemListInTrack("audio", 1),
                key=lambda item: item.GetStart(),
            )
            for index, (label, item) in enumerate(zip("ABCD", narration, strict=True)):
                assert (item.GetStart(), item.GetEnd(), item.GetDuration()) == (
                    index * DURATION,
                    (index + 1) * DURATION,
                    DURATION,
                )
                assert (item.GetSourceStartFrame(), item.GetSourceEndFrame()) == (0, 71)
                assert item.GetClipEnabled()
                assert json.loads(item.GetSourceAudioChannelMapping()) == {
                    "embedded_audio_channels": 1,
                    "linked_audio": {},
                    "track_mapping": {
                        "1": {"channel_idx": [1], "mute": False, "type": "mono"}
                    },
                }
                settings = item.GetProperties()
                assert settings["AudioVolume"] == settings["AudioPan"] == 0
                assert (
                    settings["AudioPitchCents"] == settings["AudioPitchSemiTones"] == 0
                )
                assert not settings["AudioDialogueLevelerEnabled"]
                assert not settings["AudioVoiceIsolationEnabled"]
                source = Path(item.GetMediaPoolItem().GetClipProperty("File Path"))
                assert source.resolve(strict=True).is_relative_to(build / "package")
                expected = root / "media" / f"narration-{label}.wav"
                assert sha256(source) == sha256(expected)

            evidence = build / "reopened.otio"
            assert timeline.Export(str(evidence), resolve.EXPORT_OTIO)
            verify_edge_wipe_otio(
                json.loads(evidence.read_bytes()),
                [p for p in plans if p["disposition"] == "apply"],
                1,
            )
            _write(build / "reopened-readback.json", snapshot)
        finally:
            _assert_readback_target(manager, project_uid, timeline_uid)
            assert manager.CloseProject(project)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "directory",
        type=Path,
        help="unused directory under ~/.local/share/vera/issue-1034",
    )
    route = parser.add_mutually_exclusive_group(required=True)
    route.add_argument("--prepare-only", action="store_true")
    route.add_argument("--resolve-app", type=Path)
    args = parser.parse_args()
    root = args.directory.resolve()
    scratch = (Path.home() / ".local/share/vera/issue-1034").resolve()
    if root.parent != scratch or root.exists() or args.directory.is_symlink():
        parser.error(
            "choose an unused child directory of ~/.local/share/vera/issue-1034"
        )
    root.mkdir(parents=True)
    tempfile.tempdir = str(root)
    prepare(root)
    if args.prepare_only:
        return
    app = args.resolve_app.resolve(strict=True)
    env = {**os.environ, "TMPDIR": str(root)}
    env.pop("VERA_STT_QA_AUTHORING_TOKEN", None)
    subprocess.run(
        [
            sys.executable,
            "-m",
            "vera_timeline_agent.build_timeline_cli",
            "--script",
            str(root / "inputs/script-document.json"),
            "--inputs",
            str(root / "inputs"),
            "--output",
            str(root / "built"),
            "--package-cache",
            str(root / "package-cache"),
            "--resolve-app",
            str(app),
        ],
        check=True,
        cwd=ROOT,
        env=env,
    )
    verify_reopened(root, app)
    print("Edge Wipe and narration match after reopen. Disposable project closed.")


if __name__ == "__main__":
    main()
