"""Pure qualification tests: synthetic proofs are NOT native Resolve evidence."""

from __future__ import annotations

import hashlib
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent.native_image_motion import (
    DEFAULT_IMAGE_MOTION,
    MotionBinding,
    MotionRefusal,
    Qualification,
    admit_motion,
    motion_hash,
    native_effect_records,
    native_still_stem,
    production_qualification,
)

from scripts.issue336_studio_qualify import png

H = "sha256:" + "a" * 64
P = "sha256:" + "b" * 64
MOTION = {
    "mode": "native_dynamic_zoom",
    "start": {"focusX": 0.5, "focusY": 0.5, "scale": 1.25},
    "end": {"focusX": 0.53, "focusY": 0.52, "scale": 1.2},
    "easing": "linear",
}
BINDING = MotionBinding(
    source_hash=H,
    original_hash=H,
    source_probe_hash=H,
    delivered_probe_hash=H,
    compiler_profile_hash=P,
    preparation_profile_hash=P,
    tool_hash=P,
    settings_hash=P,
    preparation_binding_hash=P,
    record_start=0,
    record_end=48,
    source_start=0,
    source_end=1,
    timeline_width=1280,
    timeline_height=720,
)
PROOF = Qualification(
    edition="studio",
    version="21.1.1.10",
    route="native_otio",
    binding=BINDING,
    motion_hash=motion_hash(MOTION),
    framing="cover",
    background="#000000",
    source_width=1920,
    source_height=1080,
    focus_proven=True,
    native_start_center=(0.0, 0.0),
    native_end_center=(0.03, -0.02),
    native_start_scale=0.8,
    native_end_scale=1 / 1.2,
)


def test_runtime_has_no_unearned_production_qualification() -> None:
    assert production_qualification(MOTION, BINDING, "cover") is None
    with pytest.raises(MotionRefusal, match="no qualified output"):
        admit_motion(MOTION, BINDING, None, framing="cover")


def test_resolve_still_filename_has_no_numeric_sequence_tokens() -> None:
    ids = [
        "876593d6-707a-5bff-8a09-353943515a51",
        "876593d6-707a-5bff-8a09-353943515a52",
    ]
    names = [native_still_stem(identity) for identity in ids]
    assert len(set(names)) == 2
    assert all(
        name.startswith("still-") and not any(c.isdigit() for c in name)
        for name in names
    )
    with pytest.raises(MotionRefusal, match="canonical UUID"):
        native_still_stem("../bad")


def _verified_png_case(
    tmp_path: Path,
    width: int,
    height: int,
    frames: int,
    *,
    start_frame: int = 0,
) -> tuple[Path, MotionBinding, dict[str, Any]]:
    source = tmp_path / f"public-{width}x{height}.png"
    png(source, width, height)
    digest = "sha256:" + hashlib.sha256(source.read_bytes()).hexdigest()
    binding = replace(
        BINDING,
        source_hash=digest,
        original_hash=digest,
        timeline_width=1920,
        timeline_height=1080,
        record_start=start_frame,
        record_end=start_frame + frames,
    )
    probe = {
        "streams": [
            {
                "codec_type": "video",
                "codec_name": "png",
                "width": width,
                "height": height,
            }
        ],
        "frames": [{"pts": 0}],
    }
    return source, binding, probe


def _import_probe(size: tuple[int, int]) -> dict[str, Any]:
    return {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": "png",
        "width": size[0],
        "height": size[1],
        "frames": 1,
    }


def test_png_qualification_accepts_verified_import_facts(tmp_path: Path) -> None:
    source, binding, legacy_probe = _verified_png_case(tmp_path, 1000, 1000, 48)
    probe = {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": "png",
        "width": 1000,
        "height": 1000,
        "frames": 1,
    }
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            frame_rate=(24000, 1001),
            verified_asset=source,
            delivered_probe=probe,
        )
        is not None
    )
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            frame_rate=(24000, 1001),
            verified_asset=source,
            delivered_probe=legacy_probe,
        )
        is None
    )
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            frame_rate=(24, 1),
            verified_asset=source,
            delivered_probe=probe,
        )
        is not None
    )
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            frame_rate=(30000, 1001),
            verified_asset=source,
            delivered_probe=probe,
        )
        is None
    )
    for change in ({"frames": True}, {"codec": "mjpeg"}, {"width": 999}):
        assert (
            production_qualification(
                DEFAULT_IMAGE_MOTION,
                binding,
                "cover",
                verified_asset=source,
                delivered_probe={**probe, **change},
                frame_rate=(24000, 1001),
            )
            is None
        )


