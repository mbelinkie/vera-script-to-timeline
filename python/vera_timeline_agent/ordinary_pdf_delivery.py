"""Verify path-free ordinary PDF compiler bindings against frozen local media.

This is a read-only consumer, not an authorization or rendering port. The
snapshot owner must already have selected and authorized the exact Page.
"""

from __future__ import annotations

import json
import struct
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .build_jobs import BuildJobError
from .build_stage_receipt import hash_file

_PREFIX = "ordinary-pdf:"
_PNG = b"\x89PNG\r\n\x1a\n"
_MAX_PNG = 32 * 1024 * 1024
_MAX_MANIFEST = 1024 * 1024


def _drawn_from(pin: Mapping[str, Any]) -> tuple[dict[str, Any], int, dict[str, int]]:
    """The adapter's own pin, page number and pixel grid for one frozen pin."""
    selected = pin["selectedPage"]
    size = {"width": selected["width"], "height": selected["height"]}
    if selected.get("kind") == "research_saved_page":
        exact = {
            "researchProjectId": selected["researchProjectId"],
            "sourceId": selected["sourceId"],
            "savedPageId": selected["savedPageId"],
            "digest": selected["savedPageDigest"],
        }
        # Its registered still is a small overview; frames use the joined strips.
        size = {"width": selected["pictureWidth"], "height": selected["pictureHeight"]}
        return {"projectId": pin["projectId"], "savedPagePin": exact}, 1, size
    representation = {
        key: pin[key]
        for key in ("manifestDigest", "rasterArtifactId", "pdfArtifactId", "pdfDigest")
    }
    if selected.get("kind") == "research_page_revision":
        research = {
            **representation,
            "source": selected,
            "pageIndex": pin["pageIndex"],
        }
        expected = {"projectId": pin["projectId"], "researchPin": research}
    else:
        expected = {
            **representation,
            "projectId": pin["projectId"],
            "captureId": selected["captureId"],
            "revisionId": selected["revisionId"],
            "rasterDigest": selected["rasterDigest"],
        }
    return expected, pin["pageIndex"], size


def verify_ordinary_pdf_artifacts(
    dependencies: Mapping[str, Any],
    locators: Mapping[str, str | Path],
    roots: tuple[Path, ...],
    *,
    renamed: bool = False,
) -> dict[str, Path]:
    """Verify every exact frame/matte and retained sequence manifest, fail closed.

    ``renamed`` is for a package, whose files have their own fixed names.
    """
    verified: dict[str, Path] = {}

    def checked(key: str, digest: str, limit: int) -> Path:
        if key in verified:
            raise BuildJobError("duplicate ordinary PDF artifact locator")
        locator = locators.get(key)
        if locator is None:
            raise BuildJobError("missing frozen ordinary PDF artifact: " + key)
        path = Path(locator)
        if (
            not path.is_absolute()
            or ".." in path.parts
            or not any(path.is_relative_to(root) for root in roots)
            or any(part.is_symlink() for part in (path, *path.parents))
            or not path.is_file()
            or not 0 < path.stat().st_size <= limit
            or "sha256:" + hash_file(path) != digest
        ):
            raise BuildJobError("ordinary PDF artifact identity changed: " + key)
        verified[key] = path
        return path

    def picture(key: str, artifact: dict[str, Any]) -> Path:
        path = checked(key, artifact["digest"], _MAX_PNG)
        with path.open("rb") as stream:
            header = stream.read(24)
        if (
            len(header) != 24
            or header[:16] != _PNG + b"\x00\x00\x00\x0dIHDR"
            or struct.unpack(">II", header[16:])
            != (artifact["width"], artifact["height"])
        ):
            raise BuildJobError("ordinary PDF PNG dimensions changed: " + key)
        return path

    try:
        for delivery in dependencies.get("ordinaryPdfDeliveries", []):
            pin = delivery["pin"]
            for segment in delivery["segments"]:
                prefix = f"{_PREFIX}{delivery['payloadId']}:{segment['firstFrame']}"
                if segment["kind"] == "still":
                    picture(prefix + ":picture", segment["picture"])
                elif segment["kind"] == "sequence":
                    manifest_path = checked(
                        prefix + ":manifest", segment["manifestDigest"], _MAX_MANIFEST
                    )
                    manifest = json.loads(manifest_path.read_bytes())
                    identity = manifest["identity"]
                    expected_pin, page, size = _drawn_from(pin)
                    frames = segment["frames"]
                    if (
                        (not renamed and manifest_path.name != "manifest.json")
                        or identity["pin"] != expected_pin
                        or identity["page"] != page
                        or identity["clock"] != delivery["clock"]
                        or identity["output"] != delivery["output"]
                        or identity["boundaryFill"] != delivery["boundaryFill"]
                        or identity["authorizedSource"] != {"x": 0, "y": 0, **size}
                        or identity["firstFrame"] != segment["firstFrame"]
                        or identity["frameCount"] != len(frames)
                        or len(manifest["frames"]) != len(frames)
                    ):
                        raise BuildJobError(
                            "ordinary PDF sequence manifest binding differs"
                        )
                    encoded_bytes = 0
                    for index, (frame, record) in enumerate(
                        zip(frames, manifest["frames"], strict=True)
                    ):
                        path = picture(
                            prefix + f":frame:{frame['frame']}", frame["picture"]
                        )
                        name = f"frame-{index + 1:06d}.png"
                        if (
                            (not renamed and path != manifest_path.parent / name)
                            or record["name"] != name
                            or record["frame"] != frame["frame"]
                            or record["geometry"] != frame["geometry"]
                            or any(
                                record[k] != frame["picture"][k]
                                for k in ("digest", "width", "height")
                            )
                            or record["byteLength"] != path.stat().st_size
                        ):
                            raise BuildJobError(
                                "ordinary PDF sequence frame binding differs"
                            )
                        encoded_bytes += record["byteLength"]
                    if (
                        encoded_bytes != manifest["encodedBytes"]
                        or encoded_bytes > 2 * 1024**3
                    ):
                        raise BuildJobError("ordinary PDF sequence byte budget differs")
                elif segment["kind"] != "fill":
                    raise BuildJobError("unknown ordinary PDF delivery")
                for matte in segment.get("mattes", []):
                    picture(prefix + f":matte:{matte['firstFrame']}", matte["artifact"])
    except (KeyError, TypeError, ValueError, OSError) as error:
        raise BuildJobError(
            "invalid frozen ordinary PDF delivery or artifact"
        ) from error
    if {key for key in locators if key.startswith(_PREFIX)} != set(verified):
        raise BuildJobError("unexpected frozen ordinary PDF artifact locator")
    return verified
