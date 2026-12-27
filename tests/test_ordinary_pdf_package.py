"""#1871: the picture list a package derives from one frozen PDF shot."""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import Any

import pytest
from PIL import Image
from vera_timeline_agent.ordinary_pdf_package import (
    PdfPackageError,
    _letters,
    check_pdf_events,
    fill_png,
    pdf_files,
    pdf_pictures,
    replaced_source_ids,
)

EVENT = "00000000-0000-4000-8000-000000000001"
PAYLOAD = "00000000-0000-4000-8000-00000000001f"
SIZE = {"width": 1920, "height": 1080}
FULL = {"x": 0, "y": 0, **SIZE}
RATE = {"numerator": 25, "denominator": 1}
PAGE = {"kind": "research_page_revision", "pageId": "page"}


def _picture(name: str) -> dict[str, Any]:
    return {"digest": f"sha256:{name}", **SIZE}


def _matte(first: int, end: int, picture: str) -> dict[str, Any]:
    return {
        "firstFrame": first,
        "endFrame": end,
        "pictureDigest": f"sha256:{picture}",
        "receiptDigest": "sha256:receipt",
        "artifact": _picture(f"mask-{first}"),
    }


def _case() -> tuple[dict[str, Any], dict[str, Any]]:
    """Two resting frames, two moving ones, one off the page; from frame 100."""

    def camera(frame: int, x: int) -> dict[str, Any]:
        source = {"x": x, "y": 0, "width": 960, "height": 540}
        return {
            "frame": frame,
            "geometry": {"source": source, "compositor": FULL, "footprint": FULL},
        }

    delivery = {
        "payloadId": PAYLOAD,
        "pin": {"selectedPage": PAGE},
        "clock": {"fps": RATE},
        "output": SIZE,
        "boundaryFill": "black",
        "segments": [
            {
                "kind": "still",
                "firstFrame": 0,
                "endFrame": 2,
                "cameraBaked": True,
                "picture": _picture("rest"),
                "frames": [camera(0, 0), camera(1, 0)],
                "mattes": [_matte(0, 1, "rest"), _matte(1, 2, "rest")],
            },
            {
                "kind": "sequence",
                "firstFrame": 2,
                "endFrame": 4,
                "cameraBaked": True,
                "manifestDigest": "sha256:manifest",
                "frames": [
                    {**camera(2, 5), "picture": _picture("move-2")},
                    {**camera(3, 9), "picture": _picture("move-3")},
                ],
                "mattes": [_matte(3, 4, "move-3")],
            },
            {
                "kind": "fill",
                "firstFrame": 4,
                "endFrame": 5,
                "frames": [camera(4, 9999)],
            },
        ],
    }
    geometry = {"source": FULL, "compositor": FULL, "footprint": FULL}
    event = {
        "eventId": EVENT,
        "kind": "primary_visual",
        "provenance": {"payloadId": PAYLOAD, "sourceId": "registered-page"},
        "recordRange": {"startFrame": 100, "endFrame": 105},
        "pictureTreatment": {"kind": "still_frame", "framingPolicy": "contain"},
        "ordinaryPdfComposite": {
            "delivery": delivery,
            "backgroundFrames": [
                {"frame": frame, "geometry": geometry if frame < 4 else None}
                for frame in range(5)
            ],
        },
    }
    manifest = {"timeline": {**SIZE, "frameRate": RATE}, "events": [event]}
    dependencies = {
        "ordinaryPdfDeliveries": [copy.deepcopy(delivery)],
        "occurrenceResolutions": [{"payloadId": PAYLOAD, "selectedPage": PAGE}],
    }
    return manifest, dependencies


def test_the_list_names_every_frame_and_its_own_mask() -> None:
    manifest, dependencies = _case()
    check_pdf_events(manifest, dependencies)
    (event,) = manifest["events"]
    still, moving, fill = pdf_pictures(event, "sha256:flat")["clips"]
    assert (still["startFrame"], still["durationFrames"]) == (100, 2)
    assert [(m["startFrame"], m["contentHash"]) for m in still["masks"]] == [
        (100, "sha256:mask-0"),
        (101, "sha256:mask-1"),
    ]
    assert [frame["mask"] and frame["mask"]["path"] for frame in moving["frames"]] == [
        None,
        moving["frames"][1]["picture"]["path"].replace("frame-", "mask-"),
    ]
    assert (fill["startFrame"], fill["picture"]["contentHash"]) == (104, "sha256:flat")
    # Every frozen file has one place in the package, and the list names it.
    files = pdf_files(event)
    assert len({path for _, path in files.values()}) == len(files) == 7


