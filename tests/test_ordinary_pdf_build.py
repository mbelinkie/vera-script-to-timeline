"""#1871: the real Build agent prepares, freezes and replays PDF pictures.

The page, project and parser are synthetic. The Python service, the Node Prep
Media adapter, the media stage and the compiler are the real ones. No Resolve.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from PIL import Image
from test_issue382_build_agent import (
    JOB,
    PROJECT,
    SNAPSHOT,
    FakeInputAuthority,
    FakeTransport,
    digest,
    manifest,
)
from test_issue603_still_preparation import _descriptor
from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.build_agent_service import (
    AgentTransportRefusal,
    LocalBuildAgentService,
)
from vera_timeline_agent.build_compile_stage import CompileStagePort
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_composition import StagePort
from vera_timeline_agent.build_media_stage import (
    MediaStageAuthorization,
    MediaStagePort,
)
from vera_timeline_agent.build_narration_stage import NarrationStagePort
from vera_timeline_agent.build_package_stage import (
    PackageStagePort,
    VerifyPackageStagePort,
)
from vera_timeline_agent.build_submission_inputs import (
    AcceptedSourceFile,
    FrozenInputRefusal,
    checked_compiler_dependencies,
)
from vera_timeline_agent.local_media_import import FFmpegDecoder
from vera_timeline_agent.media_preparation import MediaTools, PreparationAuthorization
from vera_timeline_agent.narration.models import identity_hash
from vera_timeline_agent.narration.service import NarrationService
from vera_timeline_agent.ordinary_pdf_build import (
    NodeOrdinaryPdfAdapter,
    OrdinaryPdfBuild,
    OrdinaryPdfRefusal,
    freeze_ordinary_pdf,
)
from vera_timeline_agent.ordinary_pdf_package import NATIVE_REFUSAL
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _canonical_json,
    _compiler_hash,
    _make_encoded_bars_evidence,
    _validate_preparations,
    build_v2_package,
    verify_v2_package,
)
from vera_timeline_agent.workflow_v2 import (
    load_verified_package_v2,
    run_workflow_delivery_v2,
)

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / "packages/public-page-capture/test/support/ordinary-pdf-build-host.ts"
GOLDEN = (
    ROOT / "tests/data/authoring_v2/issue_173/compiler"
    "/visual-only-capture-still-25fps-default.input.golden.json"
)
PAYLOAD = "00000000-0000-4000-8000-00000000001f"


@dataclass(frozen=True)
class Paper:
    """Points, and the pixels Research #744 registers for that exact shape."""

    points: tuple[int, int]
    pixels: tuple[int, int]


LETTER = Paper((612, 792), (1955, 2530))
A4 = Paper((595, 842), (1785, 2526))  # 793.33 logical pixels wide, not a whole number
WORDS = [
    {"id": "first", "x": 300.13, "y": 200.37, "width": 21.21, "height": 9.7},
    {"id": "second", "x": 324.9, "y": 200.37, "width": 13.33, "height": 9.7},
]
RATE = {"numerator": 24000, "denominator": 1001}
FRAMES = 3
NODE = ["node", "--import", "tsx", str(HOST)]


