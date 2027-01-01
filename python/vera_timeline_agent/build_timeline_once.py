"""Foreground v2 compile inputs for the one-command Studio delivery path.

Compilation is intentionally independent of the native Resolve effect. The
subsequent phases consume these exact published manifest/report bytes.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import shlex
import stat
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from fractions import Fraction
from pathlib import Path
from time import perf_counter
from typing import Any, Literal, TypeVar, cast

from . import resolve_studio_versions, studio_spike
from .build_compiler_bridge import BlockedBuildReport, BridgeOutput, invoke_bridge
from .build_jobs import (
    BuildJobError,
    NeedsAction,
    UncertainResult,
    publish_immutable_output,
)
from .build_stage_receipt import hash_file
from .music_input import (
    MusicResolution,
    match_row_audio_treatment,
    music_event_id,
    resolve_music_bindings,
    verify_music_pins,
)
from .package_cache import default_cache_root
from .presenter_warning_validation import narration_trim_warnings
from .production_notes import omitted_note_warnings
from .quote_box_inputs import (
    freeze_lower_third_inputs,
    freeze_quote_box_inputs,
    freeze_table_inputs,
)
from .quote_template_registry import QuoteTemplateRegistry
from .row_timeline_map import make_row_timeline_map
from .still_credit import freeze_still_credit_inputs
from .table_native import highlight_word_warnings
from .v2_package import V2PackageError, build_v2_package, verify_v2_package
from .workflow_package import sha256
from .workflow_v2 import (
    QUALIFIED_CLI_ROUTE,
    DeliveryTargetKwargs,
    VerifiedPackageV2,
    load_verified_package_v2,
    run_workflow_delivery_v2,
)
from .workflow_v2_cli import attest_package_v2

T = TypeVar("T")
Bridge = Callable[[Literal["needs", "compile"], Path, Path], BridgeOutput]


@dataclass(frozen=True)
class BuildOptions:
    script: Path
    output: Path
    inputs: Path | None = None
    existing_project: str | None = None
    package_cache: Path | None = None
    resolve_app: Path | None = None
    quote_template_registry: QuoteTemplateRegistry | None = None
    # A Build uses the sound defaults frozen by Prep Media. An Update passes those
    # of the finished build instead, or None if it had none.
    row_audio_treatment: Mapping[str, Any] | Literal["prepared"] | None = "prepared"
    recover_assembly: Path | None = None
    allow_unverified_2997: bool = False


@dataclass(frozen=True)
class PreparedInputs:
    script: Path
    dependencies: Path
    needs_input: Path | None
    recorded_needs: Path | None
    preparation_paths: Path | None
    media_paths: Path | None


@dataclass(frozen=True)
class CompileResult:
    inputs: PreparedInputs
    output: Path
    manifest: Path
    report: Path
    needs: dict[str, Any]
    music_resolution: MusicResolution | None = None


@dataclass(frozen=True)
class DeliveryResult:
    project_name: str
    timeline_name: str
    frames: int
    numerator: int
    denominator: int
    named_transition_cuts: tuple[str, ...] = ()
    music_warnings: tuple[str, ...] = ()
    narration_trim_warnings: tuple[str, ...] = ()
    omitted_notes: tuple[str, ...] = ()
    table_highlight_warnings: tuple[str, ...] = ()
    bar_removal_outcomes: tuple[tuple[str, str], ...] = ()
    graphic_background_warning: str | None = None


@dataclass
class StageTimings:
    clock: Callable[[], float] = perf_counter
    emit: Callable[[str], None] = print
    package_detail: bool = False
    stages: list[tuple[str, float]] = field(default_factory=list)
    started: float = field(init=False)

    def __post_init__(self) -> None:
        self.started = self.clock()

    def run(self, name: str, work: Callable[[], T]) -> T:
        before = self.clock()
        try:
            value = work()
        except Exception:
            self.record(name, max(0.0, self.clock() - before), passed=False)
            raise
        self.record(name, max(0.0, self.clock() - before), passed=True)
        return value

    @contextmanager
    def span(self, name: str) -> Iterator[None]:
        """Report full wall time for a grouped step, including any failed exit."""
        started = self.clock()
        try:
            yield
        except BaseException:
            self.record(name, max(0.0, self.clock() - started), passed=False)
            raise
        else:
            self.record(name, max(0.0, self.clock() - started), passed=True)

    def record(self, name: str, elapsed: float, *, passed: bool) -> None:
        self.stages.append((name, elapsed))
        self.emit(f"{name}: {'PASS' if passed else 'FAIL'} ({elapsed:.2f}s)")

    def fail(self) -> None:
        total = max(0.0, self.clock() - self.started)
        self.emit(f"FAIL: timeline was not delivered; total {total:.2f}s")

    def finish(
        self, *, frames: int, numerator: int, denominator: int, passed: bool
    ) -> str:
        if frames < 0 or numerator <= 0 or denominator <= 0:
            raise ValueError("invalid timeline duration/frame rate")
        seconds = Fraction(frames * denominator, numerator)
        total = max(0.0, self.clock() - self.started)
        message = (
            f"{'PASS' if passed else 'FAIL'}: {frames} frames "
            f"({float(seconds):.3f}s timeline); total {total:.2f}s"
        )
        self.emit(message)
        return message


def _plain_path(path: Path, *, directory: bool = False) -> Path:
    """Refuse symlink traversal before a source or output is used."""
    absolute = path.absolute()
    if any(p.is_symlink() for p in (absolute, *absolute.parents)):
        raise BuildJobError("symbolic links are unsupported in build input paths")
    if directory:
        if not absolute.is_dir():
            raise BuildJobError("prepared inputs directory is unavailable")
    elif not absolute.is_file() or not stat.S_ISREG(absolute.stat().st_mode):
        raise BuildJobError("required prepared input is not a regular file")
    return absolute


def _read_json(path: Path) -> dict[str, Any]:
    regular = _plain_path(path)
    if regular.stat().st_size > 16 * 1024 * 1024:
        raise BuildJobError("prepared JSON exceeds 16 MiB")

    def unique_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise BuildJobError("duplicate key in prepared JSON")
            result[key] = value
        return result

    try:
        parsed = json.loads(
            regular.read_bytes(),
            object_pairs_hook=unique_pairs,
            parse_constant=lambda _: (_ for _ in ()).throw(ValueError()),
        )
    except (UnicodeError, ValueError) as error:
        raise BuildJobError("invalid prepared JSON") from error
    if not isinstance(parsed, dict):
        raise BuildJobError("prepared JSON must be an object")
    return parsed


def _companion(root: Path, filename: str) -> Path | None:
    candidates = (root / filename, root / "resolving_media" / filename)
    found = [path for path in candidates if path.exists() or path.is_symlink()]
    if len(found) > 1:
        raise BuildJobError(f"ambiguous prepared input: {filename}")
    return _plain_path(found[0]) if found else None


def select_prepared_inputs(options: BuildOptions) -> PreparedInputs:
    script = _plain_path(options.script)
    root = _plain_path(options.inputs or script.parent, directory=True)
    dependencies = _companion(root, "compiler-dependencies.json")
    if dependencies is None:
        raise NeedsAction("prepared compiler-dependencies.json is required")
    if _read_json(script).get("schemaVersion") != "script-document/v2":
        raise BuildJobError("script must be a v2 script document")
    deps = _read_json(dependencies)
    if deps.get("schemaVersion") != "compiler-dependencies/v2":
        raise BuildJobError("v2 prepared compiler dependencies are required")
    if not isinstance(deps.get("preparedMedia"), list) or not isinstance(
        deps.get("narrationTimingMaps"), list
    ):
        raise NeedsAction(
            "ready prepared media and narration timing inputs are required"
        )
    preparation_paths = _companion(root, "preparation-paths.json")
    if preparation_paths is not None:
        paths = _read_json(preparation_paths)
        if any(
            not isinstance(key, str)
            or not key
            or not isinstance(locator, str)
            or not Path(locator).is_absolute()
            for key, locator in paths.items()
        ):
            raise BuildJobError("invalid prepared media receipt mapping")
    return PreparedInputs(
        script=script,
        dependencies=dependencies,
        needs_input=_companion(root, "media-needs.dependencies.json"),
        recorded_needs=_companion(root, "media-needs.json"),
        preparation_paths=preparation_paths,
        media_paths=_companion(root, "media-paths.json"),
    )


def allocate_output(options: BuildOptions, inputs: PreparedInputs) -> Path:
    output = options.output.absolute()
    if any(
        path.is_relative_to(output) for path in (inputs.script, inputs.dependencies)
    ):
        raise BuildJobError("output cannot contain the input document or dependencies")
    if any(part.is_symlink() for part in (output, *output.parents)):
        raise BuildJobError("symbolic links are unsupported in output paths")
    if output.exists():
        raise BuildJobError("output already exists; choose a fresh output directory")
    try:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.mkdir(exist_ok=False)
    except FileExistsError as error:
        raise BuildJobError(
            "output already exists; choose a fresh output directory"
        ) from error
    return output


def _check_requirements(needs: dict[str, Any], inputs: PreparedInputs) -> None:
    requirements = needs.get("requirements")
    if not isinstance(requirements, list):
        raise BuildJobError("compiler returned invalid media requirements")
    required: set[str] = set()
    for row in requirements:
        if not isinstance(row, dict):
            raise BuildJobError("compiler returned invalid media requirement")
        if row.get("sourceSufficiency") not in (None, "sufficient"):
            raise NeedsAction("a selected source cannot satisfy the requested range")
        key = row.get("requirementKey")
        if key is not None:
            if not isinstance(key, str):
                raise BuildJobError("compiler returned invalid media requirement key")
            required.add(key)
    deps = _read_json(inputs.dependencies)
    bindings = deps["preparedMedia"]
    keys: list[str] = []
    for row in bindings:
        if not isinstance(row, dict) or not isinstance(row.get("requirementKey"), str):
            raise BuildJobError("invalid prepared media binding identity")
        keys.append(row["requirementKey"])
    if len(set(keys)) != len(keys):
        raise BuildJobError("duplicate prepared media binding identity")
    if set(keys) != required:
        raise NeedsAction(
            "prepared media does not match the script's media requirements"
        )
    if (
        inputs.preparation_paths is not None
        and set(_read_json(inputs.preparation_paths)) != required
    ):
        raise BuildJobError("prepared receipt mapping differs from media requirements")


def _cut_unmeasured_swish(
    document: Mapping[str, Any],
    dependencies: dict[str, Any],
    identity: tuple[str, str] | None,
) -> bool:
    missing = dependencies.get("missingResolveTransitions", [])
    if (
        identity is None
        or identity in resolve_studio_versions.SWISH_IDENTITIES
        or "Swish" in missing
        or not any(
            pair.get("effect") == "Swish" for pair in document.get("rowTransitions", [])
        )
    ):
        return False
    dependencies["missingResolveTransitions"] = [*missing, "Swish"]
    return True


def _installed_identity(resolve_app: Path | None) -> tuple[str, str] | None:
    """The selected app's version and build from its bundle. Never starts Resolve."""
    facts = studio_spike.detect_local_capabilities(
        app_path=resolve_app or studio_spike.DEFAULT_APP_PATH
    )
    found = studio_spike._bundle_identity(facts.bundle_version, facts.bundle_build)
    if found is None:
        return None
    major, minor, patch, build, _suffix = found
    return f"{major}.{minor}.{patch}", str(build)


