"""Truthful rate-specific bindings for rate-independent imported PNG facts."""

from __future__ import annotations

import json
import os
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any, cast

import pytest
from PIL import Image, ImageCms
from test_issue336_product_package import _authored_png_case
from vera_timeline_agent import prep_media, prep_media_inputs
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.generated.contracts.compiler_dependencies_v2_schema import (
    OccurrenceMediaResolutionV2,
    PreparedStillBackgroundV1,
    RationalRate,
    RequestedPreparationRangeV1,
)
from vera_timeline_agent.local_media_import import FFmpegDecoder
from vera_timeline_agent.media_preparation import (
    MediaPreparationError,
    MediaTools,
    PreparationAuthorization,
    PreparedMedia,
    file_hash,
    wire,
)
from vera_timeline_agent.narration.models import canonical_json_bytes, identity_hash
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _check_still_background,
    _validate_preparations,
    _validate_still_preparation,
)

from scripts.issue336_studio_qualify import png

_STILL_FIXTURE = (
    Path(__file__).parent / "data/authoring_v2/issue_173/compiler/"
    "visual-only-image-still-25fps-default.input.golden.json"
)


@pytest.mark.slow
@pytest.mark.parametrize("pinned_page", [False, True])
def test_normal_prep_media_binds_selected_project_local_png(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, pinned_page: bool
) -> None:
    fixture = json.loads(_STILL_FIXTURE.read_bytes())
    document = fixture["document"]
    dependencies = fixture["dependencies"]
    original_descriptor = dependencies["occurrenceResolutions"][0]

    project_root = tmp_path / "project"
    source = project_root / "Media" / "Local Images" / "still.png"
    source.parent.mkdir(parents=True)
    png(source, 32, 24)

    tools = MediaTools()
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)
    descriptor = _descriptor(source, facts, Fraction(25))
    descriptor.update(
        payloadId=original_descriptor["payloadId"],
        owner=original_descriptor["owner"],
        mediaReferenceId=original_descriptor["mediaReferenceId"],
    )
    if pinned_page:
        payload = document["activeDraft"]["blocks"][0]["payload"]
        page = {
            "kind": "research_page_revision",
            "researchProjectId": document["projectId"],
            "sourceId": descriptor["mediaReferenceId"],
            "pageId": "00000000-0000-4000-8000-000000006034",
            "revision": 1,
            "revisionHash": "sha256:" + "a" * 64,
            "captureId": "00000000-0000-4000-8000-000000006035",
            "rasterDigest": file_hash(source),
            "width": facts.width,
            "height": facts.height,
        }
        payload.update(
            pictureKind="capture",
            source=page,
            pageFraming={
                "startPercent": 0,
                "endPercent": 100,
                "target": {"kind": "auto"},
            },
            pagePin={
                "schema": "vera.page-placement-pin.v1",
                "placementId": payload["payloadId"],
                "pageId": page["pageId"],
                "revision": page["revision"],
                "revisionHash": page["revisionHash"],
                "captureId": page["captureId"],
                "placementVersion": 1,
                "cuedGroupIds": [],
            },
        )
        descriptor["selectedPage"] = page
    dependencies["occurrenceResolutions"] = [descriptor]
    dependencies["preparedMedia"] = []

    script = tmp_path / "script.json"
    script.write_bytes(canonical_json_bytes(document))
    inputs = tmp_path / "compiler-settings"
    inputs.mkdir()
    (inputs / "compiler-dependencies.json").write_bytes(
        canonical_json_bytes(dependencies)
    )
    media_paths = {
        f"source:{descriptor['mediaReferenceId']}": str(source),
        "event:unrelated": str(tmp_path / "unrelated.bin"),
    }
    Path(media_paths["event:unrelated"]).write_bytes(b"preserved")
    (inputs / "media-paths.json").write_bytes(canonical_json_bytes(media_paths))

    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    prepared = prep_media.prepare_project(
        script,
        inputs,
        project_root,
        acquire=lambda _: None,
        narration=lambda *_: None,
        tools=tools,
        report=lambda _: None,
    )

    prepared_dependencies = json.loads(
        (prepared / "compiler-dependencies.json").read_bytes()
    )
    prepared_descriptor = prepared_dependencies["occurrenceResolutions"][0]
    key = prepared_descriptor["preparedMediaRequirementKey"]
    assert key is not None
    assert [
        item["requirementKey"] for item in prepared_dependencies["preparedMedia"]
    ] == [key]
    preparation_paths = json.loads((prepared / "preparation-paths.json").read_bytes())
    assert set(preparation_paths) == {key}
    receipt = json.loads(Path(preparation_paths[key]).read_bytes())
    assert receipt["binding"] == prepared_dependencies["preparedMedia"][0]
    assert receipt["stillEvidence"]["strictPng"]["decodedFrameCount"] == 1
    if pinned_page:
        assert receipt["inputs"]["selectedPage"] == descriptor["selectedPage"]
        assert receipt["binding"]["selectedPage"] == descriptor["selectedPage"]
        receipt_path = Path(preparation_paths[key])
        assert key in _validate_receipt_path(receipt_path, prepared_descriptor)
        wrong = dict(prepared_descriptor)
        wrong["selectedPage"] = {**descriptor["selectedPage"], "revision": 2}
        with pytest.raises(V2PackageError, match="input mapping is stale"):
            _validate_receipt_path(receipt_path, wrong)

    manifest = prep_media_inputs.read_json_object(
        prepared / "compiler-dependencies.json"
    )
    assert manifest["timeline"]["frameRate"] == {"numerator": 25, "denominator": 1}
    output_media = json.loads((prepared / "media-paths.json").read_bytes())
    compiled_source = next(
        item
        for item in invoke_bridge(
            "compile",
            prepared / "script.json",
            prepared / "compiler-dependencies.json",
        ).result["manifest"]["sources"]
        if item["preparationRequirementKey"] == key
    )
    if pinned_page:
        assert compiled_source["selectedPage"] == descriptor["selectedPage"]
        assert compiled_source["originalHash"] == file_hash(source)
    assert output_media[f"source:{compiled_source['id']}"] == str(source)
    assert output_media[f"original:{compiled_source['id']}"] == str(source)
    assert output_media["event:unrelated"] == media_paths["event:unrelated"]