def _original_pdf(paper: Paper) -> bytes:
    """Three pages, so taking the wrong page cannot pass unnoticed."""
    bodies = [
        "<</Type /Catalog /Pages 2 0 R>>",
        "<</Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R]>>",
        *(
            f"<</Type /Page /Parent 2 0 R /MediaBox [0 0 {paper.points[0]} "
            f"{paper.points[1]}]>>",
        )
        * 3,
    ]
    out, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(bodies, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    start = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n"
    out += b"".join(f"{at:010d} 00000 n \n".encode() for at in offsets)
    return (
        out + f"trailer\n<</Size 6 /Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n".encode()
    )


@dataclass(frozen=True)
class Page:
    source: dict[str, Any]
    revision: dict[str, Any]
    manifest: dict[str, Any]
    place: dict[str, Any]
    pin: dict[str, Any]
    raster: bytes
    pdf: bytes
    words: Path


@pytest.fixture(scope="module")
def page(tmp_path_factory: pytest.TempPathFactory) -> Page:
    return _page(tmp_path_factory.mktemp("page"), LETTER)


@pytest.fixture(scope="module")
def a4_page(tmp_path_factory: pytest.TempPathFactory) -> Page:
    return _page(tmp_path_factory.mktemp("a4"), A4)


def _page(root: Path, paper: Paper) -> Page:
    raster, pdf, words = root / "page.png", root / "page.pdf", root / "words.json"
    Image.new("RGB", paper.pixels, "white").save(raster)
    pdf.write_bytes(_original_pdf(paper))
    words.write_text(
        json.dumps(
            {
                "width": paper.points[0],
                "height": paper.points[1],
                "pages": 3,
                "words": WORDS,
            }
        )
    )
    result = subprocess.run(
        [*NODE, "page", str(raster), str(pdf), "2", *map(str, paper.points)],
        check=True,
        capture_output=True,
        cwd=ROOT,
        timeout=60,
    )
    value = json.loads(result.stdout)
    return Page(
        value["source"],
        value["revision"],
        value["manifest"],
        value["pagePin"],
        value["pin"],
        raster.read_bytes(),
        pdf.read_bytes(),
        words,
    )


@dataclass
class FakePdfAuthority:
    """The trusted host: exact choices, live access and the private Research read."""

    page: Page
    chosen: list[dict[str, Any]]
    allowed: bool = True
    reads: list[str] = field(default_factory=list)
    checks: int = 0
    calls: int = 0
    refuse_call: int = -1

    def requests(self, project_id: str, job_id: str) -> list[dict[str, Any]]:
        assert (project_id, job_id) == (PROJECT, JOB)
        return self.chosen

    def principal(self, project_id: str, job_id: str) -> dict[str, Any]:
        return {"principalKind": "user", "principalId": PROJECT}

    def authorize(
        self, project_id: str, job_id: str, request: Mapping[str, Any]
    ) -> None:
        self.checks += 1
        if not self.allowed:
            raise PermissionError("private reason /secret/path")

    def call(self, method: str, params: list[Any]) -> Any:
        self.calls += 1
        if not self.allowed or self.calls == self.refuse_call:
            raise PermissionError("private reason /secret/path")
        if method == "research.authorize":
            _principal, reference, pin, _mode = params
            assert reference["occurrenceId"] == PAYLOAD
            assert pin == self.page.pin
            return None
        assert method == "research.get"
        self.reads.append(params[0])
        path = params[0].split("?")[0]
        kind, body = "application/json", json.dumps(self.page.revision).encode()
        if path.endswith("/raster"):
            kind, body = "image/png", self.page.raster
        elif path.endswith("/pdf-representation"):
            body = json.dumps(self.page.manifest).encode()
        elif "/artifacts/" in path:
            kind, body = "application/pdf", self.page.pdf
        return {"status": 200, "contentType": kind, "body": body}


def _rect(x: float, y: float, width: float, height: float) -> dict[str, float]:
    return {"x": x, "y": y, "width": width, "height": height}


def _request(
    page: Page, sources: list[dict[str, float]], size: tuple[int, int], *, still: bool
) -> dict[str, Any]:
    """One evaluated camera rectangle on the registered page for each frame."""
    canvas = _rect(0, 0, *size)
    cameras = [
        {
            "frame": i,
            "geometry": {"source": s, "compositor": canvas, "footprint": canvas},
        }
        for i, s in enumerate(sources)
    ]
    start = {"numerator": 0, "denominator": 1}
    end = {
        "numerator": len(sources) * RATE["denominator"],
        "denominator": RATE["numerator"],
    }
    interval: dict[str, Any] = {"start": start, "end": end}
    if still:
        interval |= {
            "kind": "native",
            "proof": "monotone-axis-aligned",
            "knots": [
                {"at": start, "geometry": cameras[0]["geometry"]},
                {"at": end, "geometry": cameras[-1]["geometry"]},
            ],
        }
    else:
        interval |= {"kind": "frames", "frames": cameras}
    return {
        "payloadId": PAYLOAD,
        "source": {"kind": "research", "pin": page.pin, "mode": "online"},
        "plan": {
            "plannerInput": {
                "clock": {"in": start, "out": end, "fps": RATE},
                "output": {"width": size[0], "height": size[1]},
                "authorizedSource": _rect(
                    0, 0, page.source["width"], page.source["height"]
                ),
                "sampling": "nearest",
                "boundaryFill": "black",
                "intervals": [interval],
            },
            "cameraFrames": cameras,
            "mattes": [
                {
                    "firstFrame": 0,
                    "endFrame": len(sources),
                    "pdfDigest": page.pin.get("pdfDigest"),
                    "pageIndex": 2,
                    "words": WORDS,
                }
            ],
        },
    }


@dataclass
class Case:
    """One saved script with the Research page, and the ordinary Build inputs."""

    root: Path
    transport: FakeTransport
    inputs: FakeInputAuthority
    accepted: Path
    source_id: str
    size: tuple[int, int] = (1920, 1080)

    @property
    def project(self) -> Path:
        return self.root / "project"

    def pdf(
        self, authority: FakePdfAuthority, *, enabled: bool = True, **options: Any
    ) -> OrdinaryPdfBuild:
        adapter = options.pop("adapter", None) or NodeOrdinaryPdfAdapter(
            None, command=[*NODE, "serve", str(authority.page.words)], **options
        )
        return OrdinaryPdfBuild(authority, self.project, adapter, enabled)

    def agent(
        self, ports: Mapping[str, StagePort], pdf: OrdinaryPdfBuild | None
    ) -> LocalBuildAgentService:
        return LocalBuildAgentService(
            self.root / "private",
            PROJECT,
            self.transport,
            ports,
            {"synthetic": "v1"},
            input_authority=self.inputs,
            accepted_source_roots=(self.accepted,),
            ordinary_pdf=pdf,
        )


def _case(
    tmp_path: Path,
    page: Page,
    size: tuple[int, int] = (1920, 1080),
    hold_ms: int = 125,
) -> Case:
    fixture = json.loads(GOLDEN.read_bytes())
    document, deps = fixture["document"], fixture["dependencies"]
    accepted = tmp_path / "accepted"
    accepted.mkdir(mode=0o700)
    (tmp_path / "project").mkdir(mode=0o700)
    source = accepted / "page.png"
    source.write_bytes(page.raster)
    tools = MediaTools()
    descriptor_fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            descriptor_fd, "image"
        )
    finally:
        os.close(descriptor_fd)
    descriptor = _descriptor(source, facts, Fraction(24000, 1001))
    original = deps["occurrenceResolutions"][0]
    descriptor.update(
        payloadId=original["payloadId"],
        owner=original["owner"],
        mediaReferenceId=original["mediaReferenceId"],
        selectedPage=page.source,
    )
    assert original["payloadId"] == PAYLOAD
    document["projectId"] = PROJECT
    document["activeDraft"]["blocks"][0]["payload"].update(
        source=page.source,
        # A saved page (#2141) has no Research group pin.
        **({"pagePin": page.place} if page.place else {}),
        pageFraming={
            "startPercent": 0,
            "endPercent": 100,
            "target": {"kind": "auto"},
        },
    )
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    data = manifest()
    data["documentJson"] = json.dumps(document)
    data["documentDigest"] = digest(data["documentJson"])
    data["selectedSources"] = [
        {
            "sourceId": descriptor["mediaReferenceId"],
            "revision": "v1",
            "sha256": page.source["rasterDigest"],
        }
    ]
    deps["build"].update(buildId=JOB, buildClass=data["buildClass"])
    deps["document"].update(
        projectId=PROJECT,
        revision=data["documentRevision"],
        contentHash=document["liveContentHash"],
        settingsHash=data["settingsDigest"],
    )
    deps["authoringDefaults"].update(
        settingsHash=data["settingsDigest"], visualOnlyStillDurationMs=hold_ms
    )
    deps["timeline"].update(frameRate=RATE, width=size[0], height=size[1])
    deps["occurrenceResolutions"], deps["preparedMedia"] = [descriptor], []
    transport = FakeTransport(data=data)
    authority = FakeInputAuthority(transport, deps)
    authority.accepted[descriptor["mediaReferenceId"]] = AcceptedSourceFile(
        PROJECT,
        descriptor["mediaReferenceId"],
        "v1",
        page.source["rasterDigest"],
        source,
    )
    return Case(
        tmp_path, transport, authority, accepted, descriptor["mediaReferenceId"], size
    )


