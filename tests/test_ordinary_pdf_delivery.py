"""Frozen ordinary PDF regression through the actual Python/Node compiler port."""

import hashlib
import json
import struct
import tempfile
import unittest
import zlib
from pathlib import Path
from typing import Any

from vera_timeline_agent.build_compile_stage import CompileStagePort
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_composition import EffectState, FrozenBuildSnapshot
from vera_timeline_agent.build_jobs import BuildJobError, StageContext
from vera_timeline_agent.ordinary_pdf_delivery import verify_ordinary_pdf_artifacts

_FIXTURE = (
    Path(__file__).parent
    / "data/authoring_v2/issue_173/compiler"
    / "visual-only-capture-still-25fps-default.input.golden.json"
)


def _id(n: int) -> str:
    return f"00000000-0000-4000-8000-{n:012x}"


def _digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _hash(c: str) -> str:
    return "sha256:" + c * 64


def _png(w: int, h: int, pixel: bytes) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress((b"\0" + pixel * w) * h))
        + chunk(b"IEND", b"")
    )


class OrdinaryPdfDeliveryTest(unittest.TestCase):
    def test_frozen_still_and_sequence_compile_and_replay(self) -> None:
        for sequence in (False, True):
            with (
                self.subTest(sequence=sequence),
                tempfile.TemporaryDirectory() as directory,
            ):
                root = Path(directory)
                data = json.loads(_FIXTURE.read_bytes())
                document, deps = data["document"], data["dependencies"]
                payload = document["activeDraft"]["blocks"][0]["payload"]
                descriptor = deps["occurrenceResolutions"][0]
                binding = deps["preparedMedia"][0]
                digest = descriptor["sourceSnapshot"]["contentHash"]
                page = {
                    "schema": "vera.local-page-capture.v1",
                    "projectId": document["projectId"],
                    "captureId": _id(100),
                    "revisionId": _id(101),
                    "artifactId": _id(102),
                    "rasterDigest": digest,
                    "byteLength": 100,
                    "provenanceId": _id(103),
                    "provenanceDigest": _hash("b"),
                    "profileId": _id(104),
                    "profileVersion": 2,
                    "profileDigest": _hash("c"),
                    "settingsDigest": _hash("d"),
                    "width": 1920,
                    "height": 1080,
                    "viewportWidth": 1920,
                    "viewportHeight": 1080,
                    "deviceScaleFactor": 1,
                    "region": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                    "committedAt": "2026-12-01T00:00:00.000Z",
                    "warningCodes": [],
                    "status": "ready",
                }
                payload["pageFraming"] = {
                    "startPercent": 0,
                    "endPercent": 100,
                    "target": {"kind": "auto"},
                }
                if sequence:
                    page = {
                        "kind": "research_page_revision",
                        "researchProjectId": _id(105),
                        "sourceId": _id(106),
                        "pageId": _id(107),
                        "revision": 1,
                        "revisionHash": _hash("c"),
                        "captureId": _id(100),
                        "rasterDigest": digest,
                        "width": 1920,
                        "height": 1080,
                    }
                    payload["source"] = page
                    payload["pagePin"] = {
                        "schema": "vera.page-placement-pin.v1",
                        "placementId": payload["payloadId"],
                        **{
                            k: page[k]
                            for k in ("pageId", "revision", "revisionHash", "captureId")
                        },
                        "cuedGroupIds": [],
                        "placementVersion": 1,
                    }
                else:
                    payload["source"] = {
                        "kind": "capture_revision",
                        "captureId": page["captureId"],
                        "revisionId": page["revisionId"],
                        "identity": page,
                    }
                descriptor["selectedPage"] = binding["selectedPage"] = page
                descriptor["logicalSourceBounds"]["endFrame"] = 1
                descriptor["sourceFrameMap"]["decodedPackageFrameCount"] = 1
                descriptor["occurrenceSourceInFrame"] = 0
                binding["requestedRange"]["sourceInFrame"] = 0
                binding["timeMapping"]["sourceOrigin"] = {
                    "numerator": 0,
                    "denominator": 1,
                }
                binding["timeMapping"]["sourceFrameMap"] = descriptor["sourceFrameMap"]
                w, h = (3840, 2160) if sequence else (1920, 1080)
                deps["timeline"].update(width=w, height=h)
                doc_path, deps_path = root / "doc.json", root / "deps.json"
                doc_path.write_text(json.dumps(document))
                deps_path.write_text(json.dumps(deps))
                legacy = invoke_bridge("compile", doc_path, deps_path)
                event = next(
                    e
                    for e in legacy.result["manifest"]["events"]
                    if e["provenance"]["payloadId"] == payload["payloadId"]
                )
                duration = (
                    event["recordRange"]["endFrame"]
                    - event["recordRange"]["startFrame"]
                )
                self.assertNotIn("ordinaryPdfComposite", event)
                full = {"x": 0, "y": 0, "width": w, "height": h}
                wide = {"x": 0, "y": 0, "width": 1920, "height": 1080}
                tight = {"x": 800.125, "y": 450.0625, "width": 160, "height": 90}

                def geometry(
                    source: dict[str, Any], output: dict[str, Any] = full
                ) -> dict[str, Any]:
                    return {"source": source, "compositor": output, "footprint": output}

                picture_bytes = _png(w, h, b"\xff\x00\x00\xff")
                matte_bytes = _png(w, h, b"\x00\x00\x00\x80")
                picture = {"digest": _digest(picture_bytes), "width": w, "height": h}
                matte = {"digest": _digest(matte_bytes), "width": w, "height": h}
                locators: dict[str, Path] = {}
                prefix = f"ordinary-pdf:{payload['payloadId']}:0"
                pin = {
                    "projectId": document["projectId"],
                    "selectedPage": page,
                    "rasterArtifactId": _id(102),
                    "pdfArtifactId": _id(120),
                    "pdfDigest": _hash("a"),
                    "manifestDigest": _hash("b"),
                    "pageIndex": 1,
                }
                delivery = {
                    "payloadId": payload["payloadId"],
                    "pin": pin,
                    "clock": {
                        "in": {"numerator": 0, "denominator": 1},
                        "out": {"numerator": duration, "denominator": 25},
                        "fps": deps["timeline"]["frameRate"],
                    },
                    "output": {"width": w, "height": h},
                    "boundaryFill": "black",
                }

                def save(
                    key: str,
                    name: str,
                    content: bytes,
                    base: Path = root,
                    paths: dict[str, Path] = locators,
                    key_prefix: str = prefix,
                ) -> Path:
                    path = base / name
                    path.write_bytes(content)
                    paths[key_prefix + key] = path
                    return path

                if sequence:
                    frames, records = [], []
                    for i in range(duration):
                        g = geometry(wide if i == 0 else tight)
                        frames.append({"frame": i, "geometry": g, "picture": picture})
                        name = f"frame-{i + 1:06d}.png"
                        save(f":frame:{i}", name, picture_bytes)
                        records.append(
                            {
                                "frame": i,
                                "name": name,
                                "geometry": g,
                                **picture,
                                "byteLength": len(picture_bytes),
                            }
                        )
                    research_pin = {
                        k: pin[k]
                        for k in (
                            "manifestDigest",
                            "rasterArtifactId",
                            "pdfArtifactId",
                            "pdfDigest",
                            "pageIndex",
                        )
                    }
                    research_pin["source"] = page
                    manifest = {
                        "identity": {
                            "pin": {
                                "projectId": pin["projectId"],
                                "researchPin": research_pin,
                            },
                            "page": 1,
                            "clock": delivery["clock"],
                            "output": delivery["output"],
                            "boundaryFill": "black",
                            "firstFrame": 0,
                            "frameCount": duration,
                            "authorizedSource": wide,
                        },
                        "frames": records,
                        "encodedBytes": len(picture_bytes) * duration,
                    }
                    manifest_bytes = json.dumps(manifest).encode()
                    save(":manifest", "manifest.json", manifest_bytes)
                    segment = {
                        "kind": "sequence",
                        "cameraBaked": True,
                        "manifestDigest": _digest(manifest_bytes),
                        "frames": frames,
                    }
                else:
                    save(":picture", "picture.png", picture_bytes)
                    segment = {
                        "kind": "still",
                        "picture": picture,
                        "sourceCoverage": tight,
                        "sourceToDerived": {
                            "scaleX": 12,
                            "scaleY": 12,
                            "translateX": -12 * tight["x"],
                            "translateY": -12 * tight["y"],
                        },
                        "frames": [
                            {"frame": i, "geometry": geometry(tight)}
                            for i in range(duration)
                        ],
                    }
                mattes = []
                for i in range(duration if sequence else 1):
                    save(f":matte:{i}", f"matte-{i}.png", matte_bytes)
                    mattes.append(
                        {
                            "firstFrame": i,
                            "endFrame": i + 1 if sequence else duration,
                            "pictureDigest": picture["digest"],
                            "receiptDigest": _hash("e"),
                            "artifact": matte,
                        }
                    )
                segment.update(firstFrame=0, endFrame=duration, mattes=mattes)
                delivery["segments"] = [segment]
                deps["ordinaryPdfDeliveries"] = [delivery]
                deps_path.write_text(json.dumps(deps))
                stage = root / "job" / "resolving_media"
                stage.mkdir(parents=True)
                (stage / "compiler-dependencies.json").write_bytes(
                    deps_path.read_bytes()
                )
                (stage / "media-needs.json").write_text(json.dumps(legacy.needs))
                snapshot = FrozenBuildSnapshot(
                    "snapshot",
                    b"",
                    document["projectId"],
                    "local",
                    "build",
                    "test",
                    "revision",
                    0,
                    "",
                    "",
                    {"document": doc_path, "dependencies": deps_path, **locators},
                    {},
                    {},
                    root,
                )
                context = StageContext(
                    document["projectId"],
                    "job",
                    "snapshot",
                    "compiling",
                    "key",
                    root,
                    1,
                    1,
                    lambda _: None,
                    lambda: None,
                )
                port = CompileStagePort()
                port.execute(context, snapshot)
                self.assertEqual(
                    port.inspect(context, snapshot).state, EffectState.VERIFIED
                )
                compiled = json.loads(
                    port.paths(context, snapshot)["manifest"].read_bytes()
                )
                new = next(
                    e
                    for e in compiled["events"]
                    if e["provenance"]["payloadId"] == payload["payloadId"]
                )
                composite = new["ordinaryPdfComposite"]
                self.assertEqual(composite["delivery"], delivery)
                self.assertEqual(
                    composite["backgroundFrames"][0]["geometry"], geometry(full)
                )
                self.assertEqual(
                    compiled["sources"], legacy.result["manifest"]["sources"]
                )
                self.assertEqual(
                    len(verify_ordinary_pdf_artifacts(deps, locators, (root,))),
                    len(locators),
                )
                locators[prefix + ":matte:0"].write_bytes(b"changed")
                with self.assertRaisesRegex(
                    BuildJobError, "ordinary PDF artifact identity changed"
                ):
                    port.inspect(context, snapshot)