@pytest.mark.parametrize("frames", [24, 48, 96, 144])
def test_bounded_verified_png_has_reusable_real_source_bound_proof(
    tmp_path: Path, frames: int
) -> None:
    source, binding, probe = _verified_png_case(tmp_path, 1600, 900, frames)
    proof = production_qualification(
        MOTION,
        binding,
        "cover",
        verified_asset=source,
        delivered_probe=probe,
        frame_rate=(24, 1),
    )
    assert proof is not None
    assert proof.binding == binding
    assert (proof.source_width, proof.source_height) == (1600, 900)
    assert admit_motion(MOTION, binding, proof, framing="cover") == proof
    assert len(native_effect_records(MOTION, proof)) == 2


@pytest.mark.parametrize(
    ("size", "frames", "motion", "framing"),
    [
        ((1000, 1000), 48, DEFAULT_IMAGE_MOTION, "cover"),
        ((1600, 900), 96, DEFAULT_IMAGE_MOTION, "cover"),
        ((900, 1600), 72, DEFAULT_IMAGE_MOTION, "cover"),
        ((1000, 1000), 48, {"mode": "none"}, "contain"),
    ],
)
@pytest.mark.parametrize("rate", [(24, 1), (24000, 1001), (25, 1), (30, 1)])
def test_default_prepared_still_proof_is_specific_to_studio_212(
    tmp_path: Path,
    size: tuple[int, int],
    frames: int,
    motion: dict[str, Any],
    framing: str,
    rate: tuple[int, int],
) -> None:
    source, binding, probe = _verified_png_case(tmp_path, *size, frames)
    probe = _import_probe(size)
    proof = production_qualification(
        motion,
        binding,
        framing,
        verified_asset=source,
        delivered_probe=probe,
        frame_rate=rate,
    )
    assert proof is not None and proof.version == "21.2.0.6"
    assert (
        admit_motion(motion, binding, proof, framing=framing, version="21.2.0.6")
        == proof
    )
    with pytest.raises(MotionRefusal, match="version"):
        admit_motion(motion, binding, proof, framing=framing, version="21.1.1.10")


@pytest.mark.parametrize(
    ("size", "frames", "start_frame", "rate"),
    [
        ((1, 1), 1, 7, (24, 1)),
        ((17, 23), 3, 11, (24000, 1001)),
        ((4096, 1), 1001, 19, (25, 1)),
        ((1, 4096), 1001, 2, (30, 1)),
    ],
)
def test_prepared_png_accepts_any_positive_hold_and_exact_studio_rate(
    tmp_path: Path,
    size: tuple[int, int],
    frames: int,
    start_frame: int,
    rate: tuple[int, int],
) -> None:
    source, binding, _ = _verified_png_case(
        tmp_path, *size, frames, start_frame=start_frame
    )
    proof = production_qualification(
        DEFAULT_IMAGE_MOTION,
        binding,
        "cover",
        verified_asset=source,
        delivered_probe=_import_probe(size),
        frame_rate=rate,
    )
    assert proof is not None
    assert proof.version == "21.2.0.6"
    assert proof.binding.record_start == start_frame
    assert proof.binding.record_end == start_frame + frames
    effects = native_effect_records(DEFAULT_IMAGE_MOTION, proof)
    assert [item["Type"] for item in effects] == [59, 22]
    assert [parameter["Parameter ID"] for parameter in effects[0]["Parameters"]] == [
        "dynamicZoomCenter",
        "dynamicZoomScale",
    ]
    assert effects[0]["Parameters"][0]["Key Frames"].keys() == {
        "-86400",
        "-85400",
    }