def _freeze(
    case: Case,
    build: OrdinaryPdfBuild | None,
    heartbeat: Callable[[], None] | None = None,
) -> tuple[bytes, dict[str, Path], list[dict[str, Any]]]:
    """The step alone, for sizes and refusals that need no whole Build."""
    inputs = case.root / "inputs"
    inputs.mkdir(mode=0o700, exist_ok=True)
    dependencies = json.dumps(
        case.inputs.dependencies, sort_keys=True, separators=(",", ":")
    ).encode()
    return freeze_ordinary_pdf(
        build,
        PROJECT,
        JOB,
        inputs,
        json.loads(case.transport.data["documentJson"]),
        dependencies,
        heartbeat or (lambda: None),
    )


def _leftovers(case: Case) -> list[str]:
    return sorted(path.name for path in (case.root / "inputs").iterdir())


WIDE = _rect(0, 0, 1920, 1080)
MIDDLE = _rect(700.375, 420.0625, 800, 450)


def _tight(size: tuple[int, int], *, cut: bool = False) -> dict[str, float]:
    """The tightest shot each size allows, with edges between page pixels.

    ``cut`` moves the left edge inside the first word.
    """
    width = 160.0 if size[0] == 1920 else 240.0
    left = 965.2875 if cut else 940.125
    return _rect(left, 600.0625, width, width * 9 / 16)


def _bounds(mask: Image.Image) -> tuple[int, int, int, int]:
    box = mask.getbbox()
    assert box is not None
    return box


def _check_registration(picture: Path, matte: Path, *, cut: bool) -> None:
    """Compare ink the renderer painted with the opening VERA cut for it."""
    with Image.open(picture) as image, Image.open(matte) as mask:
        assert image.size == mask.size
        ink = image.convert("L").point(lambda value: 255 if value < 128 else 0)
        opening = mask.getchannel("A").point(lambda value: 255 if value == 0 else 0)
        assert mask.getchannel("A").getextrema() == (0, 191)
    painted, opened = _bounds(ink), _bounds(opening)
    # No selected ink lies outside, and the opening is never loose either.
    assert opened[0] <= painted[0] and opened[1] <= painted[1]
    assert opened[2] >= painted[2] and opened[3] >= painted[3]
    assert all(abs(a - b) <= 1 for a, b in zip(opened, painted, strict=True))
    covered = Image.composite(Image.new("L", ink.size), ink, opening)
    assert covered.getbbox() is None
    if cut:
        assert opened[0] == 0


@pytest.mark.slow
@pytest.mark.parametrize("size", [(1920, 1080), (3840, 2160)], ids=["1080p", "4K"])
@pytest.mark.parametrize("shot", ["wide", "tight", "cut", "moving"])
def test_masks_cover_the_words_in_the_prepared_pictures(
    tmp_path: Path, page: Page, size: tuple[int, int], shot: str
) -> None:
    case = _case(tmp_path, page, size)
    cut = shot == "cut"
    sources = {
        "wide": [WIDE] * FRAMES,
        "tight": [_tight(size)] * FRAMES,
        "cut": [_tight(size, cut=True)] * FRAMES,
        "moving": [WIDE, MIDDLE, _tight(size)],
    }[shot]
    request = _request(page, sources, size, still=shot != "moving")
    build = case.pdf(FakePdfAuthority(page, [request]))
    raw, files, _ = _freeze(case, build)
    (segment,) = json.loads(raw)["ordinaryPdfDeliveries"][0]["segments"]
    prefix = f"ordinary-pdf:{PAYLOAD}:0"
    if shot == "moving":
        assert segment["kind"] == "sequence"
        for frame in range(FRAMES):
            picture = files[f"{prefix}:frame:{frame}"]
            with Image.open(picture) as image:
                assert image.size == size
            _check_registration(picture, files[f"{prefix}:matte:{frame}"], cut=False)
    else:
        assert segment["kind"] == "still"
        # Output-sized, so nothing after this step needs a camera.
        with Image.open(files[f"{prefix}:picture"]) as image:
            assert image.size == size
        _check_registration(
            files[f"{prefix}:picture"], files[f"{prefix}:matte:0"], cut=cut
        )
    # The real compiler accepts exactly this delivery at this output size.
    document, dependencies = tmp_path / "document.json", tmp_path / "deps.json"
    document.write_text(case.transport.data["documentJson"])
    dependencies.write_bytes(raw)
    needs = invoke_bridge("needs", document, dependencies).needs
    assert needs["durationFrames"] == FRAMES