def compile_prepared(
    options: BuildOptions,
    *,
    bridge: Bridge = invoke_bridge,
    timings: StageTimings | None = None,
    resolve_identity: tuple[str, str] | None = None,
) -> CompileResult:
    """Compile pinned inputs; never acquire media, spend money, or call Resolve.

    ``resolve_identity`` is the installed Studio this Build will use, if known. A
    Swish is a named Cut in any version it was not measured in (#2557).
    """
    reporter = timings or StageTimings()
    inputs = reporter.run("preparation", lambda: select_prepared_inputs(options))
    output = allocate_output(options, inputs)
    source_hash = hash_file(inputs.script)
    original_deps_hash = hash_file(inputs.dependencies)

    document = _read_json(inputs.script)

    def freeze_music() -> MusicResolution | None:
        if not document.get("rowAudioSpans"):
            return None
        original = _read_json(inputs.dependencies)
        media = _read_json(inputs.media_paths) if inputs.media_paths else {}
        resolved = resolve_music_bindings(document, original, media)
        if options.row_audio_treatment != "prepared":
            match_row_audio_treatment(
                resolved.dependencies, options.row_audio_treatment
            )
        if (
            hash_file(inputs.script) != source_hash
            or hash_file(inputs.dependencies) != original_deps_hash
        ):
            raise BuildJobError("compiler inputs changed during music resolution")
        return resolved

    music = reporter.run("music resolution", freeze_music)
    effective_deps = (
        music.dependencies if music is not None else _read_json(inputs.dependencies)
    )
    has_quotes = freeze_quote_box_inputs(
        document, effective_deps, registry=options.quote_template_registry
    )
    has_lower_thirds = freeze_lower_third_inputs(document, effective_deps)
    has_tables = freeze_table_inputs(document, effective_deps)
    has_still_credits = freeze_still_credit_inputs(document, effective_deps)
    cuts_swish = _cut_unmeasured_swish(document, effective_deps, resolve_identity)
    if (
        hash_file(inputs.script) != source_hash
        or hash_file(inputs.dependencies) != original_deps_hash
    ):
        raise BuildJobError("compiler inputs changed during graphic resolution")
    if (
        has_quotes
        or has_lower_thirds
        or has_tables
        or has_still_credits
        or cuts_swish
        or music is not None
    ):
        dependencies = output / "effective-compiler-dependencies.json"
        publish_immutable_output(
            dependencies,
            json.dumps(effective_deps, sort_keys=True, separators=(",", ":")).encode(),
        )
        media_paths = inputs.media_paths
        if media_paths is not None and music is not None:
            media_paths = output / "effective-media-paths.json"
            publish_immutable_output(
                media_paths,
                json.dumps(
                    music.media_paths, sort_keys=True, separators=(",", ":")
                ).encode(),
            )
        inputs = replace(inputs, dependencies=dependencies, media_paths=media_paths)
    deps_hash = hash_file(inputs.dependencies)

    def check_needs() -> dict[str, Any]:
        result = bridge("needs", inputs.script, inputs.dependencies)
        needs = result.needs
        if inputs.needs_input is not None:
            original = bridge("needs", inputs.script, inputs.needs_input)
            if original.needs != needs:
                raise BuildJobError("preparation changed the media-needs temporal plan")
        if (
            inputs.recorded_needs is not None
            and _read_json(inputs.recorded_needs) != needs
        ):
            raise BuildJobError("saved media-needs do not match this script")
        _check_requirements(needs, inputs)
        return needs

    needs = reporter.run("media needs", check_needs)

    def compile_once() -> BridgeOutput:
        blocked: BlockedBuildReport | None = None
        try:
            result = bridge("compile", inputs.script, inputs.dependencies)
        except BlockedBuildReport as error:
            blocked = error
            result = error.response
        if result.needs != needs:
            raise BuildJobError("compiler temporal plan differs from prepared media")
        if (
            result.document_sha256 != source_hash
            or result.dependencies_sha256 != deps_hash
            or hash_file(inputs.script) != source_hash
            or hash_file(inputs.dependencies) != deps_hash
            or hash_file(select_prepared_inputs(options).dependencies)
            != original_deps_hash
        ):
            raise BuildJobError("compiler inputs changed during this build")
        if music is not None:
            verify_music_pins(music)
        if blocked is not None:
            raise blocked
        compiled = result.result
        try:
            if (
                json.loads(compiled["manifestJson"]) != compiled["manifest"]
                or json.loads(compiled["reportJson"]) != compiled["report"]
            ):
                raise BuildJobError("compiler JSON differs from its parsed result")
        except (KeyError, TypeError, ValueError) as error:
            raise BuildJobError(
                "compiler did not produce canonical manifest/report"
            ) from error
        if compiled["report"].get("status") != "ready":
            raise BuildJobError("compiler report is not ready")
        return result

    try:
        result = reporter.run("compile", compile_once)
    except BlockedBuildReport as error:
        publish_immutable_output(
            output / "build-report.json", error.report_json.encode()
        )
        raise
    manifest = output / "timeline-manifest.json"
    report = output / "build-report.json"
    publish_immutable_output(manifest, result.result["manifestJson"].encode("utf-8"))
    publish_immutable_output(report, result.result["reportJson"].encode("utf-8"))
    receipt = (options.inputs or inputs.script.parent) / "prep-media.json"
    if receipt.is_file() and not receipt.is_symlink():
        try:
            preparation = _read_json(receipt)
            authored_digest = preparation.get("authoredDocumentDigest")
            if (
                preparation.get("preparedScriptSha256") == source_hash
                and isinstance(authored_digest, str)
                and re.fullmatch(r"sha256:[0-9a-f]{64}", authored_digest)
            ):
                publish_immutable_output(
                    output / "authored-document-digest.txt", authored_digest.encode()
                )
        except (OSError, ValueError, BuildJobError):
            # Warnings can still use the packaged document for an unmodified script.
            pass
    return CompileResult(inputs, output, manifest, report, needs, music)


