"""Real pure Node requirements precede #174; source/path guards are explicit."""

import json
import os
import subprocess
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest
from PIL import Image
from test_issue603_still_preparation import _descriptor
from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.build_compile_stage import CompileStagePort
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_composition import EffectState, FrozenBuildSnapshot
from vera_timeline_agent.build_jobs import BuildJobError, NeedsAction, StageContext
from vera_timeline_agent.build_media_stage import (
    MediaStageAuthorization,
    MediaStagePort,
)
from vera_timeline_agent.build_package_stage import (
    PackageStagePort,
    VerifyPackageStagePort,
)
from vera_timeline_agent.build_stage_receipt import canonical_json
from vera_timeline_agent.local_media_import import FFmpegDecoder
from vera_timeline_agent.media_preparation import (
    MediaPreparationError,
    MediaTools,
    PreparationAuthorization,
)
from vera_timeline_agent.narration.models import identity_hash
from vera_timeline_agent.v2_package import _compiler_hash

from scripts.issue336_studio_qualify import png

ROOT = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"


@pytest.fixture
def fixture_inputs(tmp_path: Path) -> tuple[Path, Path]:
    data = json.loads((ROOT / "selected-clip-ntsc.input.golden.json").read_bytes())
    document, dependencies = tmp_path / "document.json", tmp_path / "dependencies.json"
    document.write_text(json.dumps(data["document"]))
    dependencies.write_text(json.dumps(data["dependencies"]))
    return document, dependencies


def test_pure_media_requirements_before_preparation(
    fixture_inputs: tuple[Path, Path],
) -> None:
    doc, deps = fixture_inputs
    result = invoke_bridge("needs", doc, deps)
    assert result.needs["ok"] is True
    assert result.document_sha256 and result.dependencies_sha256
    assert result.needs["requirements"][0]["requirementKey"] == "prep:occurrence-1"
    assert result.needs["requirements"][0]["sourceSufficiency"] == "sufficient"
    assert result.needs["requirements"][0]["requestedRange"]["duration"] == {
        "denominator": 1,
        "numerator": 10,
    }


def test_requirements_refuse_stale_range_and_conflicting_occurrence(
    fixture_inputs: tuple[Path, Path],
) -> None:
    doc, deps = fixture_inputs
    value = json.loads(deps.read_bytes())
    value["occurrenceResolutions"][0]["logicalSourceBounds"]["endFrame"] = 1
    deps.write_text(json.dumps(value))
    with pytest.raises(BuildJobError, match="v2 needs refused"):
        invoke_bridge("needs", doc, deps)


def test_stage_req_matching_refuses_duplicate_conflict_and_missing_source() -> None:
    row = dict(
        requirementKey="prep:x",
        mediaReferenceId="asset",
        sourceSufficiency="sufficient",
        requestedRange={"sourceInFrame": 0},
        occurrenceKey="occ:1",
    )
    descriptor = {"preparedMediaRequirementKey": "prep:x", "mediaReferenceId": "asset"}
    assert len(MediaStagePort._reqs({"requirements": [row, row]}, [descriptor])) == 1
    with pytest.raises(BuildJobError, match="conflicting repeated"):
        MediaStagePort._reqs(
            {"requirements": [row, {**row, "occurrenceKey": "occ:2"}]}, [descriptor]
        )
    with pytest.raises(BuildJobError, match="one frozen source"):
        MediaStagePort._reqs({"requirements": [row]}, [])