@pytest.mark.slow
@pytest.mark.parametrize("shot", ["still", "moving"])
def test_a4_pages_build_at_zooms_that_do_not_divide_the_page_evenly(
    tmp_path: Path, a4_page: Page, shot: str
) -> None:
    case = _case(tmp_path, a4_page)
    # These need 4, 5 and 7 pixels per logical pixel; only multiples of 3 divide
    # this page evenly. The first touches the page's right edge.
    sources = [
        _rect(685, 300.5, 1100, 618.75),
        _rect(400.25, 420.0625, 960, 540),
        _rect(700.5, 500.25, 620, 348.75),
    ]
    for index, source in enumerate(sources):
        shots = [source] * FRAMES if shot == "still" else sources
        request = _request(a4_page, shots, case.size, still=shot == "still")
        build = case.pdf(FakePdfAuthority(a4_page, [request]))
        _, files, _ = _freeze(case, build)
        prefix = f"ordinary-pdf:{PAYLOAD}:0"
        if shot == "still":
            _check_registration(
                files[f"{prefix}:picture"], files[f"{prefix}:matte:0"], cut=False
            )
        else:
            for frame in range(FRAMES):
                _check_registration(
                    files[f"{prefix}:frame:{frame}"],
                    files[f"{prefix}:matte:{frame}"],
                    cut=False,
                )
            break
        case.root.joinpath("inputs").rename(tmp_path / f"done-{index}")


def test_the_lease_stays_alive_while_the_adapter_keeps_asking() -> None:
    """A busy render is never silent, so silence cannot be what renews it."""
    asking = """
import json, sys, time
sys.stdin.readline()
for n in range(30):
    print(json.dumps({"id": n, "method": "research.authorize", "params": []}))
    sys.stdout.flush()
    sys.stdin.readline()
    time.sleep(0.05)
print(json.dumps({"done": {}}))
"""
    beats = [time.monotonic()]
    adapter = NodeOrdinaryPdfAdapter(
        None, command=[sys.executable, "-c", asking], heartbeat_seconds=0.2
    )
    assert adapter({}, lambda *_: None, lambda: beats.append(time.monotonic())) == {}
    beats.append(time.monotonic())
    assert beats[-1] - beats[0] > 1.4
    assert max(b - a for a, b in itertools.pairwise(beats)) < 0.8


def _long_sequence(
    request: dict[str, Any], folder: Path, size: tuple[int, int]
) -> dict[str, Any]:
    """A full-length adapter answer without drawing 600 different frames."""

    def png(name: str, mode: str, color: Any) -> bytes:
        target = folder / name
        Image.new(mode, size, color).save(target, compress_level=9)
        return target.read_bytes()

    def picture(raw: bytes) -> dict[str, Any]:
        found = "sha256:" + hashlib.sha256(raw).hexdigest()
        return {"digest": found, "width": size[0], "height": size[1]}

    folder.mkdir(parents=True)
    frame_bytes = png("one.png", "RGB", "white")
    matte_bytes = png("mask.png", "RGBA", (0, 0, 0, 191))
    planner = request["plan"]["plannerInput"]
    frames, records, mattes, paths = [], [], [], {}
    prefix = f"ordinary-pdf:{PAYLOAD}:0"
    for index, camera in enumerate(request["plan"]["cameraFrames"]):
        name = f"frame-{index + 1:06d}.png"
        for path, raw in ((name, frame_bytes), (f"matte-{index}.png", matte_bytes)):
            (folder / path).write_bytes(raw)
        frames.append({**camera, "picture": picture(frame_bytes)})
        records.append(
            {
                **camera,
                **picture(frame_bytes),
                "name": name,
                "byteLength": len(frame_bytes),
            }
        )
        mattes.append(
            {
                "firstFrame": index,
                "endFrame": index + 1,
                "pictureDigest": picture(frame_bytes)["digest"],
                "receiptDigest": "sha256:" + "e" * 64,
                "artifact": picture(matte_bytes),
            }
        )
        paths[f"{prefix}:frame:{index}"] = str(folder / name)
        paths[f"{prefix}:matte:{index}"] = str(folder / f"matte-{index}.png")
    pin = request["source"]["pin"]
    end = planner["clock"]["out"]
    lowest = Fraction(end["numerator"], end["denominator"])
    common = {
        # The real adapter freezes its clock in lowest terms.
        "clock": planner["clock"]
        | {"out": {"numerator": lowest.numerator, "denominator": lowest.denominator}},
        "output": planner["output"],
        "boundaryFill": "black",
    }
    raw = json.dumps(
        {
            "identity": {
                **common,
                "pin": {"projectId": PROJECT, "researchPin": pin},
                "page": pin["pageIndex"],
                "authorizedSource": planner["authorizedSource"],
                "firstFrame": 0,
                "frameCount": len(frames),
            },
            "frames": records,
            "encodedBytes": len(frame_bytes) * len(frames),
        }
    ).encode()
    (folder / "manifest.json").write_bytes(raw)
    paths[f"{prefix}:manifest"] = str(folder / "manifest.json")
    segment = {
        "kind": "sequence",
        "firstFrame": 0,
        "endFrame": len(frames),
        "cameraBaked": True,
        "manifestDigest": "sha256:" + hashlib.sha256(raw).hexdigest(),
        "frames": frames,
        "mattes": mattes,
    }
    bound = {
        "projectId": PROJECT,
        "selectedPage": pin["source"],
        **{key: value for key, value in pin.items() if key != "source"},
    }
    delivery = {"payloadId": PAYLOAD, "pin": bound, **common, "segments": [segment]}
    return {"deliveries": [delivery], "mediaPaths": paths}