def _checked_path_mapping(path: Path | None, label: str) -> dict[str, Path]:
    if path is None:
        raise NeedsAction(f"prepared {label}.json is required for packaging")
    rows = _read_json(path)
    paths: dict[str, Path] = {}
    for key, value in rows.items():
        if not isinstance(key, str) or not key or not isinstance(value, str):
            raise BuildJobError(f"invalid prepared {label} mapping")
        if not Path(value).is_absolute():
            raise BuildJobError(f"prepared {label} paths must be absolute")
        paths[key] = _plain_path(Path(value))
        hash_file(paths[key])
    return paths


@contextmanager
def exclusive_resolve_build(
    lock_path: Path | None = None,
) -> Iterator[None]:
    """One foreground writer per host; never remove the common lock file."""
    if lock_path is None:
        from .resolve_native_owner import (
            NativeOwnerError,
            acquire_native_owner,
            preflight_native_owner,
            release_native_owner,
        )

        try:
            descriptor = acquire_native_owner()
        except NativeOwnerError as error:
            if error.reason == "owner_busy":
                raise NeedsAction("Resolve is already building a timeline") from error
            raise NeedsAction("Resolve build lock is unavailable") from error
        try:
            # An unlocked flock does not prove a prior native write finished.
            # Check retained unknown-effect markers while we hold the lock.
            try:
                preflight_native_owner()
            except NativeOwnerError as error:
                if error.reason in {"parent_unresolved", "issue328_unresolved"}:
                    raise UncertainResult(
                        "Resolve has an unresolved prior native operation; "
                        "inspect it before attempting another build"
                    ) from error
                raise NeedsAction("Resolve build lock is unavailable") from error
            yield
        finally:
            release_native_owner(descriptor)
        return
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(lock_path, flags, 0o600)
    except OSError as error:
        raise NeedsAction("Resolve build lock is unavailable") from error
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise NeedsAction("Resolve build lock is not a regular file")
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise NeedsAction("Resolve is already building a timeline") from error
        yield
    finally:
        os.close(descriptor)