@pytest.mark.slow
@pytest.mark.parametrize(
    ("suffix", "prior_key", "background"),
    [
        (".png", None, None),
        (".png", "sha256:" + "1" * 64, {"mode": "black"}),
        (".jpg", None, None),
        (".png", "sha256:" + "1" * 64, {"mode": "solid", "color": "#336699"}),
        (".png", "sha256:" + "1" * 64, {"mode": "blurred_copy"}),
    ],
)
def test_frozen_still_preparation_and_recovery(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    suffix: str,
    prior_key: str | None,
    background: dict[str, str] | None,
) -> None:
    fixture = json.loads(
        (ROOT / "visual-only-image-still-25fps-default.input.golden.json").read_bytes()
    )
    deps = fixture["dependencies"]
    if background is not None:
        deps["authoringDefaults"]["imageBackground"] = background
    baked = background is not None and background["mode"] != "black"
    blurred = background == {"mode": "blurred_copy"}
    original = deps["occurrenceResolutions"][0]
    source = tmp_path / "source.png"
    png(source, 32, 24)
    tools = MediaTools()
    if suffix == ".jpg":
        jpeg = source.with_suffix(suffix)
        subprocess.run(
            [
                tools.ffmpeg,
                "-v",
                "error",
                "-i",
                str(source),
                "-frames:v",
                "1",
                str(jpeg),
            ],
            check=True,
        )
        source = jpeg
        fixture["document"]["activeDraft"]["blocks"][0]["payload"].pop("framingPolicy")
    # Compiler goldens use synthetic content identities. Close the actual saved
    # document hash before exercising the independent package validator.
    authored = fixture["document"]
    authored["liveContentHash"] = deps["document"]["contentHash"] = _compiler_hash(
        {key: value for key, value in authored.items() if key != "liveContentHash"}
    )
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)
    descriptor = _descriptor(source, facts, Fraction(25))
    descriptor.update(
        payloadId=original["payloadId"],
        owner=original["owner"],
        mediaReferenceId=original["mediaReferenceId"],
    )
    descriptor["preparedMediaRequirementKey"] = prior_key
    deps["occurrenceResolutions"] = [descriptor]
    deps["preparedMedia"] = []
    document = tmp_path / "document.json"
    dependencies = tmp_path / "dependencies.json"
    document.write_text(json.dumps(fixture["document"]))
    dependencies.write_text(json.dumps(deps))
    output = tmp_path / "output"
    output.mkdir()
    timing = output / "job" / "generating_speech" / "timing-maps.json"
    timing.parent.mkdir(parents=True)
    timing.write_text("[]")
    snapshot = FrozenBuildSnapshot(
        "snap",
        b"",
        "project",
        "studio",
        deps["build"]["buildId"],
        "test",
        "rev",
        0,
        "head",
        "settings",
        {
            "document": document,
            "dependencies": dependencies,
            f"source:{descriptor['mediaReferenceId']}": source,
        },
        {},
        {},
        output,
    )
    context = StageContext(
        "project",
        "job",
        "snap",
        "resolving_media",
        "stage",
        output,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    auth = PreparationAuthorization(
        "frozen",
        (tmp_path,),
        output,
        identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    port = MediaStagePort(
        MediaStageAuthorization("project", "snap", auth, {}), tools=tools
    )
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    port.execute(context, snapshot)
    assert port.inspect(context, snapshot).state == EffectState.VERIFIED
    compiled = CompileStagePort()._checked_compile(context, snapshot)
    assert compiled.result["report"]["status"] == "ready"
    CompileStagePort().execute(context, snapshot)
    package = PackageStagePort()
    media = package._media(context, snapshot, package._preparations(context, snapshot))
    (compiled_source,) = compiled.result["manifest"]["sources"]
    source_id = compiled_source["id"]
    assert media[f"original:{source_id}"] == source
    delivered = media[f"source:{source_id}"]
    assert delivered.suffix == ".png"
    if suffix == ".jpg" or baked:
        assert delivered.is_relative_to(output)
        assert compiled_source["deliveredHash"] != compiled_source["originalHash"]
        packaging = replace(context, stage="writing_interchange")
        package.execute(packaging, snapshot)
        assert package.inspect(packaging, snapshot).state == EffectState.VERIFIED
        if baked:
            with Image.open(delivered) as image, Image.open(source) as original_image:
                assert image.size == (1920, 1080)
                if blurred:
                    # The 32x24 source keeps its own pixels, centered.
                    assert (
                        image.crop((944, 528, 976, 552)).tobytes()
                        == original_image.convert("RGB").tobytes()
                    )
                    # Everything around it is the blurred copy, never black padding.
                    surround = prep_media_inputs._blurred_cover(
                        original_image.convert("RGB"), 1920, 1080
                    )
                    delivered_surround = image.copy()
                    for picture in (surround, delivered_surround):
                        picture.paste((0, 0, 0), (944, 528, 976, 552))
                    assert delivered_surround.tobytes() == surround.tobytes()
                    for corner in ((0, 0), (1919, 0), (0, 1079), (1919, 1079)):
                        assert image.getpixel(corner) != (0, 0, 0)
                else:
                    assert image.getpixel((0, 0)) == (51, 102, 153)
                    assert image.getpixel((960, 540)) != (51, 102, 153)
            importing = replace(context, stage="verifying_import_package")
            verifier = VerifyPackageStagePort()
            verifier.execute(importing, snapshot)
            assert verifier.inspect(importing, snapshot).state == EffectState.VERIFIED
    else:
        assert delivered == source
    paths = port.paths(context, snapshot)
    result = json.loads(paths["dependencies"].read_bytes())
    assert result["timeline"]["durationFrames"] == 75
    if prior_key is not None:
        prepared_bytes = paths["dependencies"].read_bytes()
        legacy = json.loads(prepared_bytes)
        legacy["timeline"]["durationFrames"] = deps["timeline"]["durationFrames"]
        paths["dependencies"].write_bytes(canonical_json(legacy))
        if baked:
            with pytest.raises(BuildJobError, match="compiled media bindings differ"):
                port.inspect(context, snapshot)
        else:
            assert port.inspect(context, snapshot).state == EffectState.VERIFIED
        paths["dependencies"].write_bytes(prepared_bytes)
    key = result["occurrenceResolutions"][0]["preparedMediaRequirementKey"]
    assert result["preparedMedia"][0]["requirementKey"] == key
    assert (
        json.loads(paths["needsInput"].read_bytes())["occurrenceResolutions"][0][
            "preparedMediaRequirementKey"
        ]
        == prior_key
    )
    receipt = Path(json.loads(paths["preparations"].read_bytes())[key])
    record = json.loads(receipt.read_bytes())
    if background is not None and baked:
        canvas = {**background, "width": 1920, "height": 1080}
        assert result["preparedMedia"][0]["stillBackground"] == canvas
        assert record["inputs"]["stillBackground"] == canvas
        assert record["binding"] == result["preparedMedia"][0]
        assert key != prior_key
        assert port.inspect(context, snapshot).evidence is not None
        delivered_bytes = delivered.read_bytes()
        delivered.unlink()
        with pytest.raises(MediaPreparationError):
            port.inspect(context, snapshot)
        assert not delivered.exists()
        delivered.write_bytes(delivered_bytes)
    else:
        assert "stillBackground" not in result["preparedMedia"][0]
        assert "stillBackground" not in record["inputs"]
    original_bytes = source.read_bytes()
    source.write_bytes(b"changed")
    with pytest.raises(MediaPreparationError):
        port.inspect(context, snapshot)
    source.write_bytes(original_bytes)
    receipt.unlink()
    with pytest.raises(MediaPreparationError, match="missing_receipt"):
        port.inspect(context, snapshot)
    assert not receipt.exists()
    unauthorized = PreparationAuthorization(
        "frozen",
        (output,),
        output,
        identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    refused = MediaStagePort(
        MediaStageAuthorization("project", "snap", unauthorized, {}), tools=tools
    )
    with pytest.raises(NeedsAction, match="excludes frozen source"):
        refused.inspect(context, snapshot)


@pytest.mark.parametrize("rate", [25, 30])
def test_qualified_geometry_retains_real_rational_rate(rate: int) -> None:
    from fractions import Fraction

    from vera_timeline_agent.media_preparation import preparation_geometry

    geo = preparation_geometry(
        source_rate=Fraction(rate),
        target_rate=Fraction(24000, 1001),
        origin_frame=0,
        lower_frame=0,
        upper_frame=rate * 11,
        in_frame=0,
        duration=Fraction(10),
    )
    assert geo.frame_count == 240
    assert geo.selected_package_frame(239) < rate * 10


@pytest.mark.parametrize("framing", ["cover", "native"])
@pytest.mark.parametrize("shared_key", [None, "prep:shared"])
@pytest.mark.parametrize(
    "background", [{"mode": "solid", "color": "#336699"}, {"mode": "blurred_copy"}]
)
def test_background_preflight_conflicts_and_independent_sources(
    framing: str, shared_key: str | None, background: dict[str, str]
) -> None:
    deps: dict[str, Any] = {
        "authoringDefaults": {"imageBackground": background},
        "timeline": {"width": 1920, "height": 1080},
    }
    source = {
        "mediaReferenceId": "a",
        "sourceSnapshot": {"contentHash": "a"},
        "sourceFrameMap": {"probeHash": "a"},
    }
    whole = {
        "payloadId": "whole",
        "requirementKey": shared_key,
        "requestedRange": {"sourceInFrame": 0},
        "stillIntent": {"framingPolicy": "contain", "background": background},
    }
    filled = {
        **whole,
        "payloadId": "filled",
        "stillIntent": {"framingPolicy": framing},
    }
    needs = {"requirements": [whole, filled]}
    preflight = prep_media_inputs.planned_still_backgrounds
    with pytest.raises(
        NeedsAction, match="an image is used both whole and filled; give it one framing"
    ):
        preflight(needs, deps, [(whole, source), (filled, source)])
    other = {**source, "mediaReferenceId": "b"}
    if shared_key is not None:
        with pytest.raises(NeedsAction, match="an image is used both whole and filled"):
            preflight(needs, deps, [(whole, source), (filled, other)])
    filled["requirementKey"] = None
    assert preflight(needs, deps, [(whole, source), (filled, other)]) == {
        "whole": {**background, "width": 1920, "height": 1080}
    }
    filled["stillIntent"] = whole["stillIntent"]
    assert set(preflight(needs, deps, [(whole, source), (filled, source)])) == {
        "whole",
        "filled",
    }
    with pytest.raises(NeedsAction, match="supported local image"):
        preflight(needs, deps, [(filled, source)])
    filled.pop("stillIntent")
    with pytest.raises(BuildJobError, match="missing or invalid compiler still intent"):
        preflight(needs, deps, [(whole, source), (filled, other)])
    deps["authoringDefaults"]["imageBackground"] = {"mode": "black"}
    assert preflight(needs, deps, [(whole, source), (filled, source)]) == {}


@pytest.mark.parametrize(
    "background", [{"mode": "solid", "color": "#336699"}, {"mode": "blurred_copy"}]
)
def test_refused_background_build_leaves_no_records(
    tmp_path: Path, background: dict[str, str]
) -> None:
    fixture = json.loads(
        (ROOT / "visual-only-image-still-25fps-default.input.golden.json").read_bytes()
    )
    deps = fixture["dependencies"]
    deps["authoringDefaults"]["imageBackground"] = background
    document, dependencies = tmp_path / "document.json", tmp_path / "dependencies.json"
    document.write_text(json.dumps(fixture["document"]))
    dependencies.write_text(json.dumps(deps))
    timing = tmp_path / "job" / "generating_speech" / "timing-maps.json"
    timing.parent.mkdir(parents=True)
    timing.write_text("[]")
    snapshot = FrozenBuildSnapshot(
        "snap",
        b"",
        "project",
        "studio",
        deps["build"]["buildId"],
        "test",
        "rev",
        0,
        "head",
        "settings",
        # The picture's own file is missing, which someone can correct and retry.
        {"document": document, "dependencies": dependencies},
        {},
        {},
        tmp_path,
    )
    context = StageContext(
        "project",
        "job",
        "snap",
        "resolving_media",
        "stage",
        tmp_path,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    port = MediaStagePort(
        MediaStageAuthorization(
            "project",
            "snap",
            PreparationAuthorization("frozen", (tmp_path,), tmp_path, "unused"),
            {},
        )
    )
    with pytest.raises(NeedsAction, match="frozen snapshot lacks source:"):
        port.execute(context, snapshot)
    assert not any(path.exists() for path in port.paths(context, snapshot).values())
    assert port.inspect(context, snapshot).state == EffectState.ABSENT
