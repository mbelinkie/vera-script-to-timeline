"""Check what Resolve on this Mac offers, or test one item (#1317).

check    read the lists and print the report; --send also sends it to VERA
status   read only Resolve reachability and version; never send or store lists
test     try the named items in a throwaway Resolve project, then remember
record   save Resolve's raw answers, to replace the hand-written examples
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from .build_agent_service import (
    AgentCredentials,
    AgentTransportRefusal,
    LoopbackBuildTransport,
)
from .quote_template_registry import (
    QuoteRegistryError,
    ev24_profile,
    local_quote_template_registry,
)
from .resolve_inventory import (
    RememberedTests,
    ResolvePort,
    ResolveUnavailable,
    TestNotRun,
    build_report,
    check,
    check_reachability,
    run_test,
)

TOKEN_ENV = "VERA_AGENT_TOKEN"
_TESTS_FILE = Path(".local/state/vera/resolve-inventory/tests.json")


def known_profiles(project_id: str | None = None) -> dict[str, dict[str, Any]]:
    """A quote title belongs to the project it was installed for (#647)."""
    built_in = ev24_profile()
    try:
        installed = local_quote_template_registry().installed_profiles(project_id)
    except (OSError, QuoteRegistryError) as error:
        print(f"Installed quote templates were left out: {error}", file=sys.stderr)
        installed = {}
    return {built_in["settingSha256"]: built_in, **installed}


def record_answers(port: ResolvePort) -> dict[str, Any]:
    """Raw answers only. Preset settings are kept as hashes, never as content."""
    import hashlib

    answers: dict[str, Any] = {
        "installed": port.installed(),
        "running": port.running(),
        "templateFoldersFound": [root.path.is_dir() for root in port.template_roots()],
    }
    if not answers["installed"] or not answers["running"]:
        return answers
    with port.session() as session:
        names = session.render_preset_names()
        exports: dict[str, list[str | None]] = {}
        for name in names if isinstance(names, (list, tuple)) else ():
            if isinstance(name, str):
                # Twice, to see whether an unchanged preset exports identically.
                copies = [session.export_render_preset(name) for _ in range(2)]
                exports[name] = [
                    hashlib.sha256(copy).hexdigest() if copy else None
                    for copy in copies
                ]
        answers |= {
            "productName": session.product_name(),
            "version": session.version(),
            "renderPresets": names,
            "presetExports": exports,
        }
    return answers


def main(
    argv: Sequence[str] | None = None,
    *,
    port: ResolvePort | None = None,
    profiles: Mapping[str, Mapping[str, Any]] | None = None,
    tests_file: Path | None = None,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--resolve-app", type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status")
    checking = commands.add_parser("check")
    checking.add_argument("--send", metavar="URL", help="http://127.0.0.1:PORT")
    checking.add_argument("--project", help="VERA project id, with --send")
    checking.add_argument("--credential-version", type=int, default=1)
    testing = commands.add_parser("test")
    testing.add_argument("items", nargs="+", metavar="ITEM_ID")
    testing.add_argument(
        "--my-project-is-saved",
        action="store_true",
        help="required: the test replaces the project open in Resolve",
    )
    recording = commands.add_parser("record")
    recording.add_argument("file", type=Path)
    args = parser.parse_args(argv)
    if args.command == "test" and not args.my_project_is_saved:
        parser.error("save your Resolve project, then add --my-project-is-saved")
    if args.command == "check" and bool(args.send) != bool(args.project):
        parser.error("--send and --project go together")
    if port is None:
        from .resolve_inventory_native import NativeResolve

        port = NativeResolve(args.resolve_app)
    if args.command == "status":
        reachability = check_reachability(port)
        receipt = {
            "outcome": reachability.outcome,
            "checkedAt": now()
            .astimezone(UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
        }
        if reachability.outcome == "checked":
            receipt |= {
                "edition": reachability.edition,
                "version": reachability.version,
            }
        print(json.dumps(receipt))
        return 0
    remembered = RememberedTests(tests_file or Path.home() / _TESTS_FILE)
    try:
        if args.command == "record":
            text = json.dumps(record_answers(port), indent=2, ensure_ascii=False)
            args.file.write_text(text + "\n", encoding="utf-8")
            return 0
        if profiles is None:
            profiles = known_profiles(getattr(args, "project", None))
        checked_at = now()
        inventory = check(port, profiles)
        if args.command == "check":
            report = build_report(
                inventory,
                remembered.read(),
                check_id=str(uuid4()),
                checked_at=checked_at,
            )
            if args.send:
                LoopbackBuildTransport(
                    args.send,
                    AgentCredentials(
                        args.project,
                        os.environ.get(TOKEN_ENV, ""),
                        args.credential_version,
                    ),
                ).resolve_inventory(report)
            print(json.dumps(report, indent=2, ensure_ascii=False))
            return 0
        if inventory.outcome != "checked":
            raise TestNotRun(f"Resolve isn't ready: {inventory.outcome}")
        by_id = {item.id: item for item in inventory.items}
        unknown = [item_id for item_id in args.items if item_id not in by_id]
        if unknown:
            raise TestNotRun(f"not in Resolve on this Mac: {', '.join(unknown)}")
        for item_id in args.items:
            result = run_test(port, inventory, by_id[item_id], profiles, now)
            remembered.remember(item_id, result)
            print(f"{item_id}: {result['reason'] or 'passed'}")
        return 0
    except (AgentTransportRefusal, ResolveUnavailable, TestNotRun) as error:
        print(f"Stopped, nothing recorded for this step: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