# Resolve persists the Preferences > System > General > External scripting using
# choice here. 1 is Local (the value of the measured, working Local host);
# anything else (None, Network, a missing or garbled value) is never accepted.
RESOLVE_PREFERENCES_FILE = (
    Path.home() / "Library/Preferences/Blackmagic Design/DaVinci Resolve/config.dat"
)
_SCRIPTING_MODE_LINE = re.compile(r"^System\.Scripting\.Mode\s*=\s*(\S+)\s*$")
_SCRIPTING_MODE_LOCAL = "1"


def _resolve_scripting_mode_is_local() -> bool:
    """True only when the saved Resolve preference says External scripting = Local."""
    try:
        text = RESOLVE_PREFERENCES_FILE.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    values = {
        match.group(1)
        for line in text.splitlines()
        if (match := _SCRIPTING_MODE_LINE.match(line.strip()))
    }
    return values == {_SCRIPTING_MODE_LOCAL}


def _external_resolve(resolve_app: Path | None = None) -> Any:
    """Connect to the selected app, refusing a different running Resolve build."""
    selected = resolve_app or studio_spike.DEFAULT_APP_PATH
    if resolve_app is not None and (
        selected.suffix != ".app"
        or not selected.is_absolute()
        or any(part.is_symlink() for part in (selected, *selected.parents))
    ):
        raise NeedsAction(
            "selected Resolve app must be an absolute, non-symlink .app bundle"
        )
    facts = studio_spike.detect_local_capabilities(app_path=selected)
    if not facts.app_installed or not facts.scripting_module_installed:
        raise NeedsAction(
            "DaVinci Resolve Studio is not running or external scripting is unavailable"
        )
    expected = studio_spike._bundle_identity(facts.bundle_version, facts.bundle_build)
    if (
        facts.mas_receipt
        or facts.bundle_identifier != studio_spike.BLACKMAGIC_BUNDLE_ID
        or expected is None
    ):
        raise NeedsAction("selected Resolve app has an invalid Studio bundle identity")
    # Check containment independently of the loader's loaded-file identity check.
    library = selected / "Contents/Libraries/Fusion/fusionscript.so"
    refusal = (
        "selected Resolve app has no matching Fusion scripting library; "
        "the library must be inside the selected app bundle"
    )
    try:
        bundle_root = selected.resolve(strict=True)
        canonical_library = library.resolve(strict=True)
        valid = (
            bundle_root.is_dir()
            and canonical_library.is_relative_to(bundle_root)
            and canonical_library.is_file()
            and (resolve_app is None or not library.is_symlink())
        )
    except (OSError, RuntimeError, ValueError) as error:
        raise NeedsAction(refusal) from error
    if not valid:
        raise NeedsAction(refusal)
    try:
        adapter = studio_spike.load_resolve_adapter(facts, scripting_library=library)
    except Exception as error:
        # The closed vendor scriptapp may raise rather than return None.
        raise NeedsAction(
            "DaVinci Resolve Studio is not running or external scripting is unavailable"
        ) from error
    if getattr(adapter, "resolve", None) is None:
        raise NeedsAction(
            "DaVinci Resolve Studio is not running or external scripting is unavailable"
        )
    try:
        connected = adapter.connected_facts()
    except Exception as error:
        raise NeedsAction("connected Resolve identity could not be verified") from error
    if (
        connected.product_name != "DaVinci Resolve Studio"
        or connected.edition != "studio"
        or not connected.scripting_available
        or studio_spike._connected_identity(connected) != expected
    ):
        raise NeedsAction(
            "connected Resolve Studio version/build does not match selected app; "
            "no project was modified"
        )
    identity = (connected.version, connected.build)
    requires_local = (
        identity in resolve_studio_versions.RESTRICTED_TRANSITION_IDENTITIES
        or identity in resolve_studio_versions.EDGE_WIPE_IDENTITIES
        or identity in resolve_studio_versions.SWISH_IDENTITIES
    )
    if (
        not connected.suffix
        and requires_local
        and not _resolve_scripting_mode_is_local()
    ):
        raise NeedsAction(
            f"Studio {connected.version} build {connected.build} transitions "
            "are measured only with External "
            "scripting set to Local; set it to Local in Resolve Preferences "
            "(or it could not be verified); no project was modified"
        )
    return cast(Any, adapter).resolve