@pytest.mark.slow
def test_normalized_jpeg_preserves_display_orientation_and_frozen_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "Media" / "Local Images" / "still.jpg"
    source.parent.mkdir(parents=True)
    exif = Image.Exif()
    exif[274] = 6
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    image = Image.new("RGB", (32, 24), (20, 30, 40))
    image.paste((220, 45, 30), (0, 0, 16, 12))
    image.save(source, format="JPEG", exif=exif.tobytes(), icc_profile=profile)

    class CachedFingerprintTools(MediaTools):
        cached_fingerprint: dict[str, Any] | None = None

        def fingerprint(self) -> dict[str, Any]:
            if self.cached_fingerprint is None:
                self.cached_fingerprint = super().fingerprint()
            return self.cached_fingerprint

    tools = CachedFingerprintTools()
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)
    rate = Fraction(25)
    descriptor = _descriptor(source, facts, rate)
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    authorization = PreparationAuthorization(
        reference="issue-657-jpeg-test",
        read_roots=(tmp_path,),
        write_root=tmp_path / "Media" / "Prepared Stills",
        tool_hash=identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )

    prepared = prep_media_inputs.prepare_still_media(
        source,
        cast(OccurrenceMediaResolutionV2, descriptor),
        _request(rate),
        cast(RationalRate, wire(rate)),
        authorization=authorization,
        tools=tools,
    )
    record = json.loads(prepared.receipt_path.read_bytes())
    assert prepared.binding["mode"] == "derived_cfr"
    assert record["sourceProbe"]["codec"] == "mjpeg"
    assert record["deliveredProbe"] == {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": "png",
        "width": 24,
        "height": 32,
        "frames": 1,
    }
    assert record["stillEvidence"] == {
        "version": "one_normalized_png_frame_held_at_timeline_rate/v1",
        "sourceProbeHash": record["binding"]["originalSource"]["probeHash"],
        "orientation": 6,
        "strictPng": {
            "sourceHash": record["binding"]["verification"]["deliveredHash"],
            "width": 24,
            "height": 32,
            "decodedFrameCount": 1,
        },
    }
    assert record["binding"]["artifactLocator"].startswith("file://")
    output = prepared.video_path
    with Image.open(source) as original, Image.open(output) as normalized:
        assert normalized.getpixel((15, 8)) == original.getpixel((8, 8))
    output_bytes = output.read_bytes()
    reused = prep_media_inputs.prepare_still_media(
        source,
        cast(OccurrenceMediaResolutionV2, descriptor),
        _request(rate),
        cast(RationalRate, wire(rate)),
        authorization=authorization,
        tools=tools,
        verify_only=True,
    )
    assert reused.reused is True
    assert reused.video_path == output
    assert output.read_bytes() == output_bytes


