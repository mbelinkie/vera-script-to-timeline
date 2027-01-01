"""Install or list project-specific quote titles on the VERA workstation."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from uuid import uuid4

from .quote_template_registry import (
    QuoteProbeEvidence,
    QuoteRegistryError,
    local_quote_template_registry,
    profile_digest,
)
from .resolve_studio_versions import (
    QUOTE_TEMPLATE_IDENTITIES,
    unsupported_resolve_message,
)


def _probe(
    setting: bytes, profile: Mapping[str, Any], resolve_app: Path | None
) -> QuoteProbeEvidence:
    from .build_timeline_once import _external_resolve, exclusive_resolve_build
    from .placeholder_slate import transparent_graphic_carrier
    from .quote_box_native import configure_quote_box
    from .resolve_native_owner import require_idle_render_queue
    from .workflow_delivery import PublicResolveAdapter

    with exclusive_resolve_build(), TemporaryDirectory(prefix="quote-probe-") as temp:
        resolve = _external_resolve(resolve_app)
        adapter = PublicResolveAdapter(resolve)
        studio = adapter.connected_facts()
        if (
            studio.edition != "studio"
            or studio.suffix
            or (studio.version, studio.build) not in QUOTE_TEMPLATE_IDENTITIES
        ):
            raise QuoteRegistryError(
                unsupported_resolve_message(
                    studio.edition,
                    studio.version,
                    studio.build,
                    QUOTE_TEMPLATE_IDENTITIES,
                )
            )
        if resolve.GetCurrentPage() not in {"edit", "cut", "fusion"}:
            raise QuoteRegistryError(
                "Open the Resolve Edit, Cut or Fusion page to install"
            )
        adapter.manager = resolve.GetProjectManager()
        if adapter.manager is None:
            raise QuoteRegistryError("Resolve project manager is unavailable")
        folder = Path(temp)
        carrier = folder / "Quote Probe.png"
        carrier.write_bytes(transparent_graphic_carrier(1920, 1080))
        pinned = folder / "Quote Probe.setting"
        pinned.write_bytes(setting)
        name = "VERA Quote Template Check " + uuid4().hex[:12]
        current = adapter.manager.GetCurrentProject()
        if current is None:
            raise QuoteRegistryError(
                "Open an idle Resolve project before installing a quote template"
            )
        current_id = current.GetUniqueId()
        if not isinstance(current_id, str) or not current_id:
            raise QuoteRegistryError(
                "Current Resolve project has no verifiable identity"
            )
        require_idle_render_queue(current)
        selected = adapter.manager.GetCurrentProject()
        if selected is None or selected.GetUniqueId() != current_id:
            raise QuoteRegistryError(
                "Current Resolve project changed during install preflight"
            )
        try:
            adapter.create_project(name)
            adapter.assert_current_target()
            adapter.configure_project(
                {
                    "timelineFrameRate": "24",
                    "timelineResolutionWidth": "1920",
                    "timelineResolutionHeight": "1080",
                }
            )
            adapter.assert_current_target()
            adapter.import_media([("carrier", carrier)])
            adapter.create_timeline(name)
            adapter.configure_tracks(
                [{"id": "graphics", "kind": "video", "index": 1, "name": "Graphics"}]
            )
            duration = max(48, profile["fit"]["holdFrame"] + 1)
            adapter.assert_current_target()
            adapter.place_events(
                [
                    {
                        "id": "carrier",
                        "kind": "still",
                        "trackId": "graphics",
                        "sourceId": "carrier",
                        "recordRange": {"startFrame": 0, "durationFrames": duration},
                    }
                ]
            )
            items = adapter.timeline.GetItemListInTrack("video", 1)
            if not isinstance(items, (list, tuple)) or len(items) != 1:
                raise QuoteRegistryError(
                    "Resolve did not place the template test carrier"
                )
            adapter.assert_current_target()
            binding = configure_quote_box(
                items[0],
                pinned,
                {
                    "displayText": "The archive opens at noon.",
                    "speakerName": "Avery Chen",
                    "speakerTitle": "Archivist",
                    "citationText": "Café Nord",
                    "italicSpan": {"start": 0, "end": 9},
                },
                timeline_height=1080,
                profile=profile,
            )
            return QuoteProbeEvidence(
                profile["settingSha256"],
                profile_digest(profile),
                tuple(binding.values),
                dict(profile["graph"]),
                f"{studio.version} build {studio.build}",
                binding.panel_height,
                1080,
            )
        finally:
            if adapter.expected_project_id is not None:
                adapter.assert_current_target()
                if not adapter.manager.CloseProject(adapter.project):
                    raise QuoteRegistryError(
                        "Resolve did not close the disposable template check project"
                    )
            elif adapter.project is not None:
                raise QuoteRegistryError(
                    "Resolve created an unverified check project. "
                    "Inspect it before retrying."
                )


def main(argv: Sequence[str] | None = None) -> int:
    from .build_jobs import BuildJobError, NeedsAction, UncertainResult
    from .quote_box_native import QuoteBoxNativeError
    from .studio_spike import StudioSpikeError

    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    list_parser = commands.add_parser(
        "list", help="list validated titles for a VERA project"
    )
    list_parser.add_argument("project_id")
    install = commands.add_parser(
        "install", help="validate a trusted local title in a disposable Studio project"
    )
    install.add_argument("project_id")
    install.add_argument("--name", required=True)
    install.add_argument("--revision", required=True)
    install.add_argument("--profile", type=Path, required=True)
    install.add_argument("--setting", type=Path, required=True)
    install.add_argument("--resolve-app", type=Path)
    args = parser.parse_args(argv)
    try:
        registry = local_quote_template_registry()
        if args.command == "list":
            print(json.dumps(registry.choices(args.project_id)))
        else:
            profile = json.loads(args.profile.read_text(encoding="utf-8"))
            if not isinstance(profile, dict):
                raise QuoteRegistryError("Quote template profile must be a JSON object")
            record = registry.install_local(
                args.project_id,
                args.name,
                args.revision,
                profile,
                args.setting,
                lambda setting, profile: _probe(setting, profile, args.resolve_app),
            )
            print(json.dumps(record.registration_proof()))
    except (
        BuildJobError,
        NeedsAction,
        UncertainResult,
        StudioSpikeError,
        QuoteBoxNativeError,
        ValueError,
    ) as error:
        print(f"Quote template refused: {error}", file=sys.stderr)
        return 2
    except OSError:
        print(
            "Quote template refused: local install files are unavailable",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