def _require_workflow_status(
    result: dict[str, Any], expected: str, *, existing_project: bool = False
) -> None:
    if result.get("status") == expected and (
        expected != "verified"
        or (
            result.get("verified") is True
            and result.get("discrepancies") == []
            and result.get("partialTargetRetained") is False
        )
    ):
        return
    if result.get("partialTargetRetained"):
        found = result.get("discrepancies")
        detail = (
            f" ({result.get('failureStage') or 'readback'}: "
            f"{', '.join(sorted({str(item) for item in found}))})"
            if isinstance(found, list) and found
            else ""
        ) + "".join(f"; {line}" for line in result.get("sourceRangeDetails") or [])
        raise UncertainResult(
            (
                "Resolve native write is uncertain; named existing project retained; "
                "inspect it before another attempt"
                if existing_project
                else (
                    "Resolve native write is uncertain; "
                    "partial disposable project retained"
                )
            )
            + detail
        )
    if isinstance(result.get("refusal"), str):
        raise NeedsAction(result["refusal"])
    if (
        result.get("sourceAudioPresent") is True
        and result.get("sourceAudioNativeQualified") is False
        and result.get("failureStage") == "package validation"
    ):
        raise NeedsAction("native source-audio delivery awaits qualification")
    if result.get("nativeRateQualified") is False:
        raise NeedsAction("native fractional frame-rate delivery is unsupported")
    if expected == "verified" and result.get("status") == "verified":
        raise UncertainResult("Resolve verification is incomplete; target retained")
    raise BuildJobError(
        f"Resolve {result.get('failureStage', 'preflight')} refused before mutation"
    )