@pytest.mark.slow
def test_still_normalization_refuses_alpha_and_grayscale(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class CachedFingerprintTools(MediaTools):
        cached_fingerprint: dict[str, Any] | None = None

        def fingerprint(self) -> dict[str, Any]:
            if self.cached_fingerprint is None:
                self.cached_fingerprint = super().fingerprint()
            return self.cached_fingerprint

    tools = CachedFingerprintTools()
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    authorization = PreparationAuthorization(
        reference="issue-657-unsupported-test",
        read_roots=(tmp_path,),
        write_root=tmp_path / "Media" / "Prepared Stills",
        tool_hash=identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    for suffix, mode, message in (
        ("alpha.png", "RGBA", "alpha"),
        ("gray.png", "L", "grayscale"),
    ):
        source = tmp_path / "Media" / "Local Images" / suffix
        source.parent.mkdir(parents=True, exist_ok=True)
        Image.new(mode, (32, 24), 20).save(source, format="PNG")
        fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
                fd, "image"
            )
        finally:
            os.close(fd)
        descriptor = _descriptor(source, facts, Fraction(25))
        with pytest.raises(MediaPreparationError, match=message):
            prep_media_inputs.prepare_still_media(
                source,
                cast(OccurrenceMediaResolutionV2, descriptor),
                _request(Fraction(25)),
                cast(RationalRate, wire(Fraction(25))),
                authorization=authorization,
                tools=tools,
            )


def test_prep_media_refuses_local_png_outside_project_media(
    tmp_path: Path,
) -> None:
    dependencies = json.loads(_STILL_FIXTURE.read_bytes())["dependencies"]
    descriptor = dependencies["occurrenceResolutions"][0]
    dependencies["preparedMedia"] = []
    needs = {
        "requirements": [
            {
                "payloadId": descriptor["payloadId"],
                "mediaReferenceId": descriptor["mediaReferenceId"],
                "requestedRange": _request(Fraction(25)),
                "sourceSufficiency": "sufficient",
            }
        ]
    }
    media_root = tmp_path / "project" / "Media"
    media_root.mkdir(parents=True)
    outside_png = tmp_path / "outside.png"
    tools = MediaTools()

    with pytest.raises(MediaPreparationError, match="unauthorized_path"):
        prep_media_inputs.prepare_still_inputs(
            needs,
            dependencies,
            {f"source:{descriptor['mediaReferenceId']}": str(outside_png)},
            {},
            media_root,
            tools=tools,
        )

    assert not (media_root / "Prepared Stills").exists()


def _descriptor(source: Path, facts: Any, rate: Fraction) -> dict[str, Any]:
    codec = "mjpeg" if source.suffix.lower() in {".jpg", ".jpeg"} else "png"
    probe = {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": codec,
        "width": facts.width,
        "height": facts.height,
        "frames": 1,
    }
    source_id = "00000000-0000-4000-8000-000000006030"
    snapshot = {
        "system": "local_import",
        "snapshotId": source_id,
        "version": 1,
        "packageId": "00000000-0000-4000-8000-000000006031",
        "contentHash": file_hash(source),
        "probeHash": facts.probe_hash,
    }
    return {
        "payloadId": "00000000-0000-4000-8000-000000006032",
        "owner": {
            "kind": "visual_only_block",
            "blockId": "00000000-0000-4000-8000-000000006033",
        },
        "mediaReferenceId": source_id,
        "sourceSnapshot": snapshot,
        "logicalSourceBounds": {
            "startFrame": 0,
            "endFrame": 1,
            "frameRate": wire(rate),
        },
        "sourceFrameMap": {
            "packageFrameZeroLogicalFrame": 0,
            "packageVideoPtsOrigin": wire(Fraction(0)),
            "loggedTimeAtPackageFrameZero": wire(Fraction(0)),
            "decodedPackageFrameRate": wire(rate),
            "decodedPackageFrameCount": 1,
            "packageVideoTimeBase": wire(1 / rate),
            "sourceAudioStreamMappings": [],
            "descriptorHash": identity_hash({"snapshot": snapshot, "probe": probe}),
            "probeHash": facts.probe_hash,
        },
        "occurrenceSourceInFrame": 0,
        "selectedSourceRange": None,
        "preparedMediaRequirementKey": None,
    }


def _request(rate: Fraction) -> RequestedPreparationRangeV1:
    return cast(
        RequestedPreparationRangeV1,
        {
            "sourceInFrame": 0,
            "duration": wire(1 / rate),
            "preHandle": wire(Fraction(0)),
            "postHandle": wire(Fraction(0)),
        },
    )


def _make_receipt_for_package_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[Path, dict[str, Any]]:
    source = tmp_path / "Media" / "Local Images" / "still.png"
    source.parent.mkdir(parents=True)
    png(source, 32, 24)

    class CachedFingerprintTools(MediaTools):
        cached_fingerprint: dict[str, Any] | None = None

        def fingerprint(self) -> dict[str, Any]:
            if self.cached_fingerprint is None:
                self.cached_fingerprint = super().fingerprint()
            return self.cached_fingerprint

    tools = CachedFingerprintTools()
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)

    rate = Fraction(24000, 1001)
    descriptor = _descriptor(source, facts, rate)
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    authorization = PreparationAuthorization(
        reference="issue-603-v2-package-validator-test",
        read_roots=(tmp_path,),
        write_root=tmp_path / "Media" / "Prepared Stills",
        tool_hash=identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    prepared = prep_media_inputs.prepare_still_media(
        source,
        cast(Any, descriptor),
        _request(rate),
        cast(RationalRate, wire(rate)),
        authorization=authorization,
        tools=tools,
    )
    descriptor["preparedMediaRequirementKey"] = prepared.binding["requirementKey"]
    return prepared.receipt_path, descriptor


def _validate_receipt_path(receipt_path: Path, descriptor: dict[str, Any]) -> Any:
    record = json.loads(receipt_path.read_bytes())
    key = record["requirementKey"]
    manifest = {
        "buildId": "00000000-0000-4000-8000-000000006034",
        "preparationBindings": [record["binding"]],
    }
    dependencies = {"occurrenceResolutions": [descriptor]}
    return _validate_preparations({}, dependencies, manifest, {}, {key: receipt_path})


@pytest.mark.slow
def test_still_receipts_bind_real_import_facts_at_each_logical_rate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "Media" / "Local Images" / "still.png"
    source.parent.mkdir(parents=True)
    png(source, 32, 24)

    class CachedFingerprintTools(MediaTools):
        cached_fingerprint: dict[str, Any] | None = None

        def fingerprint(self) -> dict[str, Any]:
            if self.cached_fingerprint is None:
                self.cached_fingerprint = super().fingerprint()
            return self.cached_fingerprint

    tools = CachedFingerprintTools()
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    tool_hash = identity_hash(tools.fingerprint())
    authorization = PreparationAuthorization(
        reference="issue-603-generated-still-test",
        read_roots=(tmp_path,),
        write_root=tmp_path / "Media" / "Prepared Stills",
        tool_hash=tool_hash,
        minimum_free_bytes=0,
    )

    source_probes: list[dict[str, Any]] = []
    requirement_keys: set[str] = set()
    for rate in (Fraction(24000, 1001), Fraction(25), Fraction(30)):
        descriptor = _descriptor(source, facts, rate)
        prepared = prep_media_inputs.prepare_still_media(
            source,
            cast(Any, descriptor),
            _request(rate),
            cast(RationalRate, wire(rate)),
            authorization=authorization,
            tools=tools,
        )
        record = json.loads(prepared.receipt_path.read_bytes())
        source_probes.append(record["sourceProbe"])
        requirement_keys.add(record["requirementKey"])
        assert (
            record["sourceProbe"]
            == record["deliveredProbe"]
            == {
                "kind": "image",
                "demuxer": "image2pipe",
                "codec": "png",
                "width": facts.width,
                "height": facts.height,
                "frames": 1,
            }
        )
        assert identity_hash(record["sourceProbe"]) == facts.probe_hash
        assert record["stillEvidence"] == {
            "version": "one_png_frame_held_at_timeline_rate/v1",
            "sourceProbeHash": facts.probe_hash,
            "strictPng": {
                "sourceHash": file_hash(source),
                "width": facts.width,
                "height": facts.height,
                "decodedFrameCount": 1,
            },
        }
        assert "stillRateProbe" not in record
        assert record["binding"]["targetRate"] == wire(rate)
        assert record["binding"]["verification"]["decodedFrameRate"] == wire(rate)
        assert record["binding"]["verification"]["videoTimeBase"] == wire(1 / rate)
        assert record["binding"]["mode"] == "verified_reuse"
        assert prepared.video_path == source
        assert prepared.audio_path is None

    assert len(requirement_keys) == 3
    assert source_probes[0] == source_probes[1] == source_probes[2]


@pytest.mark.slow
def test_still_preparation_refuses_a_forged_import_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "Media" / "Local Images" / "still.png"
    source.parent.mkdir(parents=True)
    png(source, 32, 24)

    class CachedFingerprintTools(MediaTools):
        cached_fingerprint: dict[str, Any] | None = None

        def fingerprint(self) -> dict[str, Any]:
            if self.cached_fingerprint is None:
                self.cached_fingerprint = super().fingerprint()
            return self.cached_fingerprint

    tools = CachedFingerprintTools()
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)

    rate = Fraction(24000, 1001)
    descriptor = _descriptor(source, facts, rate)
    probe = {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": "png",
        "width": facts.width,
        "height": facts.height,
        "frames": 1,
    }
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    authorization = PreparationAuthorization(
        reference="issue-603-forged-snapshot-test",
        read_roots=(tmp_path,),
        write_root=tmp_path / "Media" / "Prepared Stills",
        tool_hash=identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )

    descriptor["sourceFrameMap"]["loggedTimeAtPackageFrameZero"] = wire(Fraction(1, 24))
    with pytest.raises(MediaPreparationError, match="one frame at target rate"):
        prep_media_inputs.prepare_still_media(
            source,
            cast(Any, descriptor),
            _request(rate),
            cast(RationalRate, wire(rate)),
            authorization=authorization,
            tools=tools,
        )
    descriptor["sourceFrameMap"]["loggedTimeAtPackageFrameZero"] = wire(Fraction(0))

    imported_bytes = source.read_bytes()
    png(source, 33, 24)
    with pytest.raises(MediaPreparationError, match="PNG import facts"):
        prep_media_inputs.prepare_still_media(
            source,
            cast(Any, descriptor),
            _request(rate),
            cast(RationalRate, wire(rate)),
            authorization=authorization,
            tools=tools,
        )
    source.write_bytes(imported_bytes)
    descriptor["sourceSnapshot"]["probeHash"] = "sha256:" + "0" * 64
    descriptor["sourceFrameMap"]["probeHash"] = descriptor["sourceSnapshot"][
        "probeHash"
    ]
    descriptor["sourceFrameMap"]["descriptorHash"] = identity_hash(
        {"snapshot": descriptor["sourceSnapshot"], "probe": probe}
    )
    with pytest.raises(MediaPreparationError, match="PNG import facts"):
        prep_media_inputs.prepare_still_media(
            source,
            cast(Any, descriptor),
            _request(rate),
            cast(RationalRate, wire(rate)),
            authorization=authorization,
            tools=tools,
        )
    assert not authorization.write_root.exists()