@pytest.mark.parametrize(
    ("size", "frames", "rate"),
    [((1, 4096), 1, (24, 1)), ((17, 23), 1001, (24000, 1001))],
)
def test_prepared_png_fit_none_accepts_any_positive_hold(
    tmp_path: Path,
    size: tuple[int, int],
    frames: int,
    rate: tuple[int, int],
) -> None:
    source, binding, _ = _verified_png_case(tmp_path, *size, frames)
    motion = {"mode": "none"}
    proof = production_qualification(
        motion,
        binding,
        "contain",
        verified_asset=source,
        delivered_probe=_import_probe(size),
        frame_rate=rate,
    )
    assert proof is not None and proof.version == "21.2.0.6"
    effects = native_effect_records(motion, proof)
    assert effects[0]["Enabled"] is False
    assert effects[1]["Parameters"][0]["Parameter Value"] == 2


@pytest.mark.parametrize("size", [(8193, 1), (1, 8193)])
def test_prepared_png_rejects_geometry_beyond_verified_axis_budget(
    tmp_path: Path, size: tuple[int, int]
) -> None:
    source, binding, _ = _verified_png_case(tmp_path, *size, 1)
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            verified_asset=source,
            delivered_probe=_import_probe(size),
            frame_rate=(24, 1),
        )
        is None
    )


@pytest.mark.parametrize(
    ("rate", "frames"), [((24000, 1001), 72), ((25, 1), 75), ((30, 1), 90)]
)
@pytest.mark.parametrize("size", [(1000, 1000), (1600, 900), (900, 1600)])
def test_default_duration_is_qualified_for_measured_sizes(
    tmp_path: Path, rate: tuple[int, int], frames: int, size: tuple[int, int]
) -> None:
    source, binding, probe = _verified_png_case(tmp_path, *size, frames)
    probe = _import_probe(size)
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            verified_asset=source,
            delivered_probe=probe,
            frame_rate=rate,
        )
        is not None
    )


def test_verified_png_none_supports_measured_static_contain(
    tmp_path: Path,
) -> None:
    source, binding, probe = _verified_png_case(tmp_path, 1000, 1000, 48)
    motion = {"mode": "none"}
    proof = production_qualification(
        motion,
        binding,
        "contain",
        verified_asset=source,
        delivered_probe=probe,
        frame_rate=(24, 1),
    )
    assert proof is not None
    assert admit_motion(motion, binding, proof, framing="contain") == proof
    assert native_effect_records(motion, proof)[0]["Enabled"] is False


@pytest.mark.parametrize(
    ("size", "frames"),
    [((1000, 1000), 48), ((1600, 900), 96), ((900, 1600), 72)],
)
def test_centered_default_covers_verified_square_wide_and_tall_pngs(
    tmp_path: Path, size: tuple[int, int], frames: int
) -> None:
    source, binding, probe = _verified_png_case(tmp_path, *size, frames)
    proof = production_qualification(
        DEFAULT_IMAGE_MOTION,
        binding,
        "cover",
        verified_asset=source,
        delivered_probe=probe,
        frame_rate=(24, 1),
    )
    assert proof is not None
    assert admit_motion(DEFAULT_IMAGE_MOTION, binding, proof, framing="cover") == proof
    assert proof.native_start_center == proof.native_end_center == (0, 0)
    assert proof.native_start_scale == pytest.approx(1 / 1.05)
    assert proof.native_end_scale == pytest.approx(1 / 1.2)


@pytest.mark.parametrize(
    "change",
    [
        "wrong-rate",
        "wrong-resolution",
        "unmeasured-framing",
        "unmeasured-easing",
        "different-probe",
        "stale-source-bytes",
        "unsupported-treatments",
    ],
)
def test_unqualified_png_profile_source_and_motion_remain_fail_closed(
    tmp_path: Path, change: str
) -> None:
    source, binding, probe = _verified_png_case(tmp_path, 1600, 900, 48)
    motion = dict(MOTION)
    framing = "cover"
    frame_rate = (24, 1)
    if change == "wrong-rate":
        frame_rate = (60, 1)
    elif change == "wrong-resolution":
        binding = replace(binding, timeline_width=1280)
    elif change == "unmeasured-framing":
        framing = "contain"
    elif change == "unmeasured-easing":
        motion["easing"] = "ease_in"
    elif change == "different-probe":
        probe["streams"][0]["width"] = 1000
    elif change == "stale-source-bytes":
        source.write_bytes(source.read_bytes() + b"tampered")
    elif change == "unsupported-treatments":
        motion = {"mode": "unsupported"}
    assert (
        production_qualification(
            motion,
            binding,
            framing,
            verified_asset=source,
            delivered_probe=probe,
            frame_rate=frame_rate,
        )
        is None
    )


