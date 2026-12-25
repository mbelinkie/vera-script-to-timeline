"""#2141: a Build draws a page saved in Research from its picture strips.

The page is made up. Its strips are JPEG, as the Chrome extension saves them, and
one join runs through the middle of a selected word. The Build agent, the Node
adapter, the media stage, the compiler and the package are the real ones. No PDF
renderer and no Resolve.
"""

from __future__ import annotations

import hashlib
import json
import math
import shutil
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest
import test_ordinary_pdf_build as pdf_build
from PIL import Image, ImageDraw
from test_issue382_build_agent import JOB, SNAPSHOT
from test_ordinary_pdf_build import (
    FRAMES,
    NODE,
    PAYLOAD,
    ROOT,
    Case,
    FakePdfAuthority,
    Page,
    _allow_media,
    _case,
    _check_registration,
    _freeze,
    _leftovers,
    _real_ports,
    _rect,
    _request,
)
from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.ordinary_pdf_build import (
    NodeOrdinaryPdfAdapter,
    OrdinaryPdfRefusal,
)
from vera_timeline_agent.ordinary_pdf_package import NATIVE_REFUSAL
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _canonical_json,
    _validate_manifest_semantics,
    verify_v2_package,
)
from vera_timeline_agent.workflow_v2 import run_workflow_delivery_v2

SIZE = (1920, 1080)
# Page points, on whole saved pixels at scale 2, so a painted edge is exact even when
# a close shot enlarges it. The second line's words cross the join at y = 4000.5.
WORDS: list[dict[str, Any]] = [
    {"id": "above", "x": 300.5, "y": 3960.5, "width": 71, "height": 19.5},
    {"id": "left", "x": 280.5, "y": 3991, "width": 63.5, "height": 20},
    {"id": "right", "x": 352, "y": 3991, "width": 81, "height": 20},
]
BAND = (700, 3900, 900, 4100)  # one flat colour across the same join
BAND_COLOR = (20, 60, 140)