@pytest.mark.slow
def test_v2_package_validates_real_still_receipt_and_requires_its_evidence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    receipt_path, descriptor = _make_receipt_for_package_validation(
        tmp_path, monkeypatch
    )
    record = json.loads(receipt_path.read_bytes())
    key = record["requirementKey"]
    assert _validate_receipt_path(receipt_path, descriptor)[key].record["stillEvidence"]
    assert record["inputs"]["targetRate"] == {"numerator": 24000, "denominator": 1001}

    for name in ("missing", "altered", "interpretation"):
        damaged = json.loads(receipt_path.read_bytes())
        if name == "missing":
            damaged.pop("stillEvidence")
        elif name == "interpretation":
            damaged["inputs"].pop("stillInterpretation")
        else:
            damaged["stillEvidence"]["strictPng"]["width"] = 33
        damaged_path = tmp_path / f"{name}-receipt.json"
        damaged_path.write_bytes(canonical_json_bytes(damaged))
        with pytest.raises(V2PackageError, match="lacks verified PNG evidence"):
            _validate_receipt_path(damaged_path, descriptor)


@pytest.mark.slow
def test_v2_package_keeps_legacy_24_still_receipts_without_new_evidence(
    tmp_path: Path,
) -> None:
    case = _authored_png_case(
        tmp_path, frames=48, motion={"mode": "none"}, framing="contain"
    )
    receipt_path = next(iter(case.preparation_paths.values()))
    receipt = json.loads(receipt_path.read_bytes())
    manifest = json.loads(case.manifest_path.read_bytes())
    assert manifest["timeline"]["frameRate"] == {"numerator": 24, "denominator": 1}
    assert "stillEvidence" not in receipt
    assert "kind" not in receipt["sourceProbe"]

    validated = _validate_preparations(
        json.loads(case.document_path.read_bytes()),
        json.loads(case.dependencies_path.read_bytes()),
        manifest,
        json.loads(case.report_path.read_bytes()),
        case.preparation_paths,
    )
    assert set(validated) == {receipt["requirementKey"]}