def test_legacy_video_probe_keeps_bounded_duration_and_geometry_profile(
    tmp_path: Path,
) -> None:
    source, binding, legacy_probe = _verified_png_case(tmp_path, 1600, 900, 48)
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            verified_asset=source,
            delivered_probe=legacy_probe,
            frame_rate=(24, 1),
        )
        is not None
    )
    for frames in (1, 3, 1001):
        changed = replace(binding, record_end=frames)
        assert (
            production_qualification(
                DEFAULT_IMAGE_MOTION,
                changed,
                "cover",
                verified_asset=source,
                delivered_probe=legacy_probe,
                frame_rate=(24, 1),
            )
            is None
        )
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            replace(binding, original_hash=P),
            "cover",
            verified_asset=source,
            delivered_probe=legacy_probe,
            frame_rate=(24, 1),
        )
        is None
    )
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "cover",
            verified_asset=source,
            delivered_probe=legacy_probe,
            frame_rate=(25, 1),
        )
        is None
    )
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            binding,
            "contain",
            verified_asset=source,
            delivered_probe=legacy_probe,
            frame_rate=(24, 1),
        )
        is None
    )
    wide_source, wide_binding, wide_probe = _verified_png_case(tmp_path, 800, 450, 48)
    assert (
        production_qualification(
            DEFAULT_IMAGE_MOTION,
            wide_binding,
            "cover",
            verified_asset=wide_source,
            delivered_probe=wide_probe,
            frame_rate=(24, 1),
        )
        is None
    )


def test_prepared_png_rejects_incompatible_profile_rate_and_treatment(
    tmp_path: Path,
) -> None:
    source, binding, _ = _verified_png_case(tmp_path, 1600, 900, 48)
    probe = _import_probe((1600, 900))
    for rate, motion, framing in (
        ((60, 1), DEFAULT_IMAGE_MOTION, "cover"),
        ((25, 1), DEFAULT_IMAGE_MOTION, "contain"),
        ((24, 1), {"mode": "none"}, "cover"),
        ((24, 1), {**DEFAULT_IMAGE_MOTION, "easing": "ease_in"}, "cover"),
    ):
        assert (
            production_qualification(
                motion,
                binding,
                framing,
                verified_asset=source,
                delivered_probe=probe,
                frame_rate=rate,
            )
            is None
        )


@pytest.mark.parametrize(
    ("size", "rate"),
    [((1920, 1080), (30000, 1001)), ((3840, 2160), (24000, 1001))],
)
def test_extra_quote_background_motion_proof_is_specific_to_studio_2121(
    tmp_path: Path, size: tuple[int, int], rate: tuple[int, int]
) -> None:
    source, binding, _ = _verified_png_case(tmp_path, 1600, 900, 150)
    binding = replace(binding, timeline_width=size[0], timeline_height=size[1])
    options: dict[str, Any] = {
        "verified_asset": source,
        "delivered_probe": _import_probe((1600, 900)),
        "frame_rate": rate,
    }
    assert (
        production_qualification(DEFAULT_IMAGE_MOTION, binding, "cover", **options)
        is None
    )
    proof = production_qualification(
        DEFAULT_IMAGE_MOTION, binding, "cover", quote_background=True, **options
    )
    assert proof is not None and proof.version == "21.2.1.7"
    with pytest.raises(MotionRefusal, match="version"):
        admit_motion(
            DEFAULT_IMAGE_MOTION, binding, proof, framing="cover", version="21.2.0.6"
        )


def test_prepared_png_accepts_recomputed_derivative_provenance(
    tmp_path: Path,
) -> None:
    source, binding, _ = _verified_png_case(tmp_path, 1600, 900, 48)
    proof = production_qualification(
        DEFAULT_IMAGE_MOTION,
        replace(binding, original_hash=P),
        "cover",
        verified_asset=source,
        delivered_probe=_import_probe((1600, 900)),
        frame_rate=(24, 1),
    )
    assert proof is not None and proof.version == "21.2.0.6"