def package_compiled(
    compiled: CompileResult,
    *,
    timings: StageTimings,
    package_cache: Path | None = None,
) -> tuple[VerifiedPackageV2, Path, str]:
    """Package and attest immutable bytes. Never contacts Resolve."""
    if compiled.music_resolution is not None:
        verify_music_pins(compiled.music_resolution)

    if package_cache is not None:
        cache_root, output_root = package_cache.resolve(), compiled.output.resolve()
        if cache_root.is_relative_to(output_root) or output_root.is_relative_to(
            cache_root
        ):
            raise BuildJobError("package cache must be outside the build output")
    if compiled.inputs.preparation_paths is None:
        raise NeedsAction("prepared preparation-paths.json is required for packaging")
    media = _checked_path_mapping(compiled.inputs.media_paths, "media-paths")
    if compiled.music_resolution is not None:
        # Authored input uses the stable occurrence ID. The package carries
        # the same PCM bytes as both the original and delivered source.
        manifest = _read_json(compiled.manifest)
        music_sources = {
            event["eventId"]: event["provenance"]["sourceId"]
            for event in manifest["events"]
            if event["kind"] in {"music", "row_audio"}
        }
        spans = compiled.music_resolution.dependencies["musicBindings"]
        for span in spans:
            event_id = music_event_id(
                manifest["document"]["documentId"],
                span["spanId"],
                span["source"]["artifactId"],
            )
            path = media.pop(f"event:{event_id}", None)
            source_id = music_sources.get(event_id)
            if path is None or source_id is None:
                continue
            for key in (f"source:{source_id}", f"original:{source_id}"):
                if key in media:
                    raise BuildJobError(
                        "music media is already mapped to a package source"
                    )
                media[key] = path
    preparations = _checked_path_mapping(
        compiled.inputs.preparation_paths, "preparation-paths"
    )
    package_root = compiled.output / "package"

    def package_once() -> None:
        def record_detail(label: str, elapsed: float, passed: bool) -> None:
            timings.record(f"package/{label}", elapsed, passed=passed)

        built = build_v2_package(
            compiled.manifest,
            compiled.report,
            compiled.inputs.script,
            compiled.inputs.dependencies,
            package_root,
            media_paths=media,
            preparation_paths=preparations,
            package_cache=package_cache,
            cache_observer=(
                lambda reused, processed: (
                    timings.emit(
                        f"package cache: reused={reused} processed={processed}"
                    )
                    if package_cache is not None
                    else None
                )
            ),
            stage_observer=record_detail if timings.package_detail else None,
        )
        verified = (
            timings.run(
                "package/outer verification", lambda: verify_v2_package(package_root)
            )
            if timings.package_detail
            else verify_v2_package(package_root)
        )
        manifest = _read_json(compiled.manifest)
        if verified.build_id != built.build_id or verified.build_id != manifest.get(
            "buildId"
        ):
            raise BuildJobError("package build identity differs from compiler")

    try:
        timings.run("package", package_once)
    except V2PackageError as error:
        raise BuildJobError(
            "package could not be built from prepared local inputs"
        ) from error
    attestation = compiled.output / "v2-attestation.json"
    timings.run("attest", lambda: attest_package_v2(package_root, attestation))
    digest = sha256(attestation)
    checked = load_verified_package_v2(attestation, digest)
    if checked.root != package_root or checked.manifest != _read_json(
        compiled.manifest
    ):
        raise BuildJobError("attested package does not match compiled manifest")
    return checked, attestation, digest