@pytest.mark.slow
def test_solid_receipt_identity_authorization_and_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "still.png"
    png(source, 32, 24)
    tools = MediaTools()
    fingerprint = tools.fingerprint()
    monkeypatch.setattr(MediaTools, "fingerprint", lambda _: fingerprint)
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    fd = os.open(source, os.O_RDONLY)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    finally:
        os.close(fd)
    rate = Fraction(25)
    descriptor = cast(OccurrenceMediaResolutionV2, _descriptor(source, facts, rate))
    auth = PreparationAuthorization(
        reference="solid-test",
        read_roots=(tmp_path,),
        write_root=tmp_path / "prepared",
        tool_hash=identity_hash(fingerprint),
        minimum_free_bytes=0,
    )
    background: PreparedStillBackgroundV1 = {
        "mode": "solid",
        "color": "#336699",
        "width": 64,
        "height": 36,
    }

    def prepare(
        matte: PreparedStillBackgroundV1 | None,
        *,
        verify: bool = False,
        allowed: bool = True,
    ) -> PreparedMedia:
        return prep_media_inputs.prepare_still_media(
            source,
            descriptor,
            _request(rate),
            cast(RationalRate, wire(rate)),
            authorization=replace(auth, allow_conversion=allowed),
            tools=tools,
            verify_only=verify,
            still_background=matte,
        )

    legacy = prepare(None, allowed=False)
    assert legacy.video_path == source
    assert legacy.binding["mode"] == "verified_reuse"
    assert "stillBackground" not in legacy.binding
    assert prepare(None, verify=True).binding == legacy.binding
    with pytest.raises(MediaPreparationError, match="requires normalization"):
        prepare(background, allowed=False)
    with pytest.raises(MediaPreparationError, match="receipt missing"):
        prepare(background, verify=True)

    solid = prepare(background)
    assert solid.binding["mode"] == "derived_cfr"
    assert solid.binding["stillBackground"] == background
    assert solid.video_path != source
    assert solid.binding["originalSource"] == legacy.binding["originalSource"]
    with Image.open(solid.video_path) as image:
        assert image.size == (64, 36)
        assert image.getpixel((0, 0)) == (51, 102, 153)
    assert prepare(background, verify=True).binding == solid.binding
    for alternative in (
        cast(PreparedStillBackgroundV1, {**background, "color": "#000000"}),
        cast(PreparedStillBackgroundV1, {**background, "width": 65}),
        cast(PreparedStillBackgroundV1, {**background, "width": 32, "height": 24}),
    ):
        other = prepare(alternative)
        assert other.binding["requirementKey"] != solid.binding["requirementKey"]
        assert other.binding["requirementKey"] != legacy.binding["requirementKey"]

    record = json.loads(solid.receipt_path.read_bytes())
    key = solid.binding["requirementKey"]
    descriptor["preparedMediaRequirementKey"] = key
    setting = {"mode": "solid", "color": "#336699"}
    treatment = {
        "kind": "still_frame",
        "framingPolicy": "contain",
        "background": setting,
    }
    timeline = {"width": 64, "height": 36}
    dependencies: dict[str, Any] = {
        "occurrenceResolutions": [descriptor],
        "authoringDefaults": {"imageBackground": setting},
    }
    manifest = {
        "buildId": "00000000-0000-4000-8000-000000006034",
        "preparationBindings": [record["binding"]],
        "timeline": timeline,
        "sources": [{"id": "source", "preparationRequirementKey": key}],
        "events": [
            {
                "kind": "primary_visual",
                "provenance": {"sourceId": "source"},
                "pictureTreatment": treatment,
            }
        ],
    }
    assert key in _validate_preparations(
        {}, dependencies, manifest, {}, {key: solid.receipt_path}
    )
    for bad_treatment, bad_timeline in (
        ({**treatment, "background": {"mode": "solid", "color": "#000000"}}, timeline),
        ({**treatment, "framingPolicy": "cover"}, timeline),
        ({"kind": "still_frame", "framingPolicy": "contain"}, timeline),
        (treatment, {"width": 65, "height": 36}),
    ):
        with pytest.raises(V2PackageError, match="still background differs"):
            _check_still_background(
                bad_treatment,
                record["binding"],
                dependencies["authoringDefaults"],
                bad_timeline,
            )
    for field in ("inputs", "stillEvidence", "binding"):
        damaged = json.loads(solid.receipt_path.read_bytes())
        damaged[field]["stillBackground"]["color"] = "#ffffff"
        with pytest.raises(V2PackageError, match="invalid solid still receipt"):
            _validate_still_preparation(
                key,
                damaged,
                damaged["binding"],
                damaged["sourceProbe"],
                damaged["deliveredProbe"],
            )
    damaged = json.loads(solid.receipt_path.read_bytes())
    damaged["commands"][0][-3] = "#ffffff"
    with pytest.raises(V2PackageError, match="invalid solid still recipe"):
        _validate_still_preparation(
            key,
            damaged,
            damaged["binding"],
            damaged["sourceProbe"],
            damaged["deliveredProbe"],
        )

    # Verification never regenerates a missing derived PNG.
    solid.video_path.unlink()
    with pytest.raises(MediaPreparationError, match="output missing"):
        prepare(background, verify=True)
    assert not solid.video_path.exists()


