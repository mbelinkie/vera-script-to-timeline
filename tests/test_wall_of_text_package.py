"""Compile, package and verify a synthetic Wall of Text without Resolve."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from issue177_package_fixture import make_package_case
from PIL import Image
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.text_plus_template import validate_text_plus_template
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _compiler_hash,
    verify_v2_package,
)
from vera_timeline_agent.wall_countdown import countdown_digest


@pytest.mark.slow
def test_packages_editable_title_black_carrier_and_verified_countdown(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="source-audio-no", recompile_ready=True)
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    copy = "First paragraph.\n\n" + "More to read. " * 80 + "The end."
    document["activeDraft"]["blocks"].append(
        {
            "type": "visual_only",
            "id": "00000000-0000-4000-8000-000000000810",
            "orderKey": "z0",
            "version": 1,
            "payload": {
                "kind": "visual",
                "payloadId": "00000000-0000-4000-8000-000000000811",
                "pictureKind": "wall_of_text",
                "source": {"kind": "wall_of_text", "text": copy},
                "audioPolicy": "mute",
            },
            "visualOnlyTiming": {"kind": "visual_only", "durationOverrideMs": 4000},
        }
    )
    document.pop("liveContentHash")
    document["liveContentHash"] = _compiler_hash(document)
    dependencies["document"]["contentHash"] = document["liveContentHash"]

    asset_id = "00000000-0000-4000-8000-000000000812"
    frames = []
    frame_names = [f"{ordinal:016d}.png" for ordinal in (1, 2)]
    for ordinal, name in enumerate(frame_names, 1):
        path = tmp_path / name
        Image.new("RGBA", (16, 9), (255, 255, 255, ordinal * 64)).save(path)
        raw = path.read_bytes()
        frames.append({"file": name, "length": len(raw), "hash": countdown_digest(raw)})
    sequence = tmp_path / "manifest.json"
    sequence.write_text(
        json.dumps(
            {
                "projectId": document["projectId"],
                "assetId": asset_id,
                "frameCount": len(frames),
                "width": 16,
                "height": 9,
                "frames": frames,
            }
        )
    )
    case.media_paths["countdown:manifest.json"] = sequence
    case.document_path.write_text(json.dumps(document))
    prep_project = tmp_path / "prep-project"
    prep_project.mkdir()
    inputs = tmp_path / "prep-inputs"
    inputs.mkdir()
    settings = {
        "schemaVersion": "authoring-project-settings/v2",
        "id": "00000000-0000-4000-8000-000000000813",
        "projectId": document["projectId"],
        "version": 1,
        "settingsHash": dependencies["document"]["settingsHash"],
        "wallOfTextCountdown": {
            "assetId": asset_id,
            "contentHash": countdown_digest(sequence.read_bytes()),
            "frameCount": len(frames),
            "width": 16,
            "height": 9,
        },
    }
    for name, data in (
        ("settings.json", settings),
        ("compiler-dependencies.json", dependencies),
        ("media-paths.json", case.media_paths),
        ("preparation-paths.json", case.preparation_paths),
    ):
        (inputs / name).write_text(json.dumps(data, default=str))

    def prepare() -> Path:
        return prepare_project(
            case.document_path,
            inputs,
            prep_project,
            acquire=lambda _: pytest.fail("Unexpected media acquisition"),
            narration=lambda *_: None,
        )

    frame = tmp_path / frame_names[0]
    original = frame.read_bytes()
    frame.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    with pytest.raises(ValueError, match=r"Countdown frame .* differs"):
        prepare()
    frame.write_bytes(original)
    handoff = prepare()
    case.document_path = handoff / "script.json"
    case.dependencies_path = handoff / "compiler-dependencies.json"
    assert json.loads(case.dependencies_path.read_text())["wallOfTextCountdown"] == {
        key: settings["wallOfTextCountdown"][key]
        for key in ("assetId", "contentHash", "frameCount")
    }
    case.media_paths = {
        key: Path(path)
        for key, path in json.loads((handoff / "media-paths.json").read_text()).items()
    }
    case.preparation_paths = {
        key: Path(path)
        for key, path in json.loads(
            (handoff / "preparation-paths.json").read_text()
        ).items()
    }
    result = invoke_bridge("compile", case.document_path, case.dependencies_path).result
    case.manifest_path.write_text(result["manifestJson"])
    case.report_path.write_text(result["reportJson"])

    frame = case.media_paths[f"countdown:{frame_names[0]}"]
    frame.write_bytes(original[:-1])
    with pytest.raises(V2PackageError, match=r"countdown frame .* different length"):
        case.build()
    frame.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    with pytest.raises(V2PackageError, match="media hash mismatch for countdown:"):
        case.build()
    frame.write_bytes(original)

    built = case.build()
    assert verify_v2_package(case.project_root).event_count == 2
    root = case.project_root
    view = json.loads(
        (root / "Builds" / built.build_id / "delivery-view.json").read_text()
    )
    clip, title = view["events"]
    assert title["kind"] == "wall_of_text"
    cut = clip["v2Event"]["recordRange"]["endFrame"]
    assert title["recordRange"] == {"startFrame": cut, "durationFrames": 96}
    assert title["v2Event"]["wallOfText"] == {
        "text": copy,
        "countdown": {
            "predecessorEventId": clip["id"],
            "recordRange": {"startFrame": cut - 2, "endFrame": cut},
            "sourceRange": {"startFrame": 0, "endFrame": 2},
            "trackIndex": max(
                t["index"] for t in view["tracks"] if t["kind"] == "video"
            )
            + 1,
        },
    }
    template = validate_text_plus_template()
    assert (
        root / "Media/WallOfText/TextPlus.drb"
    ).read_bytes() == template.asset_path.read_bytes()
    carrier = next(
        source for source in view["sources"] if source["id"] == title["sourceId"]
    )
    with Image.open(root / carrier["path"]) as image:
        assert image.size == (1920, 1080)
        assert image.convert("RGBA").getextrema() == (
            (0, 0),
            (0, 0),
            (0, 0),
            (255, 255),
        )
    for name in ["manifest.json", *frame_names]:
        assert (
            root / "Media/Countdown" / asset_id / name
        ).read_bytes() == case.media_paths[f"countdown:{name}"].read_bytes()
