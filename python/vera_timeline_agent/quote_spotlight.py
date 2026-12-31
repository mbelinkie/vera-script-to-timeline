"""Bind a quote background to the exact retained passage for a Build."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

from .build_jobs import NeedsAction
from .narration.models import sha256_bytes

Json = dict[str, Any]


def highlighted_quotes(document: Json) -> Iterator[tuple[Json, list[Json]]]:
    for row in document.get("activeDraft", {}).get("blocks", []):
        if row.get("type") == "narration" and row.get("state") == "active":
            # The quote box can outlive its background. Undo restores the link.
            payloads = {
                slot["payload"].get("payloadId"): slot["payload"]
                for slot in row.get("primaryVisualSequence", {}).get("slots", [])
                if slot["kind"] == "content"
            }
            boxes = [
                event["quoteBox"]
                for event in row["overlayEvents"]
                if "quoteBox" in event
            ]
            for box in boxes:
                payload = payloads.get(box["backgroundPayloadId"])
                if box.get("highlightPassage") and payload is not None:
                    yield (
                        payload,
                        [
                            other
                            for other in boxes
                            if other["backgroundPayloadId"]
                            == box["backgroundPayloadId"]
                        ],
                    )


def quote_passage_revision(box: Json) -> Json:
    user_message = "The quote needs its saved passage picture and highlight rectangles."
    passage = box.get("passage")
    if (
        not passage
        or not box.get("researchQuoteUseId")
        or not box.get("researchProjectId")
    ):
        raise NeedsAction(user_message)
    picture = passage["picture"]
    original = picture["original"]
    width, height = original["width"], original["height"]
    rectangles = passage["rectangles"]
    if (
        picture["ownerKind"] != "quote"
        or picture["ownerId"] != box["researchQuoteId"]
        or picture["researchProjectId"] != box["researchProjectId"]
        or original["mimeType"] not in {"image/png", "image/jpeg"}
        or not rectangles
        or any(
            rect["x"] + rect["width"] > width or rect["y"] + rect["height"] > height
            for rect in rectangles
        )
    ):
        raise NeedsAction(user_message)
    revision = {
        "capture": {
            "rasterDigest": f"sha256:{original['sha256']}",
            "width": width,
            "height": height,
        },
        "groups": [
            {
                "id": box["researchQuoteUseId"],
                "regions": [{"shape": "box", "box": rect} for rect in rectangles],
            }
        ],
    }
    return {
        **revision,
        "revisionHash": sha256_bytes(
            (json.dumps(revision, sort_keys=True, indent=2) + "\n").encode()
        ),
    }


def bind_quote_passages(document: Json, dependencies: Json) -> None:
    """Project enabled backgrounds onto an ordinary still and the #169 matte path."""
    for payload, boxes in highlighted_quotes(document):
        if len(boxes) != 1:
            raise NeedsAction(
                "This quote background is shared. "
                "Highlighting the passage needs a background for just one quote."
            )
        box = boxes[0]
        payload_id = box["backgroundPayloadId"]
        revision = quote_passage_revision(box)
        if payload["kind"] != "visual":
            raise NeedsAction(
                "Attach the quote's background before building its passage highlight."
            )
        source = payload["source"]
        if (
            payload["pictureKind"] == "unresolved_visual"
            and source["kind"] == "unresolved_visual"
            and source.get("description") == "Find a picture for this Research quote."
            and not source.get("wantedPictureKind")
        ):
            payload["pictureKind"] = "image"
            payload["source"] = {
                "kind": "media_reference",
                "mediaReferenceId": box["researchQuoteUseId"],
            }
        elif payload["pictureKind"] != "image" or source["kind"] != "media_reference":
            raise NeedsAction(
                "Choose a still image background for the quote's passage highlight."
            )
        payload.pop("researchStill", None)
        payload.pop("showResearchStillCredit", None)
        payload["researchQuotePicture"] = box["passage"]["picture"]
        dependencies.setdefault("pageSpotlights", []).append(
            {
                "payloadId": payload_id,
                "revision": revision,
                "appearance": {"dimPercent": 55, "featherPageUnits": 5},
            }
        )