@pytest.mark.slow
def test_blurred_receipt_refuses_transparency_and_altered_evidence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = MediaTools()
    fingerprint = tools.fingerprint()
    monkeypatch.setattr(MediaTools, "fingerprint", lambda _: fingerprint)
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    rate = Fraction(25)
    background: PreparedStillBackgroundV1 = {
        "mode": "blurred_copy",
        "width": 64,
        "height": 36,
    }

    def prepare(source: Path, matte: PreparedStillBackgroundV1 | None) -> PreparedMedia:
        fd = os.open(source, os.O_RDONLY)
        try:
            facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
                fd, "image"
            )
        finally:
            os.close(fd)
        return prep_media_inputs.prepare_still_media(
            source,
            cast(OccurrenceMediaResolutionV2, _descriptor(source, facts, rate)),
            _request(rate),
            cast(RationalRate, wire(rate)),
            authorization=PreparationAuthorization(
                reference="blurred-test",
                read_roots=(tmp_path,),
                write_root=tmp_path / "prepared",
                tool_hash=identity_hash(fingerprint),
                minimum_free_bytes=0,
            ),
            tools=tools,
            still_background=matte,
        )

    # Transparent pictures are refused exactly as they are for black.
    clear = tmp_path / "clear.png"
    Image.new("RGBA", (32, 24), (200, 30, 10, 128)).save(clear)
    for matte in (None, background):
        with pytest.raises(MediaPreparationError, match="still must be opaque RGB"):
            prepare(clear, matte)

    source = tmp_path / "still.png"
    png(source, 32, 24)
    prepared = prepare(source, background)
    assert prepared.binding["stillBackground"] == background
    record = json.loads(prepared.receipt_path.read_bytes())

    def check(value: dict[str, Any]) -> None:
        _validate_still_preparation(
            prepared.binding["requirementKey"],
            value,
            value["binding"],
            value["sourceProbe"],
            value["deliveredProbe"],
        )

    check(record)
    for field in ("inputs", "stillEvidence", "binding"):
        for change in ({"width": 65}, {"mode": "solid"}, {"color": "#000000"}):
            damaged = json.loads(prepared.receipt_path.read_bytes())
            damaged[field]["stillBackground"].update(change)
            with pytest.raises(V2PackageError, match="invalid blurred still receipt"):
                check(damaged)
    # A version of the wrong type is refused like any other unknown receipt.
    damaged = json.loads(prepared.receipt_path.read_bytes())
    for field in ("inputs", "stillEvidence"):
        damaged[field]["stillInterpretation" if field == "inputs" else "version"] = [
            "one_blurred_contain_png_frame_held_at_timeline_rate/v1"
        ]
    with pytest.raises(V2PackageError, match="legacy receipt has a still background"):
        check(damaged)
    damaged = json.loads(prepared.receipt_path.read_bytes())
    damaged["commands"][0][-3] = "brightness 100%"
    with pytest.raises(V2PackageError, match="invalid blurred still recipe"):
        check(damaged)
    setting = {"mode": "blurred_copy"}
    treatment = {
        "kind": "still_frame",
        "framingPolicy": "contain",
        "background": setting,
    }
    timeline = {"width": 64, "height": 36}
    binding = record["binding"]
    _check_still_background(treatment, binding, {"imageBackground": setting}, timeline)
    for frozen in ({"mode": "black"}, {"mode": "solid", "color": "#336699"}):
        with pytest.raises(V2PackageError, match="still background differs"):
            _check_still_background(
                treatment, binding, {"imageBackground": frozen}, timeline
            )