def _uuid(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def _sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _compact(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


@dataclass(frozen=True)
class SavedPage:
    page: Page
    details: dict[str, Any]
    files: dict[str, tuple[str, bytes]]
    scale: float


def _saved_page(
    root: Path, scale: float, *, width: int = 1440, height: int = 8000
) -> SavedPage:
    """A long page, written the way Research stores one. Sizes are page points."""
    window = width
    width, height = math.floor(width * scale), math.floor(height * scale)
    picture = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(picture)
    for word in WORDS:
        # A pixel is ink when its centre lies in the word.
        x0, y0 = (math.ceil(word[k] * scale - 0.5) for k in ("x", "y"))
        x1 = math.ceil((word["x"] + word["width"]) * scale - 0.5) - 1
        y1 = math.ceil((word["y"] + word["height"]) * scale - 0.5) - 1
        draw.rectangle((x0, y0, x1, y1), fill="black")
    draw.rectangle([int(edge * scale) for edge in BAND], fill=BAND_COLOR)
    join = math.floor(min(4000.5, height / scale / 2) * scale)
    cuts = [0, join // 2, join, join + (height - join) // 2 + 1, height]
    strips, files = [], {}
    base = f"/api/projects/{_uuid(1)}/saved-pages/{_uuid(3)}"
    for index, (top, end) in enumerate(pairwise(cuts)):
        path = root / f"strip-{index}"
        picture.crop((0, top, width, end)).save(path, "JPEG", quality=92)
        raw = path.read_bytes()
        files[f"{base}/strips/{index}"] = ("image/jpeg", raw)
        strips.append(
            {
                "index": index,
                "top": top,
                "height": end - top,
                "width": width,
                "mimeType": "image/jpeg",
                "sha256": _sha(raw),
                "byteCount": len(raw),
            }
        )
    words = _compact(
        {
            "version": 1,
            "paragraphs": [{"rtl": False}],
            "words": [
                {
                    "text": word["id"],
                    **{k: word[k] for k in ("x", "y", "width", "height")},
                    "before": " " if index else "",
                    "paragraph": 0,
                    "rtl": False,
                }
                for index, word in enumerate(WORDS)
            ],
        }
    )
    shape = {
        "version": 1,
        "viewportWidth": window,
        "documentHeight": 9000,
        "scale": scale,
        "raster": {"width": width, "height": height},
    }
    kept = ("top", "height", "mimeType", "sha256")
    identity = {
        **shape,
        "strips": [{key: strip[key] for key in kept} for strip in strips],
        "words": _sha(words),
        "warnings": [],
    }
    details = {
        **shape,
        "id": _uuid(3),
        "projectId": _uuid(1),
        "sourceId": _uuid(2),
        "captureId": _uuid(4),
        "savedAt": "2026-12-25T00:00:00.000Z",
        "sha256": _sha(_compact(identity)),
        "captured": {"width": width / scale, "height": height / scale},
        "strips": strips,
        "words": {"count": 3, "sha256": _sha(words), "byteCount": len(words)},
        "warnings": [],
    }
    files[base] = ("application/json", _compact(details))
    files[f"{base}/words"] = ("application/json", words)
    (root / "page.json").write_bytes(_compact(details))
    result = subprocess.run(
        [*NODE, "saved", str(root)],
        check=True,
        capture_output=True,
        cwd=ROOT,
        timeout=60,
    )
    made = json.loads(result.stdout)
    overview = (root / "overview.png").read_bytes()
    page = Page(made["source"], {}, {}, {}, made["pin"], overview, b"", root)
    return SavedPage(page, details, files, scale)


@pytest.fixture(scope="module")
def saved(tmp_path_factory: pytest.TempPathFactory) -> SavedPage:
    return _saved_page(tmp_path_factory.mktemp("saved"), 2)


class SavedAuthority(FakePdfAuthority):
    """The trusted host, answering for one saved page."""

    def __init__(self, saved: SavedPage, chosen: list[dict[str, Any]]) -> None:
        super().__init__(saved.page, chosen)
        self.files = dict(saved.files)

    def call(self, method: str, params: list[Any]) -> Any:
        if method != "research.get":
            return super().call(method, params)
        self.calls += 1
        if not self.allowed or self.calls == self.refuse_call:
            raise PermissionError("private reason /secret/path")
        self.reads.append(params[0])
        found = self.files.get(params[0])
        if found is None:
            return {"status": 404, "contentType": "text/plain", "body": b"no"}
        return {"status": 200, "contentType": found[0], "body": found[1]}


def _shot(
    saved: SavedPage,
    points: list[tuple[float, float, float]],
    size: tuple[int, int] = SIZE,
    *,
    still: bool,
) -> dict[str, Any]:
    """Each camera is a left, top and width in page points."""
    sources = [
        _rect(
            x * saved.scale,
            y * saved.scale,
            width * saved.scale,
            width * saved.scale * size[1] / size[0],
        )
        for x, y, width in points
    ]
    request = _request(saved.page, sources, size, still=still)
    request["source"] = {"kind": "saved_page", "mode": "online"}
    plan, raster = request["plan"], saved.details["raster"]
    plan["plannerInput"]["authorizedSource"] = {"x": 0, "y": 0, **raster}
    plan["plannerInput"]["sampling"] = "bilinear"
    plan["mattes"][0].update(
        pdfDigest=saved.page.source["savedPageDigest"], pageIndex=1, words=WORDS
    )
    return request


def _adapter(**options: Any) -> NodeOrdinaryPdfAdapter:
    """The shipped process, on a Mac that has no PDF renderer."""
    return NodeOrdinaryPdfAdapter(None, **options)


WIDE = (0.0, 3700.0, 1440.0)
SHARP = (100.3, 3850.7, 960.0)  # exactly one saved pixel for each output pixel
TIGHT = (250.21, 3950.83, 240.0)


def _flat_across_the_join(picture: Path, camera: tuple[float, float, float]) -> None:
    """The band looks the same on both sides of the join and on it."""
    x, y, width = camera
    with Image.open(picture) as image:
        zoom = image.width / width
        column = round((800 - x) * zoom)
        middle = round((4000.5 - y) * zoom)
        rows = [
            image.convert("RGB").getpixel((column, middle + step))
            for step in range(-12, 13)
        ]
    for color in rows:
        assert isinstance(color, tuple)
        assert all(abs(a - b) <= 3 for a, b in zip(color, BAND_COLOR, strict=True))


@pytest.mark.slow
@pytest.mark.parametrize("size", [SIZE, (3840, 2160)], ids=["1080p", "4K"])
@pytest.mark.parametrize("shot", ["wide", "sharp", "tight", "moving"])
def test_masks_cover_words_across_a_join(
    tmp_path: Path, saved: SavedPage, size: tuple[int, int], shot: str
) -> None:
    case = _case(tmp_path, saved.page, size)
    cameras = {
        "wide": [WIDE] * FRAMES,
        "sharp": [SHARP] * FRAMES,
        "tight": [TIGHT] * FRAMES,
        "moving": [WIDE, SHARP, TIGHT],
    }[shot]
    request = _shot(saved, cameras, size, still=shot != "moving")
    build = case.pdf(SavedAuthority(saved, [request]), adapter=_adapter())
    raw, files, _ = _freeze(case, build)
    prefix = f"ordinary-pdf:{PAYLOAD}:0"
    for frame, camera in enumerate(cameras if shot == "moving" else cameras[:1]):
        name = f"frame:{frame}" if shot == "moving" else "picture"
        picture = files[f"{prefix}:{name}"]
        with Image.open(picture) as image:
            assert image.size == size
        if camera != TIGHT:
            _flat_across_the_join(picture, camera)
            # The band is not a selected word, so keep it out of the ink.
            picture = _without_band(picture, tmp_path / f"ink-{frame}.png", camera)
        _check_registration(picture, files[f"{prefix}:matte:{frame}"], cut=False)
    document, dependencies = tmp_path / "document.json", tmp_path / "deps.json"
    document.write_text(case.transport.data["documentJson"])
    dependencies.write_bytes(raw)
    assert invoke_bridge("needs", document, dependencies).needs["durationFrames"] == 3


def _without_band(
    picture: Path, target: Path, camera: tuple[float, float, float]
) -> Path:
    with Image.open(picture) as opened:
        image = opened.convert("RGB")
    zoom = image.width / camera[2]
    left = round((BAND[0] - 20 - camera[0]) * zoom)
    image.paste("white", (left, 0, image.width, image.height))
    image.save(target)
    return target


@pytest.fixture(scope="module")
def zoomed(tmp_path_factory: pytest.TempPathFactory) -> SavedPage:
    return _saved_page(tmp_path_factory.mktemp("zoomed"), 1.1)


@pytest.mark.slow
def test_a_wide_shot_has_no_dark_line_at_the_page_edge(
    tmp_path: Path, zoomed: SavedPage
) -> None:
    """Three pixels are averaged into one here, and 8,800 rows don't divide by
    three. The page is white to its last row and column, on black."""
    case = _case(tmp_path, zoomed.page)
    width = 5760 / 1.1
    request = _shot(
        zoomed, [(-1000, 8000 - width * 9 / 16, width)] * FRAMES, still=True
    )
    build = case.pdf(SavedAuthority(zoomed, [request]), adapter=_adapter())
    _, files, _ = _freeze(case, build)
    with Image.open(files[f"ordinary-pdf:{PAYLOAD}:0:picture"]) as image:
        left, right = round(1100 / 3), round((1100 + 1584) / 3)
        page = image.convert("L").crop((left + 1, 700, right - 1, 1080))
        assert min(page.tobytes()) > 250
        edge = image.convert("L").crop((right - 3, 700, right + 2, 701))
        # White straight to black: nothing in between.
        assert all(value > 250 or value < 5 for value in edge.tobytes())


@pytest.mark.slow
def test_a_4k_shot_just_under_half_size_is_drawn(
    tmp_path: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """It needs 29 million saved pixels at once, over the limit for one picture."""
    large = _saved_page(tmp_path_factory.mktemp("large"), 2, width=3440, height=4200)
    case = _case(tmp_path, large.page, (3840, 2160))
    request = _shot(large, [(-100, 2050, 3744)] * FRAMES, (3840, 2160), still=True)
    build = case.pdf(SavedAuthority(large, [request]), adapter=_adapter())
    _, files, _ = _freeze(case, build)
    with Image.open(files[f"ordinary-pdf:{PAYLOAD}:0:picture"]) as image:
        assert image.size == (3840, 2160)


@pytest.mark.slow
def test_words_stay_in_place_far_down_a_page_at_a_browser_zoom(
    tmp_path: Path, zoomed: SavedPage
) -> None:
    """At 1.1 the picture is not a whole number of points wide. Dividing by the
    window's width instead of using the saved scale would drift here."""
    case = _case(tmp_path, zoomed.page)
    request = _shot(zoomed, [TIGHT] * FRAMES, still=True)
    build = case.pdf(SavedAuthority(zoomed, [request]), adapter=_adapter())
    _, files, _ = _freeze(case, build)
    prefix = f"ordinary-pdf:{PAYLOAD}:0"
    picture, matte = files[f"{prefix}:picture"], files[f"{prefix}:matte:0"]
    _within_one_saved_pixel(picture, matte, SIZE[0] / (TIGHT[2] * 1.1))


def _within_one_saved_pixel(picture: Path, matte: Path, enlarged: float) -> None:
    """Enlarged, a painted edge can only be as exact as the saved pixel it is in."""
    with Image.open(picture) as image, Image.open(matte) as mask:
        ink = image.convert("L").point(lambda value: 255 if value < 128 else 0)
        opening = mask.getchannel("A").point(lambda value: 255 if value == 0 else 0)
    painted, opened = ink.getbbox(), opening.getbbox()
    assert painted is not None and opened is not None
    limit = enlarged / 2 + 1
    assert all(abs(a - b) <= limit for a, b in zip(painted, opened, strict=True))


@pytest.mark.slow
def test_real_build_ships_the_strips_and_replays_offline(
    tmp_path: Path, saved: SavedPage, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    case = _case(tmp_path, saved.page)
    authority = SavedAuthority(saved, [_shot(saved, [WIDE, SHARP, TIGHT], still=False)])
    ports, agent = _real_ports(case)
    first = agent(case.pdf(authority, adapter=_adapter()))
    assert first.run_one(JOB) == "queued"
    inputs = first.root / "inputs" / JOB
    frozen = {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()}

    # Research, the project's own copies and the feature are all gone now.
    shutil.rmtree(case.project / "Media")
    authority.files.clear()
    authority.reads.clear()

    def unavailable(*_: Any) -> Mapping[str, Any]:
        raise AssertionError("a frozen Build must not prepare pictures again")

    replay = case.pdf(authority, enabled=False, adapter=unavailable)
    _allow_media(case, first, ports)
    for _stage in range(4):
        state = agent(replay).run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        assert state != "failed", case.transport.reports[-1]
    assert authority.reads == []
    assert {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()} == frozen

    (package,) = (first.root / "outputs").glob("*/package")
    assert verify_v2_package(package).event_count == 1
    (build,) = package.glob("Builds/*")
    (event,) = json.loads((build / "delivery-view.json").read_bytes())["events"]
    pin = event["v2Event"]["ordinaryPdfComposite"]["delivery"]["pin"]
    assert pin["selectedPage"] == saved.page.source
    # The small overview is kept for provenance and is not timeline media.
    holders = {
        path.relative_to(package).parts[0]
        for path in package.rglob("*")
        if path.is_file() and path.read_bytes() == saved.page.raster
    }
    assert holders == {"Builds"}
    # The closest frame enlarges the saved pixels four times, and the report says so.
    report = json.loads((build / "build-report.json").read_bytes())
    (soft,) = [
        item
        for item in report["diagnostics"]
        if item.get("code") == "SAVED_PAGE_SHOT_SOFT"
    ]
    assert soft["severity"] == "warning"
    assert "to 400%" in soft["message"] and "add a PDF" in soft["message"]

    # Neither the warning nor the exact page can be dropped from a package.
    def change(name: str, edit: Any, reason: str) -> None:
        copy = tmp_path / f"copy-{reason[:4]}"
        shutil.copytree(package, copy)
        (path,) = copy.glob(f"Builds/*/{name}")
        value = json.loads(path.read_bytes())
        edit(value)
        path.write_bytes(_canonical_json(value))
        pdf_build._reseal(copy)
        with pytest.raises(V2PackageError):
            verify_v2_package(copy)

    change("build-report.json", lambda r: r["diagnostics"].clear(), "soft warning")
    change(
        "script-document.json",
        lambda d: d["activeDraft"]["blocks"][0]["payload"]["source"].update(
            savedPageDigest="sha256:" + "b" * 64
        ),
        "page changed",
    )
    _refuse_the_overview(package)

    attestation = package.parent / "v2-attestation.json"
    refused = run_workflow_delivery_v2(
        object(),
        attestation,
        _sha(attestation.read_bytes()),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="Local",
        allow_fractional_native=True,
    )
    assert refused["refusal"] == NATIVE_REFUSAL


def _refuse_the_overview(package: Path) -> None:
    """The same inputs with every trace of the drawn pictures taken out."""
    (build,) = package.glob("Builds/*")
    document, dependencies, manifest = (
        json.loads((build / name).read_bytes())
        for name in (
            "script-document.json",
            "compiler-dependencies.json",
            "timeline-manifest.json",
        )
    )
    del dependencies["ordinaryPdfDeliveries"]
    del manifest["events"][0]["ordinaryPdfComposite"]
    with pytest.raises(V2PackageError, match="without the pictures drawn from it"):
        _validate_manifest_semantics(document, dependencies, manifest)


def _bound(case: Case, saved: SavedPage, cameras: list[Any]) -> dict[str, Any]:
    request = _shot(saved, cameras, still=True)
    build = case.pdf(SavedAuthority(saved, [request]), adapter=_adapter())
    raw, _, _ = _freeze(case, build)
    value: dict[str, Any] = json.loads(raw)
    return value


@pytest.mark.slow
def test_refusals_leave_nothing_and_never_use_the_overview(
    tmp_path: Path, saved: SavedPage
) -> None:
    case = _case(tmp_path, saved.page)
    request = _shot(saved, [SHARP] * FRAMES, still=True)
    base = f"/api/projects/{_uuid(1)}/saved-pages/{_uuid(3)}"

    def refused(authority: SavedAuthority, code: str = "preparation_refused") -> None:
        with pytest.raises(OrdinaryPdfRefusal) as error:
            _freeze(case, case.pdf(authority, adapter=_adapter()))
        assert error.value.code == code
        assert _leftovers(case) == []
        kept = case.project / "Media" / "Pinned Saved Pages"
        assert not kept.exists() or list(kept.iterdir()) == []

    def changed(path: str, raw: bytes) -> SavedAuthority:
        authority = SavedAuthority(saved, [request])
        authority.files[path] = (authority.files[path][0], raw)
        return authority

    # One strip swapped for another, one changed byte, and a newer save.
    refused(changed(f"{base}/strips/2", saved.files[f"{base}/strips/1"][1]))
    words = saved.files[f"{base}/words"][1]
    refused(changed(f"{base}/words", words.replace(b"left", b"lift")))
    newer = {**saved.details, "sha256": "a" * 64}
    refused(changed(base, _compact(newer)))
    other = {**saved.details, "projectId": _uuid(9)}
    refused(changed(base, _compact(other)))
    denied = SavedAuthority(saved, [request])
    denied.allowed = False
    refused(denied, "access_refused")
    withdrawn = SavedAuthority(saved, [request])
    withdrawn.refuse_call = 5
    refused(withdrawn)


@pytest.mark.slow
def test_only_the_exact_kept_page_is_drawn_again(
    tmp_path: Path, saved: SavedPage
) -> None:
    case = _case(tmp_path, saved.page)
    first = _bound(case, saved, [SHARP] * FRAMES)
    (kept,) = (case.project / "Media" / "Pinned Saved Pages").iterdir()
    shutil.rmtree(tmp_path / "inputs")
    # Offline, the project's own copy gives the same pictures.
    request = _shot(saved, [SHARP] * FRAMES, still=True)
    request["source"]["mode"] = "offline"
    authority = SavedAuthority(saved, [request])
    raw, _, _ = _freeze(case, case.pdf(authority, adapter=_adapter()))
    assert json.loads(raw) == first
    assert authority.reads == []
    shutil.rmtree(tmp_path / "inputs")
    strip = kept / "strip-01"
    raw_strip = bytearray(strip.read_bytes())
    raw_strip[-20] ^= 1
    strip.write_bytes(raw_strip)
    with pytest.raises(OrdinaryPdfRefusal, match="preparation_refused"):
        _freeze(case, case.pdf(authority, adapter=_adapter()))
    assert _leftovers(case) == []


def test_a_pdf_still_needs_its_renderer(tmp_path: Path) -> None:
    root = tmp_path / "page"
    root.mkdir()
    page = pdf_build._page(root, pdf_build.LETTER)
    case = _case(tmp_path, page)
    request = _request(page, [pdf_build.WIDE] * FRAMES, SIZE, still=True)
    build = case.pdf(FakePdfAuthority(page, [request]), adapter=_adapter())
    with pytest.raises(OrdinaryPdfRefusal, match="renderer_unavailable"):
        _freeze(case, build)
