"""Freeze the workstation title revision and its graphics lane for a quote build."""

from __future__ import annotations

from typing import Any

from .build_jobs import BuildJobError
from .lower_third_native import (
    LOWER_THIRD_TEMPLATE_REVISION,
    StudioGraphicError,
    verify_installed_lower_third,
)
from .quote_box_native import (
    QUOTE_BOX_TEMPLATE_REVISION,
    QuoteBoxNativeError,
    verify_installed_quote_box_setting,
)
from .quote_template_registry import (
    QuoteRegistryError,
    QuoteTemplateRegistry,
    local_quote_template_registry,
)
from .table_native import installed_table_revision


def freeze_table_inputs(document: dict[str, Any], dependencies: dict[str, Any]) -> bool:
    """Freeze the observed workstation pin and reserve the shared graphics lane."""
    if not _uses_graphic(document, "table"):
        return False
    dependencies["tableTemplateRevision"] = installed_table_revision()
    return _ensure_graphics_track(dependencies, "Tables")


def freeze_lower_third_inputs(
    document: dict[str, Any], dependencies: dict[str, Any]
) -> bool:
    """Freeze the pinned workstation graphic only for an authored lower third."""
    if not _uses_graphic(document, "lowerThird"):
        return False
    try:
        verify_installed_lower_third()
    except StudioGraphicError:
        dependencies["lowerThirdTemplateRevision"] = None
    else:
        dependencies["lowerThirdTemplateRevision"] = LOWER_THIRD_TEMPLATE_REVISION
    return _ensure_graphics_track(dependencies, "Lower Thirds")


def _uses_graphic(document: dict[str, Any], key: str) -> bool:
    return any(
        key in event
        for block in document.get("activeDraft", {}).get("blocks", [])
        if block.get("type") == "narration" and block.get("state") == "active"
        for event in block.get("overlayEvents", [])
    )


def freeze_quote_box_inputs(
    document: dict[str, Any],
    dependencies: dict[str, Any],
    *,
    registry: QuoteTemplateRegistry | None = None,
) -> bool:
    """Replace caller-supplied proofs with verified, exact per-template bindings."""
    quotes = [
        event["quoteBox"]
        for block in document.get("activeDraft", {}).get("blocks", [])
        if block.get("type") == "narration" and block.get("state") == "active"
        for event in block.get("overlayEvents", [])
        if "quoteBox" in event
    ]
    if not quotes:
        return False

    dependencies.pop("quoteBoxTemplateBindings", None)
    dependencies["quoteBoxTemplateRevision"] = None
    if any("templateProjectRevisionId" not in quote for quote in quotes):
        try:
            verify_installed_quote_box_setting()
        except QuoteBoxNativeError:
            pass
        else:
            dependencies["quoteBoxTemplateRevision"] = QUOTE_BOX_TEMPLATE_REVISION

    pins = {
        (quote["templateProjectRevisionId"], quote["templateRevision"])
        for quote in quotes
        if "templateProjectRevisionId" in quote
    }
    if pins:
        bindings = []
        for revision, setting in sorted(pins):
            try:
                registry = registry or local_quote_template_registry()
                record = registry.resolve_pin(document["projectId"], revision, setting)
            except QuoteRegistryError:
                continue
            bindings.append(record.frozen_binding())
        dependencies["quoteBoxTemplateBindings"] = bindings

    return _ensure_graphics_track(dependencies, "Quote Boxes")


def _ensure_graphics_track(dependencies: dict[str, Any], titles: str) -> bool:
    tracks = dependencies["tracks"]
    roles = dependencies["roles"]
    overlays = roles["overlayTrackIds"]
    composition_tracks = {roles["primaryRootTrackId"], *roles["childTrackIds"]}
    if any(
        track["id"] in composition_tracks and track["index"] >= 4 for track in tracks
    ):
        raise BuildJobError(
            f"{titles} need V4 above the primary picture tracks. "
            "Move those tracks below V4 before building."
        )
    occupied = [
        track for track in tracks if track["kind"] == "video" and track["index"] == 4
    ]
    if len(occupied) == 1 and occupied[0]["id"] in overlays:
        return True
    has_quotes = "quoteBoxTemplateRevision" in dependencies
    track_id = "quote-graphics" if has_quotes else "graphics"
    name = "Quote Graphics" if has_quotes else "Graphics"
    if any(track["id"] == track_id for track in tracks):
        raise BuildJobError(
            "The graphics track conflicts with another configured track"
        )

    # A fresh build can insert a lane. Keep other tracks in the same relative order.
    if occupied:
        for track in tracks:
            if track["kind"] == "video" and track["index"] >= 4:
                track["index"] += 1
    tracks.append({"id": track_id, "kind": "video", "index": 4, "name": name})
    overlays.append(track_id)
    return True