def test_a_page_is_left_out_only_when_no_event_shows_it() -> None:
    manifest, _ = _case()
    assert replaced_source_ids(manifest) == {"registered-page"}
    plain = copy.deepcopy(manifest["events"][0])
    del plain["ordinaryPdfComposite"]
    manifest["events"].append(plain)
    assert replaced_source_ids(manifest) == frozenset()


def _segment(event: dict[str, Any], index: int) -> Any:
    return event["ordinaryPdfComposite"]["delivery"]["segments"][index]


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda e: e.pop("ordinaryPdfComposite"), "events differ"),
        (lambda e: _segment(e, 0)["picture"].update(width=1919), "whole output"),
        (lambda e: _segment(e, 0)["frames"][1].update(geometry={}), "whole output"),
        (lambda e: _segment(e, 0)["frames"].pop(), "missing or repeated"),
        (lambda e: _segment(e, 1).update(firstFrame=3), "missing or repeated"),
        (
            lambda e: _segment(e, 1)["mattes"][0].update(pictureDigest="sha256:rest"),
            "does not match its picture",
        ),
        (
            lambda e: _segment(e, 1)["mattes"][0]["artifact"].update(height=1),
            "does not match its picture",
        ),
        (lambda e: e["recordRange"].update(endFrame=106), "whole time"),
        (
            lambda e: e["ordinaryPdfComposite"]["backgroundFrames"][0].update(
                geometry=None
            ),
            "whole time",
        ),
        (lambda e: e["pictureTreatment"].update(background={}), "background"),
    ],
)
def test_a_shot_that_is_not_exact_is_refused(
    change: Callable[[dict[str, Any]], Any], reason: str
) -> None:
    manifest, dependencies = _case()
    (event,) = manifest["events"]
    change(event)
    if "ordinaryPdfComposite" in event:
        # Even when the frozen inputs agree with the damaged event.
        dependencies["ordinaryPdfDeliveries"] = [
            copy.deepcopy(event["ordinaryPdfComposite"]["delivery"])
        ]
    with pytest.raises(PdfPackageError, match=reason):
        check_pdf_events(manifest, dependencies)


def test_an_event_cannot_differ_from_its_frozen_delivery_page_or_timeline() -> None:
    manifest, dependencies = _case()
    changed = copy.deepcopy(dependencies)
    changed["ordinaryPdfDeliveries"][0]["segments"][0]["picture"]["digest"] = "x"
    with pytest.raises(PdfPackageError, match="frozen delivery"):
        check_pdf_events(manifest, changed)
    changed = copy.deepcopy(dependencies)
    changed["occurrenceResolutions"][0]["selectedPage"] = {"pageId": "other"}
    with pytest.raises(PdfPackageError, match="different page"):
        check_pdf_events(manifest, changed)
    for key, value in (
        ("width", 3840),
        ("frameRate", {"numerator": 24, "denominator": 1}),
    ):
        other = copy.deepcopy(manifest)
        other["timeline"][key] = value
        with pytest.raises(PdfPackageError, match="size or rate"):
            check_pdf_events(other, dependencies)


def test_held_picture_names_have_no_digits_and_never_repeat() -> None:
    names = [_letters(index) for index in range(2000)]
    assert len(set(names)) == 2000
    assert all(name.isalpha() for name in names)
    assert (names[0], names[25], names[26], names[702]) == ("a", "z", "aa", "aaa")


@pytest.mark.parametrize(("fill", "alpha"), [("black", 255), ("transparent", 0)])
def test_boundary_pictures_are_flat_and_output_sized(
    tmp_path: Any, fill: str, alpha: int
) -> None:
    path = tmp_path / "fill.png"
    path.write_bytes(fill_png(3840, 2160, fill))
    with Image.open(path) as image:
        assert image.size == (3840, 2160)
        assert image.convert("RGBA").getextrema() == ((0, 0),) * 3 + ((alpha, alpha),)
