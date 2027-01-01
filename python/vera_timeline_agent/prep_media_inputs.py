"""Compose the existing compiler and media preparation for bound Research cuts."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from collections.abc import Callable, Mapping
from fractions import Fraction
from io import BytesIO
from pathlib import Path
from time import monotonic
from typing import Any, cast

from PIL import Image, ImageCms, ImageFilter, ImageOps
from PIL import __version__ as PILLOW_VERSION

from .build_compiler_bridge import invoke_bridge
from .build_jobs import BuildJobError, NeedsAction, publish_immutable_output
from .build_stage_receipt import canonical_json, hash_file
from .generated.contracts.compiler_dependencies_v2_schema import (
    OccurrenceMediaResolutionV2,
    PreparedBlurredCopyStillBackgroundV1,
    PreparedMediaBindingV1,
    PreparedSolidStillBackgroundV1,
    PreparedStillBackgroundV1,
    RationalRate,
    RequestedPreparationRangeV1,
)
from .local_media_import import IMAGE_SUFFIXES, FFmpegDecoder
from .local_media_import_model import DecodedMediaFacts
from .media_preparation import (
    POLICY,
    POLICY_HASH,
    PROFILE,
    PROFILE_HASH,
    MediaPreparationError,
    MediaTools,
    PreparationAuthorization,
    PreparedMedia,
    _assert_under,
    _qualified_tools,
    _reuse,
    _validate,
    file_hash,
    preparation_geometry,
    prepare_media,
    rational,
    wire,
)
from .narration.models import identity_hash
from .native_image_motion import (
    MAX_STILL_EDGE,
    MAX_STILL_PIXELS,
    MAX_STILL_PNG_BYTES,
    _verified_rgb_png_dimensions,
)

Json = dict[str, Any]

_LEGACY_STILL_INTERPRETATION = "one_png_frame_held_at_timeline_rate/v1"
_NORMALIZED_STILL_INTERPRETATION = "one_normalized_png_frame_held_at_timeline_rate/v1"
_SOLID_STILL_INTERPRETATION = "one_solid_contain_png_frame_held_at_timeline_rate/v1"
_BLURRED_STILL_INTERPRETATION = "one_blurred_contain_png_frame_held_at_timeline_rate/v1"


# The blurred copy's look, a VERA choice shown on #1380. Changing either value
# or the recipe below needs a new interpretation version.
_BLUR_SIGMA_PERCENT = 3  # Gaussian sigma, as a share of the frame's short side.
_BLUR_BRIGHTNESS_PERCENT = 60


def _validate_still_background(background: PreparedStillBackgroundV1) -> None:
    mode = background.get("mode") if isinstance(background, dict) else None
    blurred = mode == "blurred_copy"
    if (
        not isinstance(background, dict)
        or mode not in ("solid", "blurred_copy")
        or set(background) - {"color"} != {"mode", "width", "height"}
        or ("color" in background) == blurred
        or (
            background["mode"] == "solid"
            and (
                not isinstance(background["color"], str)
                or re.fullmatch(r"#[0-9a-f]{6}", background["color"]) is None
            )
        )
        or type(background.get("width")) is not int
        or type(background.get("height")) is not int
        or not 1 <= background["width"] <= MAX_STILL_EDGE
        or not 1 <= background["height"] <= MAX_STILL_EDGE
        or background["width"] * background["height"] > MAX_STILL_PIXELS
    ):
        raise MediaPreparationError(
            "invalid_still_background",
            "invalid blurred canvas" if blurred else "invalid solid canvas",
        )


def _contain_size(source: tuple[int, int], canvas: tuple[int, int]) -> tuple[int, int]:
    """Largest whole-image size inside the canvas, rounding half up."""
    (sw, sh), (width, height) = source, canvas
    if sw * height >= sh * width:
        return width, max(1, (2 * sh * width + sw) // (2 * sw))
    return max(1, (2 * sw * height + sh) // (2 * sh)), height


def _paste_centered(canvas: Image.Image, image: Image.Image) -> None:
    """Center the image, with odd padding at the end."""
    canvas.paste(
        image,
        ((canvas.width - image.width) // 2, (canvas.height - image.height) // 2),
    )


def _solid_contain(
    image: Image.Image, background: PreparedSolidStillBackgroundV1
) -> Image.Image:
    """Fit normalized RGB pixels, rounding half up, with odd padding at end."""
    _validate_still_background(background)
    canvas = Image.new(
        "RGB", (background["width"], background["height"]), background["color"]
    )
    size = _contain_size(image.size, canvas.size)
    if image.size != size:
        image = image.resize(size, Image.Resampling.LANCZOS)
    _paste_centered(canvas, image)
    return canvas


def _blurred_cover(image: Image.Image, width: int, height: int) -> Image.Image:
    """Fill the canvas with a blurred, darkened copy of the image.

    The copy is drawn wider than the canvas by the blur's reach and trimmed
    afterwards, so no canvas pixel is blurred from beyond the picture's edge.
    """
    sigma = max(1, (_BLUR_SIGMA_PERCENT * min(width, height) + 50) // 100)
    margin = 3 * sigma
    wide, high = width + 2 * margin, height + 2 * margin
    sw, sh = image.size
    # Crop in source pixels first: enlarging a whole 8000x10 strip to cover the
    # frame would need an enormous intermediate picture.
    crop_width, crop_height = min(sw, sh * wide / high), min(sh, sw * high / wide)
    left, top = (sw - crop_width) / 2, (sh - crop_height) / 2
    copy = image.resize(
        (wide, high),
        Image.Resampling.BICUBIC,
        box=(left, top, min(sw, left + crop_width), min(sh, top + crop_height)),
    )
    copy = copy.filter(ImageFilter.GaussianBlur(sigma))
    copy = copy.crop((margin, margin, margin + width, margin + height))
    levels = [(value * _BLUR_BRIGHTNESS_PERCENT + 50) // 100 for value in range(256)]
    return copy.point(levels * 3)


def _blurred_contain(
    image: Image.Image, background: PreparedBlurredCopyStillBackgroundV1
) -> Image.Image:
    """Show the image whole over a blurred copy of itself, never enlarging it."""
    _validate_still_background(background)
    canvas_size = background["width"], background["height"]
    size = _contain_size(image.size, canvas_size)
    sharp = image
    if size[0] < image.width or size[1] < image.height:
        sharp = image.resize(size, Image.Resampling.LANCZOS)
    if sharp.size == canvas_size:
        return sharp.copy()
    canvas = _blurred_cover(image, *canvas_size)
    _paste_centered(canvas, sharp)
    return canvas


def _still_on_background(
    image: Image.Image, background: PreparedStillBackgroundV1
) -> Image.Image:
    if background["mode"] == "blurred_copy":
        return _blurred_contain(image, background)
    return _solid_contain(image, background)


def _still_preparation_key(
    inputs: Json, *, reuse_original: bool, background: PreparedStillBackgroundV1 | None
) -> str:
    """Finalize the versioned receipt inputs before hashing the preparation."""
    if not reuse_original:
        inputs["normalizerVersion"] = PILLOW_VERSION
    if background is not None:
        inputs["stillBackground"] = background
    return identity_hash(inputs)


def _still_probe(codec: str, width: int, height: int) -> Json:
    return {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": codec,
        "width": width,
        "height": height,
        "frames": 1,
    }


def _image_orientation(
    raw: bytes,
    facts: DecodedMediaFacts,
    source_probe: Json,
    *,
    allow_opaque_alpha: bool = False,
) -> int:
    if (
        max(facts.width, facts.height) > MAX_STILL_EDGE
        or facts.width * facts.height > MAX_STILL_PIXELS
    ):
        raise MediaPreparationError(
            "unsupported_dimensions",
            f"stills must fit {MAX_STILL_EDGE} pixels per edge "
            f"and {MAX_STILL_PIXELS} total",
        )
    codec = source_probe["codec"]
    # Pillow reads some 16-bit RGB PNGs into its 8-bit RGB mode.
    if codec == "png" and (len(raw) < 29 or raw[12:16] != b"IHDR" or raw[24] != 8):
        raise MediaPreparationError(
            "unsupported_profile", "PNG must use 8-bit channel precision"
        )

    try:
        with Image.open(BytesIO(raw), formats=["PNG", "JPEG"]) as image:
            expected_format = "PNG" if codec == "png" else "JPEG"
            if image.format != expected_format or image.size != (
                facts.width,
                facts.height,
            ):
                raise MediaPreparationError(
                    "source_hash_mismatch",
                    "still dimensions or format differ from import",
                )
            if getattr(image, "n_frames", 1) != 1:
                raise MediaPreparationError(
                    "unsupported_profile", "animated stills are unsupported"
                )
            opaque_capture = (
                allow_opaque_alpha
                and image.mode == "RGBA"
                and image.getchannel("A").getextrema() == (255, 255)
            )
            if (
                image.mode != "RGB" and not opaque_capture
            ) or "transparency" in image.info:
                raise MediaPreparationError(
                    "unsupported_profile",
                    "still must be opaque RGB (alpha, grayscale, indexed and CMYK)",
                )
            orientation = image.getexif().get(274, 1)
            if type(orientation) is not int or orientation not in range(1, 9):
                raise MediaPreparationError(
                    "unsupported_orientation", "EXIF orientation is outside 1..8"
                )
            if codec == "png" and not {"icc_profile", "srgb"}.intersection(image.info):
                gamma = image.info.get("gamma", 0.45455)
                srgb_chromaticity = (0.3127, 0.329, 0.64, 0.33, 0.30, 0.60, 0.15, 0.06)
                chromaticity = image.info.get("chromaticity", srgb_chromaticity)
                if abs(gamma - 0.45455) > 0.00005 or any(
                    abs(actual - expected) > 0.00005
                    for actual, expected in zip(
                        chromaticity, srgb_chromaticity, strict=True
                    )
                ):
                    raise MediaPreparationError(
                        "unsupported_profile",
                        "non-sRGB PNG color requires an RGB ICC profile",
                    )
    except (OSError, ValueError) as error:
        raise MediaPreparationError(
            "invalid_still", "still metadata cannot be read"
        ) from error
    return orientation


def _normalize_still(
    raw: bytes, destination: Path, background: PreparedStillBackgroundV1 | None = None
) -> None:
    """Apply EXIF orientation and embedded color before encoding RGB PNG."""
    try:
        with Image.open(BytesIO(raw), formats=["PNG", "JPEG"]) as image:
            ImageOps.exif_transpose(image, in_place=True)
            output = image.convert("RGB") if image.mode == "RGBA" else image
            if "icc_profile" in image.info:
                icc = image.info["icc_profile"]
                if not isinstance(icc, bytes) or not icc:
                    raise MediaPreparationError(
                        "unsupported_profile", "still has an invalid ICC profile"
                    )
                try:
                    profile = ImageCms.ImageCmsProfile(BytesIO(icc))
                    if profile.profile.xcolor_space != "RGB ":
                        raise MediaPreparationError(
                            "unsupported_profile", "still ICC profile must be RGB"
                        )
                    converted = ImageCms.profileToProfile(
                        output,
                        profile,
                        ImageCms.createProfile("sRGB"),
                        outputMode="RGB",
                    )
                    if converted is None:
                        raise MediaPreparationError(
                            "unsupported_profile",
                            "still ICC profile conversion returned no image",
                        )
                    output = converted
                except (ImageCms.PyCMSError, OSError, TypeError, ValueError) as error:
                    raise MediaPreparationError(
                        "unsupported_profile", "still ICC profile conversion failed"
                    ) from error
            if background is not None:
                output = _still_on_background(output, background)
            output.info.clear()
            output.save(destination, format="PNG")
    except (OSError, ValueError) as error:
        raise MediaPreparationError(
            "decode_or_tool_failure", "still normalization failed"
        ) from error


def _verify_still_output(
    path: Path, width: int, height: int, tools: MediaTools
) -> tuple[str, Json]:
    output_hash = file_hash(path)
    probe = _still_probe("png", width, height)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
    except (OSError, ValueError) as error:
        raise MediaPreparationError(
            "output_verification_failed", "normalized still is not a decodable PNG"
        ) from error
    finally:
        os.close(fd)
    if (
        facts.probe_hash != identity_hash(probe)
        or (facts.width, facts.height) != (width, height)
        or _verified_rgb_png_dimensions(path, output_hash, probe) != (width, height)
        or file_hash(path) != output_hash
    ):
        raise MediaPreparationError(
            "output_verification_failed", "normalized still is not strict RGB PNG"
        )
    return output_hash, probe


def _sound_stream(descriptor: Json) -> int | None:
    """Legacy descriptors used stream 1; only a verified empty map is silent."""
    frame_map = descriptor["sourceFrameMap"]
    if "sourceAudioStreamMappings" not in frame_map:
        return 1
    mappings = frame_map["sourceAudioStreamMappings"]
    if not isinstance(mappings, list):
        raise ValueError("Unexpected Research audio stream mapping")
    if not mappings:
        return None
    if len(mappings) != 1 or mappings[0]["streamIndex"] != 1:
        raise ValueError("Unexpected Research audio stream mapping")
    return 1


def _reuse_cut(
    source: Path,
    descriptor: Json,
    requested_range: Json,
    target_rate: Json,
    root: Path,
    tools: MediaTools,
) -> PreparedMedia | None:
    """Reuse a verified derivative without requalifying installed encoders."""
    expected = {
        "mediaReferenceId": descriptor["mediaReferenceId"],
        "sourceSnapshot": descriptor["sourceSnapshot"],
        "sourceFrameMap": descriptor["sourceFrameMap"],
        "videoStreamIndex": 0,
        "audioStreamIndex": _sound_stream(descriptor),
        "requestedRange": requested_range,
        "targetRate": target_rate,
    }
    for path in sorted((root / "published").glob("*/receipt.json")):
        record = read_json_object(path)
        inputs = record["inputs"]
        if any(inputs.get(key) != value for key, value in expected.items()):
            continue
        profile = inputs["profile"]
        tool_hash = profile["toolHash"]
        if profile != {
            "policyHash": POLICY_HASH,
            "profileHash": PROFILE_HASH,
            "toolHash": tool_hash,
            "profileVersion": PROFILE["version"],
        }:
            continue
        if path.parent.name != identity_hash(inputs).removeprefix("sha256:"):
            raise ValueError("Prepared Research media has a different cache key")
        try:
            _qualified_tools(tool_hash)
        except MediaPreparationError as error:
            # A newer qualification retires the one this clip was made under.
            # Prepare it again; prepare_media still refuses unqualified tools.
            if error.code != "unqualified_tools":
                raise
            continue
        authorization = PreparationAuthorization(
            "prep-media-project-local", (root.parent,), root, tool_hash
        )
        return _reuse(path.parent, source, inputs, authorization, tools)
    return None


def prepare_still_media(
    source_path: Path,
    descriptor: OccurrenceMediaResolutionV2,
    requested_range: RequestedPreparationRangeV1,
    target_rate: RationalRate,
    *,
    authorization: PreparationAuthorization,
    tools: MediaTools | None = None,
    verify_only: bool = False,
    still_background: PreparedStillBackgroundV1 | None = None,
    preserve_coordinates: bool = False,
) -> PreparedMedia:
    """Prepare one imported still while keeping the delivered asset strict RGB PNG."""
    tools = tools or MediaTools()
    _validate(descriptor, "OccurrenceMediaResolutionV2")
    _validate(requested_range, "RequestedPreparationRangeV1")
    _validate(target_rate, "RationalRate")
    if (
        not isinstance(authorization, PreparationAuthorization)
        or not authorization.reference
        or authorization.profile_hash != PROFILE_HASH
        or authorization.policy_hash != POLICY_HASH
        or type(authorization.allow_conversion) is not bool
        or type(authorization.minimum_free_bytes) is not int
        or authorization.minimum_free_bytes < 0
    ):
        raise MediaPreparationError("invalid_authorization", "invalid still policy")

    if still_background is not None:
        _validate_still_background(still_background)
    source = _assert_under(source_path, authorization.read_roots)
    target = rational(target_rate, positive=True)
    frame_time = Fraction(target.denominator, target.numerator)
    snapshot = descriptor["sourceSnapshot"]
    frame_map = descriptor["sourceFrameMap"]
    bounds = descriptor["logicalSourceBounds"]
    if (
        (
            snapshot["system"] != "local_import"
            and not (
                snapshot["system"] == "captured_frame"
                and descriptor.get("selectedPage")
            )
        )
        or source.suffix.lower() not in IMAGE_SUFFIXES
        or bounds["startFrame"] != 0
        or bounds["endFrame"] != 1
        or rational(bounds["frameRate"], positive=True) != target
        or descriptor["occurrenceSourceInFrame"] != 0
        or descriptor["selectedSourceRange"] is not None
        or frame_map["packageFrameZeroLogicalFrame"] != 0
        or rational(frame_map["packageVideoPtsOrigin"]) != 0
        or rational(frame_map["loggedTimeAtPackageFrameZero"]) != 0
        or rational(frame_map["decodedPackageFrameRate"], positive=True) != target
        or frame_map["decodedPackageFrameCount"] != 1
        or rational(frame_map["packageVideoTimeBase"], positive=True) != frame_time
        or frame_map["sourceAudioStreamMappings"]
        or requested_range["sourceInFrame"] != 0
        or rational(requested_range["duration"], positive=True) != frame_time
        or rational(requested_range["preHandle"]) != 0
        or rational(requested_range["postHandle"]) != 0
    ):
        raise MediaPreparationError(
            "invalid_still_mapping", "still must bind exactly one frame at target rate"
        )

    fingerprint = tools.fingerprint()
    tool_hash = identity_hash(fingerprint)
    if tool_hash != authorization.tool_hash:
        raise MediaPreparationError("invalidated_tools", "tool fingerprint changed")
    _qualified_tools(tool_hash)

    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
            raise MediaPreparationError(
                "unsafe_media", "regular singly linked still required"
            )
        if before.st_size > MAX_STILL_PNG_BYTES:
            raise MediaPreparationError(
                "unsupported_dimensions", "still exceeds file limit"
            )
        chunks: list[bytes] = []
        offset = 0
        while offset < before.st_size:
            chunk = os.pread(fd, min(1024 * 1024, before.st_size - offset), offset)
            if not chunk:
                raise MediaPreparationError(
                    "changed_media", "still truncated during verification"
                )
            chunks.append(chunk)
            offset += len(chunk)
        raw = b"".join(chunks)
        source_hash = "sha256:" + hashlib.sha256(raw).hexdigest()
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            fd, "image"
        )
        after = os.fstat(fd)
        current = os.stat(source, follow_symlinks=False)

        def identity(item: os.stat_result) -> tuple[int, int, int, int, int]:
            return (
                item.st_dev,
                item.st_ino,
                item.st_size,
                item.st_mtime_ns,
                item.st_ctime_ns,
            )

        if identity(before) != identity(after) or identity(after) != identity(current):
            raise MediaPreparationError(
                "changed_media", "still changed during verification"
            )
    except (OSError, ValueError) as error:
        raise MediaPreparationError(
            "invalid_still", "still import probe failed"
        ) from error
    finally:
        os.close(fd)

    source_probe: Json | None = None
    for codec in ("png", "mjpeg"):
        candidate = _still_probe(codec, facts.width, facts.height)
        if facts.probe_hash == identity_hash(candidate):
            source_probe = candidate
            break
    if facts.kind != "image" or source_probe is None:
        raise MediaPreparationError(
            "source_hash_mismatch", "image import facts do not match PNG/JPEG source"
        )
    probe_hash = identity_hash(source_probe)
    orientation = _image_orientation(
        raw, facts, source_probe, allow_opaque_alpha=preserve_coordinates
    )
    if preserve_coordinates and orientation != 1:
        raise NeedsAction("The saved spotlight picture has rotated pixel coordinates.")
    dimensions_from_probe = (facts.width, facts.height)
    displayed_size = (
        dimensions_from_probe[::-1] if orientation >= 5 else dimensions_from_probe
    )
    dimensions = _verified_rgb_png_dimensions(source, source_hash, source_probe)
    strict_source = orientation == 1 and dimensions == dimensions_from_probe
    if (
        snapshot["contentHash"] != source_hash
        or snapshot["probeHash"] != probe_hash
        or frame_map["probeHash"] != probe_hash
        or frame_map["descriptorHash"]
        != identity_hash({"snapshot": snapshot, "probe": source_probe})
        or file_hash(source) != source_hash
        or identity_hash(tools.fingerprint()) != tool_hash
    ):
        raise MediaPreparationError(
            "source_hash_mismatch", "PNG import facts or source bytes differ"
        )
    page = descriptor.get("selectedPage")
    if page is not None and (
        page["rasterDigest"] != source_hash
        or (page["width"], page["height"]) != dimensions_from_probe
        or source_probe != _still_probe("png", facts.width, facts.height)
    ):
        raise MediaPreparationError(
            "source_hash_mismatch", "selected Page raster differs from qualified PNG"
        )
    reuse_original = strict_source and still_background is None
    if not reuse_original and not authorization.allow_conversion:
        raise MediaPreparationError(
            "conversion_needed", "still requires normalization to strict RGB PNG"
        )

    profile = {
        "policyHash": POLICY_HASH,
        "profileHash": PROFILE_HASH,
        "toolHash": tool_hash,
        "profileVersion": PROFILE["version"],
    }
    interpretation = (
        _LEGACY_STILL_INTERPRETATION
        if reuse_original
        else _NORMALIZED_STILL_INTERPRETATION
    )
    if still_background is not None:
        interpretation = (
            _BLURRED_STILL_INTERPRETATION
            if still_background["mode"] == "blurred_copy"
            else _SOLID_STILL_INTERPRETATION
        )
        displayed_size = (still_background["width"], still_background["height"])
    inputs: Json = {
        "mediaReferenceId": descriptor["mediaReferenceId"],
        "sourceSnapshot": snapshot,
        "sourceFrameMap": frame_map,
        "videoStreamIndex": 0,
        "audioStreamIndex": None,
        "requestedRange": requested_range,
        "targetRate": wire(target),
        "profile": profile,
        "stillInterpretation": interpretation,
        "authorizationReference": authorization.reference,
    }
    if page is not None:
        inputs["selectedPage"] = page
    key = _still_preparation_key(
        inputs, reuse_original=reuse_original, background=still_background
    )
    geometry = preparation_geometry(
        source_rate=target,
        target_rate=target,
        origin_frame=0,
        lower_frame=0,
        upper_frame=1,
        in_frame=0,
        duration=frame_time,
    )
    mapping: Json = {
        "sourceOrigin": frame_map["loggedTimeAtPackageFrameZero"],
        "deliveredOrigin": wire(Fraction(0)),
        "sourceRate": wire(target),
        "deliveredRate": wire(target),
        "sourceFrameMap": frame_map,
    }
    mapping["mappingHash"] = identity_hash(mapping)

    root = _assert_under(authorization.write_root, (authorization.write_root,))
    published_root = root / "published"
    published = published_root / key.removeprefix("sha256:")
    receipt_path = _assert_under(published / "receipt.json", (root,))
    delivered_path = (
        source if reuse_original else _assert_under(published / "picture.png", (root,))
    )
    reused = receipt_path.exists()
    if verify_only and not reused:
        raise MediaPreparationError("missing_receipt", "still receipt missing")
    if not reused:
        root.mkdir(parents=True, exist_ok=True)

    output_bytes = None
    if reuse_original:
        delivered_hash, delivered_probe = source_hash, source_probe
    elif reused:
        if not delivered_path.is_file():
            raise MediaPreparationError(
                "missing_receipt", "normalized still output missing"
            )
        delivered_hash, delivered_probe = _verify_still_output(
            delivered_path, *displayed_size, tools
        )
    else:
        with tempfile.TemporaryDirectory(prefix=".still-", dir=root) as attempt:
            temporary = Path(attempt) / "picture.png"
            _normalize_still(raw, temporary, still_background)
            delivered_hash, delivered_probe = _verify_still_output(
                temporary, *displayed_size, tools
            )
            output_bytes = temporary.read_bytes()

    binding = cast(
        PreparedMediaBindingV1,
        {
            "requirementKey": key,
            "mode": "verified_reuse" if reuse_original else "derived_cfr",
            "originalSource": {
                "mediaReferenceId": descriptor["mediaReferenceId"],
                "contentHash": source_hash,
                "probeHash": probe_hash,
            },
            "targetRate": wire(target),
            "requestedRange": requested_range,
            "profile": profile,
            "timeMapping": mapping,
            "verification": {
                "deliveredHash": delivered_hash,
                "probeHash": identity_hash(delivered_probe),
                "decodedFrameCount": 1,
                "decodedFrameRate": wire(target),
                "videoTimeBase": wire(frame_time),
                "sourceAudio": {
                    "status": "not_applicable",
                    "offset": None,
                    "maxDrift": None,
                    "sampleRate": None,
                },
            },
            "authorizationReference": authorization.reference,
            "artifactLocator": (
                f"still:sha256:{source_hash.removeprefix('sha256:')}"
                if reuse_original
                else delivered_path.as_uri()
            ),
        },
    )
    if page is not None:
        binding["selectedPage"] = page
    commands: list[list[str]] = []
    if not reuse_original:
        commands = [
            [
                "Pillow",
                PILLOW_VERSION,
                "EXIF transpose",
                "RGB to sRGB if profiled",
                "RGB PNG",
            ]
        ]
        if still_background is not None:
            binding["stillBackground"] = still_background
            commands[0].extend(
                [
                    *(
                        [
                            "blurred contain LANCZOS centered never enlarged/v1",
                            f"sigma {_BLUR_SIGMA_PERCENT}% of short side",
                            f"brightness {_BLUR_BRIGHTNESS_PERCENT}%",
                        ]
                        if still_background["mode"] == "blurred_copy"
                        else [
                            "solid contain LANCZOS centered/v1",
                            still_background["color"],
                        ]
                    ),
                    str(still_background["width"]),
                    str(still_background["height"]),
                ]
            )
        binding["derivation"] = {
            "method": "cfr_sample/v1",
            "sourceHash": source_hash,
            "outputHash": delivered_hash,
            "toolHash": tool_hash,
            "profileHash": PROFILE_HASH,
            "commandHash": identity_hash(commands),
        }
    _validate(binding, "PreparedMediaBindingV1")
    evidence: Json = {
        "version": interpretation,
        "sourceProbeHash": probe_hash,
        "strictPng": {
            "sourceHash": delivered_hash,
            "width": displayed_size[0],
            "height": displayed_size[1],
            "decodedFrameCount": 1,
        },
    }
    if not reuse_original:
        evidence["orientation"] = orientation
    if still_background is not None:
        evidence["stillBackground"] = still_background
    record: Json = {
        "recordVersion": "authoring-media-preparation/v1",
        "requirementKey": key,
        "inputs": inputs,
        "binding": binding,
        "sourceProbe": source_probe,
        "deliveredProbe": delivered_probe,
        "tools": fingerprint,
        "profile": PROFILE,
        "policy": POLICY,
        "commands": commands,
        "audio": None,
        "geometry": {
            "packageStart": wire(geometry.start),
            "packageEnd": wire(geometry.end),
            "requiredExclusiveLogicalFrame": geometry.required_end_frame,
            "sourceCoverSurplus": wire(geometry.cover_surplus),
            "terminalQuantization": wire(geometry.terminal_quantization),
            "selectedPackageFrames": [geometry.selected_package_frame(0)],
        },
        "stillEvidence": evidence,
    }
    if not reused:
        raw_receipt = canonical_json(record)
        needed = len(raw_receipt) + (
            len(output_bytes) if output_bytes is not None else 0
        )
        if shutil.disk_usage(root).free < needed + authorization.minimum_free_bytes:
            raise MediaPreparationError(
                "insufficient_disk", "still preparation exceeds free-space reserve"
            )
        published_root.mkdir(exist_ok=True)
        published.mkdir(exist_ok=True)
        try:
            if output_bytes is not None:
                publish_immutable_output(delivered_path, output_bytes)
            publish_immutable_output(receipt_path, raw_receipt)
        except BuildJobError as error:
            raise MediaPreparationError(
                "published_conflict", "still preparation publication differs"
            ) from error
    if (
        read_json_object(receipt_path) != record
        or file_hash(delivered_path) != delivered_hash
        or file_hash(source) != source_hash
    ):
        raise MediaPreparationError("published_conflict", "still preparation differs")
    return PreparedMedia(binding, receipt_path, delivered_path, None, reused)


def prepare_cut_inputs(
    script: Path,
    dependencies: Json,
    cut_sources: Mapping[str, Path],
    preparation_paths: dict[str, str],
    media_root: Path,
    *,
    tools: MediaTools,
    needs: Json | None = None,
    report: Callable[[str, bool, float], None] | None = None,
) -> dict[str, tuple[Path, PreparedMedia]]:
    """Prepare bindings for the source ranges selected by the compiler."""
    descriptors = {
        item["payloadId"]: item for item in dependencies["occurrenceResolutions"]
    }
    needs = needs or compiler_media_needs(script, dependencies, media_root)
    dependencies["timeline"]["durationFrames"] = needs["durationFrames"]
    if not cut_sources:
        return {}
    root = media_root / "Prepared Clips"
    authorization = None
    prepared = {item["requirementKey"]: item for item in dependencies["preparedMedia"]}
    delivery: dict[str, tuple[Path, PreparedMedia]] = {}
    pending = set(cut_sources)
    for need in needs["requirements"]:
        payload_id = need["payloadId"]
        if payload_id not in cut_sources:
            continue
        if need["sourceSufficiency"] != "sufficient" or payload_id not in pending:
            raise ValueError("Research placement has no unique sufficient source range")
        pending.remove(payload_id)
        descriptor = descriptors[payload_id]
        started = monotonic()
        source = cut_sources[payload_id]
        target = dependencies["timeline"]["frameRate"]
        result = _reuse_cut(
            source, descriptor, need["requestedRange"], target, root, tools
        )
        if result is None:
            authorization = authorization or PreparationAuthorization(
                "prep-media-project-local",
                (media_root,),
                root,
                identity_hash(tools.fingerprint()),
            )
            result = prepare_media(
                source,
                cast(OccurrenceMediaResolutionV2, descriptor),
                need["requestedRange"],
                target,
                authorization=authorization,
                video_stream_index=0,
                audio_stream_index=_sound_stream(descriptor),
                tools=tools,
            )
        binding = result.binding
        if binding != read_json_object(result.receipt_path)["binding"]:
            raise ValueError("Prepared Research media belongs to a different locator")
        key = binding["requirementKey"]
        descriptor["preparedMediaRequirementKey"] = key
        prepared[key] = binding
        delivery[key] = (source, result)
        preparation_paths[key] = str(result.receipt_path)
        if report is not None:
            report(payload_id, result.reused, monotonic() - started)
    if pending:
        raise ValueError("Compiler did not plan every Research cut")
    dependencies["preparedMedia"] = list(prepared.values())
    return delivery


def compiler_media_needs(script: Path, dependencies: Json, media_root: Path) -> Json:
    """Ask the pinned compiler which bound source ranges this script needs."""
    with tempfile.TemporaryDirectory(prefix=".needs-", dir=media_root) as attempt:
        plan_input = Path(attempt) / "compiler-dependencies.json"
        plan_input.write_bytes(canonical_json(dependencies))
        return invoke_bridge("needs", script, plan_input).needs


def frozen_still_background(dependencies: Json) -> Json | None:
    """The frozen background VERA bakes into whole images; black needs none."""
    frozen = dependencies.get("authoringDefaults", {}).get("imageBackground", {})
    return frozen if frozen.get("mode") in ("solid", "blurred_copy") else None


def planned_still_backgrounds(
    needs: Json,
    dependencies: Json,
    rows: list[tuple[Json, Json]],
) -> dict[str, PreparedStillBackgroundV1]:
    """Preflight all occurrences before any still is prepared.

    Local still preparation replaces incoming keys, including null keys, so
    compare both the incoming key and the actual base preparation identity.
    """
    frozen = frozen_still_background(dependencies)
    if frozen is None:
        return {}
    supported = {id(item) for item, _ in rows}
    backgrounds: dict[str, PreparedStillBackgroundV1] = {}
    groups: dict[tuple[str, str], bool] = {}

    def check(group: tuple[str, str], whole: bool) -> None:
        if group in groups and groups[group] != whole:
            raise NeedsAction(
                "an image is used both whole and filled; give it one framing"
            )
        groups[group] = whole

    for item in needs["requirements"]:
        intent = item.get("stillIntent", {})
        if not isinstance(intent, dict) or (
            id(item) in supported
            and intent.get("framingPolicy") not in {"contain", "cover", "native"}
        ):
            raise BuildJobError("missing or invalid compiler still intent")
        background = intent.get("background")
        whole = intent.get("framingPolicy") == "contain"
        if whole:
            if set(intent) != {"framingPolicy", "background"} or background != frozen:
                raise BuildJobError(
                    "compiler still intent differs from frozen background"
                )
            if id(item) not in supported:
                raise NeedsAction(
                    "contained still requires a supported local image preparation"
                )
            canvas = cast(
                PreparedStillBackgroundV1,
                {
                    **background,
                    "width": dependencies["timeline"]["width"],
                    "height": dependencies["timeline"]["height"],
                },
            )
            _validate_still_background(canvas)
            backgrounds[item["payloadId"]] = canvas
        elif intent and (
            set(intent) != {"framingPolicy"}
            or intent.get("framingPolicy") not in {"cover", "native"}
        ):
            raise BuildJobError("unexpected background on non-contained still")
        key = item.get("requirementKey")
        if key is not None:
            check(("incoming", key), whole)

    for item, descriptor in rows:
        base = identity_hash(
            {
                "mediaReferenceId": descriptor["mediaReferenceId"],
                "sourceSnapshot": descriptor["sourceSnapshot"],
                "sourceFrameMap": descriptor["sourceFrameMap"],
                "requestedRange": item["requestedRange"],
            }
        )
        check(("base", base), item["payloadId"] in backgrounds)
    return backgrounds


def prepare_still_inputs(
    needs: Json,
    dependencies: Json,
    media_paths: Json,
    preparation_paths: dict[str, str],
    media_root: Path,
    *,
    tools: MediaTools,
    report: Callable[[str], None] | None = None,
) -> dict[str, tuple[Path, PreparedMedia]]:
    """Bind selected project-local PNG stills using the compiler's exact ranges."""
    descriptors: dict[str, list[Json]] = {}
    for descriptor in dependencies["occurrenceResolutions"]:
        descriptors.setdefault(descriptor["payloadId"], []).append(descriptor)

    authorization: PreparationAuthorization | None = None
    prepared: dict[str, PreparedMediaBindingV1] = {
        item["requirementKey"]: item for item in dependencies["preparedMedia"]
    }
    delivery: dict[str, tuple[Path, PreparedMedia]] = {}
    seen: set[str] = set()
    root = media_root / "Prepared Stills"
    rows: list[tuple[Json, Json]] = []
    sources: dict[str, Path] = {}
    for need in needs["requirements"]:
        payload_id = need["payloadId"]
        matches = descriptors.get(payload_id, [])
        if len(matches) != 1:
            continue
        descriptor = matches[0]
        if descriptor["mediaReferenceId"] != need["mediaReferenceId"] or (
            descriptor["sourceSnapshot"]["system"] != "local_import"
            and not (
                descriptor["sourceSnapshot"]["system"] == "captured_frame"
                and descriptor.get("selectedPage")
            )
        ):
            continue
        locator = media_paths.get(f"source:{descriptor['mediaReferenceId']}")
        if not isinstance(locator, str) or not Path(locator).is_absolute():
            continue
        source = Path(locator)
        if source.suffix.lower() not in IMAGE_SUFFIXES:
            continue
        if payload_id in seen:
            raise ValueError("Compiler planned a local still more than once")
        seen.add(payload_id)
        if need["sourceSufficiency"] != "sufficient":
            raise ValueError(
                "Local still does not cover the compiler's requested range"
            )
        rows.append((need, descriptor))
        sources[payload_id] = source

    backgrounds = planned_still_backgrounds(needs, dependencies, rows)
    spotlight_ids = {
        item["payloadId"] for item in dependencies.get("pageSpotlights", [])
    }
    for need, descriptor in rows:
        payload_id = need["payloadId"]
        source = sources[payload_id]
        if authorization is None:
            authorization = PreparationAuthorization(
                "prep-media-project-local",
                (media_root,),
                root,
                identity_hash(tools.fingerprint()),
            )
        started = monotonic()
        result = prepare_still_media(
            source,
            cast(OccurrenceMediaResolutionV2, descriptor),
            cast(RequestedPreparationRangeV1, need["requestedRange"]),
            cast(RationalRate, dependencies["timeline"]["frameRate"]),
            authorization=authorization,
            tools=tools,
            still_background=backgrounds.get(payload_id),
            preserve_coordinates=payload_id in spotlight_ids,
        )
        binding = result.binding
        if binding != read_json_object(result.receipt_path)["binding"]:
            raise ValueError("Prepared still belongs to a different source binding")
        key = binding["requirementKey"]
        descriptor["preparedMediaRequirementKey"] = key
        prepared[key] = binding
        previous = delivery.get(key)
        if previous is not None and previous[0] != source:
            raise ValueError("Shared still preparation has conflicting source paths")
        delivery[key] = (source, result)
        preparation_paths[key] = str(result.receipt_path)
        if report is not None:
            status = "reused" if result.reused else "prepared"
            report(f"Still {payload_id}: {status} ({monotonic() - started:.2f}s)")

    dependencies["preparedMedia"] = list(prepared.values())
    return delivery


def read_json_object(path: Path) -> Json:
    hash_file(path)
    value = json.loads(path.read_bytes())
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain a JSON object")
    return value
