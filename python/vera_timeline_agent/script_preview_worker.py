"""Private host worker: JSON metadata, no browser input and no media on stdout."""

from __future__ import annotations

import json
import signal
import sys
import threading
from dataclasses import asdict
from fractions import Fraction
from pathlib import Path
from typing import Any

from .local_media_import_model import ClipUse, LocalImportApproval
from .media_preparation import MediaTools
from .research_authoring_media import select_cut_source
from .research_cut_binding import _frame_binding, cut_manifest_hash, verify_cut
from .script_preview_cache import (
    PreviewArtifact,
    ScriptPreviewCache,
    verify_preview_source,
)
from .script_preview_media import (
    PreviewClock,
    PreviewSource,
    resolve_kept_still_source,
    resolve_local_source,
    resolve_research_source,
)


def _source_wire(source: PreviewSource) -> dict[str, Any]:
    return asdict(source)


def _source(value: dict[str, Any]) -> PreviewSource:
    value = dict(value)
    value.pop("manifest_hash", None)
    value["path"] = Path(value["path"])
    if value["clock"] is not None:
        clock = value["clock"]
        for name in ("rate", "video_origin", "audio_origin"):
            if clock[name] is not None:
                clock[name] = Fraction(clock[name])
        value["clock"] = PreviewClock(**clock)
    return PreviewSource(**value)


def _write(value: object) -> None:
    print(json.dumps(value, default=str), flush=True)


def main() -> int:
    cancelled = threading.Event()

    def cancel(*_: object) -> None:
        cancelled.set()

    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGINT, cancel)
    tools = MediaTools(cancel=cancelled)
    try:
        command = json.loads(sys.stdin.readline(1024 * 1024))
        action = command["action"]
        if action == "resolve":
            selection = command["selection"]
            if selection["kind"] == "research":
                root = Path(command["mediaRoot"])
                export = (
                    Path(command["exportRoot"]) if command.get("exportRoot") else None
                )
                pin, binding = selection["pin"], selection["binding"]
                folder, require_revision = select_cut_source(root, export, pin)
                manifest_hash = cut_manifest_hash(folder, pin)
                previous = command.get("previous")
                source = None
                # A prior decoded clock is evidence only for identical verified
                # package bytes. Never accept a receipt from the browser.
                if (
                    previous is not None
                    and previous.get("manifest_hash") == manifest_hash
                ):
                    candidate = _source(previous)
                    path, digest = verify_cut(
                        folder, pin, require_revision=require_revision
                    )
                    if (
                        candidate.clock is not None
                        and candidate.path == path
                        and candidate.content_hash == digest
                        and binding
                        == _frame_binding(pin, digest, candidate.clock.frame_count)
                    ):
                        verify_preview_source(candidate, tools)
                        source = candidate
                if source is None:
                    source = resolve_research_source(root, export, pin, binding, tools)
                if cut_manifest_hash(folder, pin) != manifest_hash:
                    raise ValueError("Research manifest changed")
                _write({**_source_wire(source), "manifest_hash": manifest_hash})
                return 0
            elif selection["kind"] == "still":
                source = resolve_kept_still_source(
                    Path(command["mediaRoot"]),
                    selection["snapshot"],
                    selection["item"],
                    selection["manifest"],
                    tools,
                )
            elif selection["kind"] == "local":
                approval = dict(selection["approval"])
                for name in ("source_root", "project_root"):
                    approval[name] = Path(approval[name])
                approval["source_segments"] = tuple(approval["source_segments"])
                if approval.get("clip_use") is not None:
                    approval["clip_use"] = ClipUse(**approval["clip_use"])
                trusted = LocalImportApproval(**approval)
                source = resolve_local_source(
                    trusted,
                    state_root=Path(selection["stateRoot"]),
                    project_id=selection["projectId"],
                    media_reference_id=selection["mediaReferenceId"],
                    tools=tools,
                    authorize=lambda candidate: (
                        candidate == trusted and not cancelled.is_set()
                    ),
                )
            else:
                return 2
            _write(_source_wire(source))
            return 0
        source = _source(command["source"])
        cache = ScriptPreviewCache(
            Path(command["cacheRoot"]),
            protected_roots=tuple(Path(p) for p in command["protectedRoots"]),
        )
        if action == "lookup":
            result = cache.lookup(source, tools)
            _write(result.metadata() if result else None)
        elif action == "prepare":
            _write(cache.prepare(source, tools).metadata())
        elif action == "pin":
            with cache.pin(source, tools) as result:
                if result is None:
                    return 3
                name = command["name"]
                artifact = next(
                    (a for a in result.artifacts if a.path.name == name), None
                )
                if not isinstance(artifact, PreviewArtifact):
                    return 3
                _write(artifact.metadata())
                # Hold the eviction lease until the host closes its descriptor.
                # EOF also releases on host death. SIGTERM is cooperative.
                sys.stdin.read(1)
        else:
            return 2
        return 0
    except FileNotFoundError:
        return 3
    except PermissionError:
        return 5
    except (ValueError, KeyError, TypeError):
        return 4
    except (OSError, RuntimeError):
        return 7


if __name__ == "__main__":
    raise SystemExit(main())