def test_synthetic_qualified_dynamic_metadata_is_exact_and_duration_independent() -> (
    None
):
    assert admit_motion(MOTION, BINDING, PROOF, framing="cover") == PROOF
    effects = native_effect_records(MOTION, PROOF)
    assert [item["Type"] for item in effects] == [59, 22]
    assert effects[0]["Parameters"][0]["Key Frames"] == {
        "-86400": {"Value": [0.0, 0.0], "Variant Type": "POINTF"},
        "-85400": {"Value": [0.03, -0.02], "Variant Type": "POINTF"},
    }
    assert effects[0]["Parameters"][1]["Key Frames"] == {
        "-86400": {"Value": 0.8, "Variant Type": "Double"},
        "-85400": {"Value": 1 / 1.2, "Variant Type": "Double"},
    }
    assert effects[1]["Parameters"][0]["Parameter Value"] == 3
    # Same literal key labels at another *independently qualified* rebuilt length.
    longer = replace(BINDING, record_end=144)
    assert (
        native_effect_records(
            MOTION,
            admit_motion(
                MOTION, longer, replace(PROOF, binding=longer), framing="cover"
            ),
        )
        == effects
    )


def test_explicit_none_is_not_a_fake_dynamic_request() -> None:
    none = {"mode": "none"}
    proof = replace(
        PROOF,
        motion_hash=motion_hash(none),
        focus_proven=False,
        native_start_center=None,
        native_end_center=None,
        native_start_scale=None,
        native_end_scale=None,
    )
    assert admit_motion(none, BINDING, proof, framing="cover") == proof
    effects = native_effect_records(none, proof)
    assert effects[0]["Enabled"] is False
    assert effects[0]["Parameters"][1]["Key Frames"]["-86400"]["Value"] == 0.8


@pytest.mark.parametrize(
    "change",
    [
        {"source_hash": P},
        {"original_hash": P},
        {"source_probe_hash": P},
        {"delivered_probe_hash": P},
        {"compiler_profile_hash": H},
        {"preparation_profile_hash": H},
        {"tool_hash": H},
        {"settings_hash": H},
        {"preparation_binding_hash": H},
        {"record_end": 47},
        {"record_end": 0},
        {"source_end": 2},
        {"timeline_width": 1920},
    ],
)
def test_stale_bytes_profile_duration_or_extent_refuses(change: dict[str, Any]) -> None:
    with pytest.raises(MotionRefusal):
        admit_motion(MOTION, replace(BINDING, **change), PROOF, framing="cover")


@pytest.mark.parametrize(
    "overrides",
    [
        {"edition": "free"},
        {"version": "21.1.1.9"},
        {"route": "manual"},
        {"framing": "contain"},
        {"background": "#204080"},
    ],
)
def test_unqualified_runtime_and_background_refuse(overrides: dict[str, Any]) -> None:
    with pytest.raises(MotionRefusal):
        admit_motion(MOTION, BINDING, PROOF, **{"framing": "cover", **overrides})


@pytest.mark.parametrize(
    "motion_request",
    [
        {**MOTION, "easing": "ease_in"},
        {**MOTION, "end": {"focusX": 0.7, "focusY": 0.35, "scale": 1.1}},
        {**MOTION, "end": {"focusX": 0.65, "focusY": 0.35, "scale": 100.0}},
        {"mode": "none"},
    ],
)
def test_unqualified_setting_change_refuses(motion_request: dict[str, Any]) -> None:
    with pytest.raises(MotionRefusal):
        admit_motion(motion_request, BINDING, PROOF, framing="cover")


@pytest.mark.parametrize(
    "proof_change",
    [
        {"focus_proven": False},
        {"native_end_center": (180.0, -144.0)},
        {"native_end_center": (-0.02, -0.02)},
        {"native_end_center": (0.12, -0.08)},
        {"native_end_center": (0.03, -0.02), "native_end_scale": 1.05},
        {"native_start_scale": 0.5},
        {"native_end_scale": 1.08},
        {"native_end_scale": float("nan")},
        {"native_end_center": None},
        {"source_width": 0},
    ],
)
def test_unqualified_geometry_never_silently_clamps(
    proof_change: dict[str, Any],
) -> None:
    with pytest.raises(MotionRefusal):
        admit_motion(MOTION, BINDING, replace(PROOF, **proof_change), framing="cover")