@pytest.mark.slow
def test_the_longest_moving_shot_passes_every_stage_through_the_package(
    tmp_path: Path, page: Page, monkeypatch: pytest.MonkeyPatch
) -> None:
    """600 frames is the planner's limit for one move, each with its own mask."""
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    case = _case(tmp_path, page, hold_ms=25_025)
    request = _request(page, [WIDE] * 600, case.size, still=False)
    answer = _long_sequence(request, case.project / "Media" / "long", case.size)
    pdf = case.pdf(FakePdfAuthority(page, [request]), adapter=lambda *_: answer)
    ports, agent = _real_ports(case)
    first = agent(pdf)
    assert first.run_one(JOB) == "queued"
    _allow_media(case, first, ports)
    for _stage in (
        "resolving_media",
        "compiling",
        "writing_interchange",
        "verifying_import_package",
    ):
        state = agent(pdf).run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        assert state != "failed", case.transport.reports[-1]
    (compiled,) = (first.root / "outputs").glob("*/compiling/timeline-manifest.json")
    (event,) = [
        e
        for e in json.loads(compiled.read_bytes())["events"]
        if e["kind"] == "primary_visual"
    ]
    assert len(event["ordinaryPdfComposite"]["backgroundFrames"]) == 600
    (package,) = (first.root / "outputs").glob("*/package")
    assert (package.parent / "v2-attestation.json").is_file()
    assert len(list(package.glob("Media/Pdf/*/*/*-frame-*.png"))) == 600
    assert len(list(package.glob("Media/Pdf/*/*/*-mask-*.png"))) == 600


def _real_ports(
    case: Case,
) -> tuple[
    dict[str, StagePort], Callable[[OrdinaryPdfBuild | None], LocalBuildAgentService]
]:
    ports: dict[str, StagePort] = {
        "generating_speech": NarrationStagePort(
            cast(
                NarrationService,
                SimpleNamespace(
                    provider=SimpleNamespace(adapter_version="synthetic/v1")
                ),
            )
        ),
        "compiling": CompileStagePort(),
        "writing_interchange": PackageStagePort(),
        "verifying_import_package": VerifyPackageStagePort(),
        "resolving_media": PackageStagePort(),
    }

    def agent(pdf: OrdinaryPdfBuild | None) -> LocalBuildAgentService:
        result = case.agent(ports, pdf)
        result.adapter_versions = {
            "narration-v2": "synthetic/v1",
            "prepare-media-v2": "authoring-media-preparation/v1",
            "compiler-v2": "compiler/v2",
            "v2-package": "v2-package/v1",
            "v2-attestation": "vera-injected-delivery-attestation/v2",
        }
        return result

    return ports, agent