def deliver_compiled(
    compiled: CompileResult,
    *,
    timings: StageTimings,
    existing_project: str | None = None,
    package_cache: Path | None = None,
    resolve_app: Path | None = None,
    quote_template_registry: QuoteTemplateRegistry | None = None,
    recover_assembly: Path | None = None,
    expected_project_id: str | None = None,
    allow_unverified_2997: bool = False,
) -> DeliveryResult:
    """Package immutable bytes and create one new Studio timeline target."""
    target_kwargs: DeliveryTargetKwargs = {}
    if expected_project_id is not None:
        target_kwargs["expected_project_id"] = expected_project_id
    if recover_assembly is not None:
        if existing_project is None:
            raise NeedsAction("assembly recovery requires an existing project")
        target_kwargs["assembly_recovery"] = _read_json(recover_assembly)
    checked, attestation, digest = package_compiled(
        compiled, timings=timings, package_cache=package_cache
    )

    with timings.span("Resolve step + check"), exclusive_resolve_build():
        resolve = timings.run(
            "connect",
            _external_resolve
            if resolve_app is None
            else lambda: _external_resolve(resolve_app),
        )
        preflight = timings.run(
            "preflight",
            lambda: run_workflow_delivery_v2(
                resolve,
                attestation,
                digest,
                external_scripting="Local",
                qualified_route=QUALIFIED_CLI_ROUTE,
                existing_project=existing_project,
                allow_fractional_native=existing_project is None,
                allow_unverified_2997=allow_unverified_2997,
                **target_kwargs,
            ),
        )
        _require_workflow_status(
            preflight, "preflight_passed", existing_project=existing_project is not None
        )
        native = run_workflow_delivery_v2(
            resolve,
            attestation,
            digest,
            action="build",
            quote_template_registry=quote_template_registry,
            authorize_new_nonproduction=True,
            external_scripting="Local",
            qualified_route=QUALIFIED_CLI_ROUTE,
            existing_project=existing_project,
            allow_fractional_native=existing_project is None,
            allow_unverified_2997=allow_unverified_2997,
            stage_observer=lambda label, elapsed, passed: timings.record(
                label, elapsed, passed=passed
            ),
            **target_kwargs,
        )
        receipt = native.get("failedAssemblyRecovery")
        if (
            existing_project is not None
            and native.get("status") == "mutation_failed"
            and native.get("partialTargetRetained") is True
            and isinstance(receipt, dict)
        ):
            receipt_path = compiled.output / "failed-assembly-recovery.json"
            try:
                publish_immutable_output(
                    receipt_path,
                    (json.dumps(receipt, sort_keys=True, indent=2) + "\n").encode(
                        "utf-8"
                    ),
                )
            except (OSError, BuildJobError, ValueError) as error:
                raise UncertainResult(
                    "Resolve failed build retained; recovery receipt could not "
                    "be saved; "
                    "inspect the target before another attempt"
                ) from error
            raise UncertainResult(
                "Resolve failed before creating the timeline; partial media retained. "
                "Inspect the named project, then explicitly retry with a fresh output "
                "directory and --recover-assembly " + shlex.quote(str(receipt_path))
            )
        _require_workflow_status(
            native, "verified", existing_project=existing_project is not None
        )
        # Resolve has already been saved and reopened. A missing/invalid map or
        # publication error is therefore an uncertain, retained-target result;
        # never reissue a native build in an attempt to repair local output.
        try:
            native_map = native["rowTimelineMap"]
            if not isinstance(native_map, dict):
                raise ValueError("verified native row map is missing")
            rows = native_map["rows"]
            if not isinstance(rows, list):
                raise ValueError("verified native rows are missing")
            items = [item for row in rows for item in row["items"]]
            expected_map = make_row_timeline_map(
                checked.manifest,
                checked.view,
                items,
                project_name=existing_project or checked.attestation["projectName"],
                resolve_project_id=native_map["resolveProjectId"],
                timeline_name=checked.attestation["timelineName"],
                timeline_id=native_map["timelineId"],
                version=2,
            )
            if expected_map != native_map:
                raise ValueError("verified native row map differs from delivery view")
            map_path = compiled.output / "row-timeline-map.json"
            if map_path.is_symlink() or map_path.exists():
                raise ValueError("row timeline map output already exists")
            publish_immutable_output(
                map_path,
                (json.dumps(expected_map, sort_keys=True, indent=2) + "\n").encode(
                    "utf-8"
                ),
            )
        except Exception as error:
            raise UncertainResult(
                "Resolve timeline saved and verified, but row map publication failed; "
                "target retained; inspect target/output before another build"
            ) from error

    timeline = checked.manifest["timeline"]
    return DeliveryResult(
        project_name=existing_project or checked.attestation["projectName"],
        timeline_name=checked.attestation["timelineName"],
        frames=timeline["durationFrames"],
        numerator=timeline["frameRate"]["numerator"],
        denominator=timeline["frameRate"]["denominator"],
        named_transition_cuts=tuple(
            str(plan["reason"])
            for plan in checked.manifest.get("transitions", [])
            if plan["disposition"] == "cut_insufficient_handles"
        ),
        music_warnings=tuple(
            f"{diagnostic['code']}: {diagnostic['message']}"
            for diagnostic in _read_json(compiled.report).get("diagnostics", [])
            if diagnostic.get("code")
            in {
                "MUSIC_FILE_MISSING",
                "MUSIC_SOURCE_SHORTER",
                "MUSIC_SPAN_INVALID",
                "MUSIC_SETTINGS_UNSUPPORTED",
                "SPEECH_OVER_NARRATION",
            }
        ),
        graphic_background_warning=(
            f"{background_warning['code']}: {background_warning['message']}"
            if (background_warning := native.get("graphicBackgroundWarning"))
            else None
        ),
        narration_trim_warnings=narration_trim_warnings(_read_json(compiled.report)),
        omitted_notes=omitted_note_warnings(_read_json(compiled.report)),
        table_highlight_warnings=highlight_word_warnings(_read_json(compiled.report)),
        bar_removal_outcomes=tuple(
            (outcome["eventId"], outcome.get("reason", "applied"))
            for outcome in native.get("barRemovalOutcomes", ())
        ),
    )


def build_once(options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
    return deliver_compiled(
        compile_prepared(
            options,
            timings=timings,
            resolve_identity=_installed_identity(options.resolve_app),
        ),
        timings=timings,
        existing_project=options.existing_project,
        package_cache=options.package_cache or default_cache_root(),
        resolve_app=options.resolve_app,
        quote_template_registry=options.quote_template_registry,
        recover_assembly=options.recover_assembly,
        allow_unverified_2997=options.allow_unverified_2997,
    )