def _allow_media(
    case: Case, agent: LocalBuildAgentService, ports: dict[str, StagePort]
) -> None:
    """The host authorizes media for the exact snapshot the first run froze."""
    (snapshot,) = (agent.root / "snapshots").glob("*.json")
    tools = MediaTools()
    preparation = PreparationAuthorization(
        "frozen",
        (agent.root / "inputs" / JOB,),
        agent.root / "outputs",
        identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    ports["resolving_media"] = MediaStagePort(
        MediaStageAuthorization(PROJECT, snapshot.stem, preparation, {}), tools=tools
    )


@pytest.mark.slow
def test_real_build_prepares_freezes_compiles_and_replays_offline(
    tmp_path: Path, page: Page, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    case = _case(tmp_path, page)
    authority = FakePdfAuthority(
        page,
        [_request(page, [WIDE, MIDDLE, _tight(case.size)], case.size, still=False)],
    )
    ports, agent = _real_ports(case)
    first = agent(case.pdf(authority))
    assert first.run_one(JOB) == "queued"
    assert (
        "transport",
        "running",
        None,
        "preparing_pdf_pictures",
    ) in case.transport.reports
    (snapshot_path,) = (first.root / "snapshots").glob("*.json")
    snapshot = json.loads(snapshot_path.read_bytes())
    pdf_inputs = [key for key in snapshot["inputs"] if key.startswith("ordinary-pdf:")]
    assert len(pdf_inputs) == 1 + 2 * FRAMES
    inputs = first.root / "inputs" / JOB
    frozen = {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()}
    assert len(authority.reads) >= 4

    # From here the network, the renderer and the project's own copies are gone,
    # and the feature is off. The earlier Build must still finish from its files.
    shutil.rmtree(case.project / "Media")
    authority.reads.clear()

    def unavailable(*_: Any) -> Mapping[str, Any]:
        raise AssertionError("a frozen Build must not prepare pictures again")

    replay = case.pdf(authority, enabled=False, adapter=unavailable)
    _allow_media(case, first, ports)

    def step(pdf: OrdinaryPdfBuild | None = replay) -> str:
        return agent(pdf).run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)

    checks = authority.checks
    assert step() == "queued"  # The real media stage
    assert authority.checks > checks
    assert step() == "queued"  # The real compiler
    (compiled_path,) = (first.root / "outputs").glob(
        "*/compiling/timeline-manifest.json"
    )
    compiled = json.loads(compiled_path.read_bytes())
    (event,) = [e for e in compiled["events"] if e["kind"] == "primary_visual"]
    delivery = json.loads((inputs / "dependencies.json").read_bytes())[
        "ordinaryPdfDeliveries"
    ][0]
    assert event["ordinaryPdfComposite"]["delivery"] == delivery
    assert delivery["pin"]["selectedPage"] == page.source
    assert delivery["pin"]["pageIndex"] == 2
    # The registered PNG stays the event's source; it is never passed off as sharp.
    assert compiled["sources"][0]["originalHash"] == page.source["rasterDigest"]
    assert authority.reads == []
    assert {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()} == frozen

    with pytest.raises(AgentTransportRefusal, match="authority_unavailable"):
        step(None)
    authority.allowed = False
    with pytest.raises(AgentTransportRefusal, match="access_refused") as refused:
        step()
    assert "secret" not in str(refused.value)
    authority.allowed = True
    assert step() == "queued", case.transport.reports[-1]  # The real package
    (package,) = (first.root / "outputs").glob("*/package")
    assert verify_v2_package(package).event_count == 1
    assert {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()} == frozen


def _mixed_shot(page: Page, size: tuple[int, int]) -> dict[str, Any]:
    """Rest 24 frames, move for 3, then 3 with the camera off the page."""
    away = _rect(5000, 5000, 1920, 1080)
    sources = [MIDDLE] * 24 + [WIDE, MIDDLE, _tight(size)] + [away] * 3
    request = _request(page, sources, size, still=False)
    cameras = request["plan"]["cameraFrames"]

    def at(frame: int) -> dict[str, int]:
        return {
            "numerator": frame * RATE["denominator"],
            "denominator": RATE["numerator"],
        }

    def native(first: int, end: int) -> dict[str, Any]:
        geometry = cameras[first]["geometry"]
        return {
            "kind": "native",
            "proof": "monotone-axis-aligned",
            "start": at(first),
            "end": at(end),
            "knots": [{"at": at(f), "geometry": geometry} for f in (first, end)],
        }

    planner = request["plan"]["plannerInput"]
    planner["clock"]["in"] = at(0)
    planner["intervals"] = [
        native(0, 24),
        {"kind": "frames", "start": at(24), "end": at(27), "frames": cameras[24:27]},
        native(27, 30),
    ]
    request["plan"]["mattes"][0]["endFrame"] = 27
    return request


def _reseal(package: Path) -> None:
    """Sign changed bytes, as a careless or hostile writer could."""
    (receipt_path,) = package.glob("Builds/*/package-verification.json")
    receipt = json.loads(receipt_path.read_bytes())
    receipt["fileHashes"] = {
        path.relative_to(package).as_posix(): "sha256:"
        + hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(package.rglob("*"))
        if path.is_file() and path != receipt_path
    }
    receipt_path.write_bytes(_canonical_json(receipt))


@pytest.mark.slow
def test_the_package_ships_exactly_the_frozen_pdf_pictures(
    tmp_path: Path, page: Page, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    case = _case(tmp_path, page, hold_ms=1251)
    pdf = case.pdf(FakePdfAuthority(page, [_mixed_shot(page, case.size)]))
    ports, agent = _real_ports(case)
    first = agent(pdf)
    assert first.run_one(JOB) == "queued"
    _allow_media(case, first, ports)
    states = [
        agent(pdf).run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        for _ in range(4)
    ]
    assert "failed" not in states, case.transport.reports[-1]
    (package,) = (first.root / "outputs").glob("*/package")
    output, (build,) = package.parent, package.glob("Builds/*")
    view = json.loads((build / "delivery-view.json").read_bytes())
    (source,), (event,) = view["sources"], view["events"]
    assert source["kind"] == "pdf_pictures"
    assert source["id"] == event["sourceId"] == event["id"]

    # The registered page is archived for provenance and is not timeline media.
    raster = page.source["rasterDigest"].removeprefix("sha256:")
    holders = [
        path.relative_to(package).parts[0]
        for path in package.rglob("*")
        if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == raster
    ]
    assert holders == ["Builds"]
    assert {path.name for path in (package / "Media").iterdir()} == {"Pdf"}

    listed = json.loads((package / source["path"]).read_bytes())
    held, moving, away = listed["clips"]
    assert [
        (clip["kind"], clip["startFrame"], clip["durationFrames"])
        for clip in listed["clips"]
    ] == [("still", 0, 24), ("sequence", 24, 3), ("fill", 27, 3)]
    (mask,) = held["masks"]
    assert (mask["startFrame"], mask["durationFrames"]) == (0, 24)
    pairs = [(held["picture"], mask)]
    pairs += [(frame["picture"], frame["mask"]) for frame in moving["frames"]]
    for picture, matte in pairs:
        _check_registration(
            package / picture["path"], package / matte["path"], cut=False
        )
    # Resolve reads a digit in a held picture's name as a numbered sequence.
    for item in (held["picture"], mask, away["picture"]):
        assert not any(letter.isdigit() for letter in Path(item["path"]).name)
    names = [path.name for path in package.rglob("*") if path.is_file()]
    assert len(set(names)) == len(names)
    with Image.open(package / away["picture"]["path"]) as flat:
        assert flat.size == case.size
        assert flat.convert("RGBA").getextrema() == ((0, 0),) * 3 + ((255, 255),)

    otio_path = build / "timeline.otio"
    timeline = json.loads(otio_path.read_bytes())
    clips = [
        clip
        for track in timeline["tracks"]["children"]
        for clip in track["children"]
        if clip["OTIO_SCHEMA"] == "Clip.2"
    ]
    references = [c["media_references"]["DEFAULT_MEDIA"] for c in clips]
    assert [item["OTIO_SCHEMA"] for item in references] == [
        "ExternalReference.1",
        "ImageSequenceReference.1",
        "ExternalReference.1",
    ]
    assert references[0]["target_url"] == held["picture"]["path"]
    numbered = references[1]
    for index, frame in enumerate(moving["frames"]):
        number = numbered["start_frame"] + index * numbered["frame_step"]
        assert frame["picture"]["path"] == (
            f"{numbered['target_url_base']}{numbered['name_prefix']}"
            f"{number:0{numbered['frame_zero_padding']}d}{numbered['name_suffix']}"
        )
    assert all(clip["effects"] == [] for clip in clips)

    # The Resolve reader accepts the package, but stops before touching Resolve.
    attestation = output / "v2-attestation.json"
    signed = hashlib.sha256(attestation.read_bytes()).hexdigest()
    assert load_verified_package_v2(attestation, signed).view == view
    refused = run_workflow_delivery_v2(
        object(),
        attestation,
        signed,
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        allow_fractional_native=True,
    )
    assert refused["refusal"] == NATIVE_REFUSAL
    assert refused["status"] == "stopped_safely"

    # Even a package signed again with wrong bytes is refused when read.
    def drop_mask(copy: Path) -> None:
        (copy / moving["frames"][1]["mask"]["path"]).unlink()

    def swap_masks(copy: Path) -> None:
        one, two = (copy / moving["frames"][i]["mask"]["path"] for i in (0, 1))
        first_bytes = one.read_bytes()
        one.write_bytes(two.read_bytes())
        two.write_bytes(first_bytes)

    def recolor_fill(copy: Path) -> None:
        shutil.copy(copy / held["picture"]["path"], copy / away["picture"]["path"])

    def add_picture(copy: Path) -> None:
        shutil.copy(
            copy / held["picture"]["path"],
            copy / Path(held["picture"]["path"]).with_name("extra.png"),
        )

    def edit_otio(change: Callable[[list[Any]], None]) -> Callable[[Path], None]:
        def apply(copy: Path) -> None:
            (path,) = copy.glob("Builds/*/timeline.otio")
            document = json.loads(path.read_bytes())
            (children,) = [
                track["children"]
                for track in document["tracks"]["children"]
                if any(c["OTIO_SCHEMA"] == "Clip.2" for c in track["children"])
            ]
            change(children)
            path.write_text(json.dumps(document))

        return apply

    def show_page(children: list[Any]) -> None:
        reference = children[0]["media_references"]["DEFAULT_MEDIA"]
        reference["target_url"] = f"Media/Resolved/{case.source_id}.png"

    changes: list[tuple[Callable[[Path], None], str]] = [
        (drop_mask, "identity changed"),
        (swap_masks, "identity changed"),
        (recolor_fill, "boundary picture differs"),
        (add_picture, "missing or unrelated artifacts"),
        (edit_otio(show_page), "PDF pictures differ"),
        (edit_otio(lambda children: children.pop()), "duration differs"),
        (edit_otio(lambda children: children.reverse()), "PDF pictures differ"),
    ]
    for index, (change, reason) in enumerate(changes):
        copy = tmp_path / f"copy-{index}"
        shutil.copytree(package, copy)
        change(copy)
        _reseal(copy)
        with pytest.raises(V2PackageError, match=reason):
            verify_v2_package(copy)

    # Writing refuses too, and never uses the registered page instead.
    stage = output / "resolving_media"
    preparations = {
        key: Path(value)
        for key, value in json.loads(
            (stage / "preparation-paths.json").read_bytes()
        ).items()
    }
    inputs = first.root / "inputs" / JOB
    frozen = json.loads(next((first.root / "snapshots").glob("*.json")).read_bytes())
    pictures = {
        key: Path(value["path"] if isinstance(value, dict) else value)
        for key, value in frozen["inputs"].items()
        if key.startswith("ordinary-pdf:")
    }
    assert all(path.is_relative_to(inputs) for path in pictures.values())
    (original,) = (build / "Preparation/original").iterdir()
    manifest_path = output / "compiling" / "timeline-manifest.json"
    source_id = json.loads(manifest_path.read_bytes())["sources"][0]["id"]
    media = {**pictures, f"original:{source_id}": original}

    def write(name: str, files: Mapping[str, Path]) -> Path:
        target = tmp_path / name
        build_v2_package(
            manifest_path,
            output / "compiling" / "build-report.json",
            build / "script-document.json",
            stage / "compiler-dependencies.json",
            target,
            media_paths=files,
            preparation_paths=preparations,
        )
        return target

    again = write("again", media)
    assert {
        path.relative_to(again): path.read_bytes()
        for path in again.rglob("*")
        if path.is_file()
    } == {
        path.relative_to(package): path.read_bytes()
        for path in package.rglob("*")
        if path.is_file()
    }
    for key in (
        next(k for k in pictures if ":matte:" in k),
        next(k for k in pictures if ":frame:" in k),
    ):
        without = {name: path for name, path in media.items() if name != key}
        with pytest.raises(V2PackageError, match="media_paths key mismatch"):
            write("missing", without)
        with pytest.raises(V2PackageError, match="media_paths key mismatch"):
            write("missing", {**without, f"source:{source_id}": original})
        with pytest.raises(V2PackageError, match="media hash mismatch"):
            write("missing", {**media, key: original})
    assert not (tmp_path / "missing").exists()

    # With black-bar removal on, a PDF shot keeps its picture; the page it
    # replaced is not analyzed, and any other request for it is refused.
    document, dependencies, manifest, report = (
        json.loads((build / name).read_bytes())
        for name in (
            "script-document.json",
            "compiler-dependencies.json",
            "timeline-manifest.json",
            "build-report.json",
        )
    )
    prepared = _validate_preparations(
        document, dependencies, manifest, report, preparations
    )
    dependencies["authoringDefaults"]["hideEncodedBars"] = True
    intent = {"mode": "keep", "reason": "unsupported_picture_kind"}
    manifest["events"][0]["encodedBars"] = intent
    evidence = _make_encoded_bars_evidence(manifest, dependencies, prepared, {})
    assert evidence is not None
    assert evidence["events"][0]["decision"] == {
        "decision": "skip",
        "reason": "unsupported_picture_kind",
    }
    manifest["events"][0]["encodedBars"] = {"mode": "detect_and_fill"}
    with pytest.raises(V2PackageError, match="no delivered media artifact"):
        _make_encoded_bars_evidence(manifest, dependencies, prepared, {})


def _unused(*_: Any) -> Mapping[str, Any]:
    raise AssertionError("the PDF path must stay unused")


def test_off_by_default_and_never_added_to_an_older_build(
    tmp_path: Path, page: Page
) -> None:
    case = _case(tmp_path, page)
    base = json.dumps(
        case.inputs.dependencies, sort_keys=True, separators=(",", ":")
    ).encode()
    authority = FakePdfAuthority(page, [{"payloadId": PAYLOAD}])
    assert OrdinaryPdfBuild(authority, case.project, _unused).enabled is False
    for build in (None, case.pdf(authority, enabled=False, adapter=_unused)):
        assert _freeze(case, build) == (base, {}, [])
    assert authority.checks == 0
    # Frozen without PDF pictures, then the flag turns on before it resumes.
    (tmp_path / "inputs" / "dependencies.json").write_bytes(base)
    enabled = case.pdf(authority, adapter=_unused)
    assert _freeze(case, enabled) == (base, {}, [])
    # On, but nothing was chosen for this job.
    (tmp_path / "inputs" / "dependencies.json").unlink()
    nothing = case.pdf(FakePdfAuthority(page, []), adapter=_unused)
    assert _freeze(case, nothing) == (base, {}, [])
    assert _leftovers(case) == []


def test_supplied_metadata_cannot_bind_its_own_pictures(
    tmp_path: Path, page: Page
) -> None:
    case = _case(tmp_path, page)
    pins = {case.source_id: ("v1", page.source["rasterDigest"])}
    assert case.inputs.dependencies is not None
    checked_compiler_dependencies(case.inputs.dependencies, case.transport.data, pins)
    supplied = {**case.inputs.dependencies, "ordinaryPdfDeliveries": []}
    with pytest.raises(FrozenInputRefusal, match="unverified PDF pictures"):
        checked_compiler_dependencies(supplied, case.transport.data, pins)


@pytest.mark.slow
def test_refusals_leave_nothing_and_never_fall_back(tmp_path: Path, page: Page) -> None:
    case = _case(tmp_path, page)
    request = _request(page, [WIDE] * FRAMES, case.size, still=True)

    def refused(code: str, authority: FakePdfAuthority, **options: Any) -> None:
        with pytest.raises(OrdinaryPdfRefusal) as error:
            _freeze(case, case.pdf(authority, **options))
        assert error.value.code == code
        assert _leftovers(case) == []

    denied = FakePdfAuthority(page, [request], allowed=False)
    refused("access_refused", denied)
    assert denied.calls == 0
    # Access withdrawn while the page is being read.
    refused("preparation_refused", FakePdfAuthority(page, [request], refuse_call=3))
    wrong = json.loads(json.dumps(request))
    wrong["plan"]["mattes"][0]["pageIndex"] = 1
    refused("preparation_refused", FakePdfAuthority(page, [wrong]))
    refused("adapter_timeout", FakePdfAuthority(page, [request]), timeout=0.05)

    def lost_lease() -> None:
        raise AgentTransportRefusal("revoked lease")

    slow = case.pdf(FakePdfAuthority(page, [request]), heartbeat_seconds=0.01)
    with pytest.raises(AgentTransportRefusal, match="revoked lease"):
        _freeze(case, slow, lost_lease)
    assert _leftovers(case) == []


@pytest.mark.slow
def test_staged_pictures_are_exact_and_replay_refuses_changes(
    tmp_path: Path, page: Page
) -> None:
    case = _case(tmp_path, page)
    request = _request(page, [WIDE] * FRAMES, case.size, still=True)
    authority = FakePdfAuthority(page, [request])
    answers: list[dict[str, Any]] = []
    real = case.pdf(authority).adapter

    def keep(job: Any, answer: Any, heartbeat: Any) -> Mapping[str, Any]:
        answers.append(json.loads(json.dumps(real(job, answer, heartbeat))))
        return answers[-1]

    first = _freeze(case, case.pdf(authority, adapter=keep))
    replay = case.pdf(authority, enabled=False, adapter=_unused)
    assert _freeze(case, replay) == first
    key = f"ordinary-pdf:{PAYLOAD}:0:picture"

    authority.chosen = [_request(page, [MIDDLE] * FRAMES, case.size, still=True)]
    with pytest.raises(OrdinaryPdfRefusal, match="frozen_selection_changed"):
        _freeze(case, replay)
    authority.chosen = [request]
    original = first[1][key].read_bytes()
    first[1][key].write_bytes(original[:-1] + b"x")
    with pytest.raises(OrdinaryPdfRefusal, match="artifact_changed"):
        _freeze(case, replay)
    first[1][key].write_bytes(original)
    assert _freeze(case, replay) == first

    # A lying or damaged adapter answer never reaches the job's inputs.
    shutil.rmtree(case.root / "inputs" / "ordinary-pdf")
    outside = tmp_path / "outside.png"
    outside.write_bytes(original)
    link = case.project / "Media" / "link.png"
    link.symlink_to(outside)
    changed = case.project / "Media" / "changed.png"
    changed.write_bytes(original + b"x")
    for path, code in (
        (outside, "untrusted_artifact"),
        (link, "untrusted_artifact"),
        (changed, "artifact_changed"),
    ):
        answer = json.loads(json.dumps(answers[0]))
        answer["mediaPaths"][key] = str(path)
        lying = case.pdf(authority, adapter=lambda *_, a=answer: a)
        with pytest.raises(OrdinaryPdfRefusal) as error:
            _freeze(case, lying)
        assert error.value.code == code
        assert _leftovers(case) == []
