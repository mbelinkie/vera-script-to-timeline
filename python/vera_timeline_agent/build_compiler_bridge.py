"""Bounded local Node-24 v2 compilation/media-needs bridge with input pins."""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from .build_jobs import BuildJobError, NeedsAction
from .build_stage_receipt import hash_file

_ROOT = Path(__file__).resolve().parents[2]
_SCRIPTS = {
    "needs": _ROOT / "packages/contracts/src/build-media-needs-cli.ts",
    "compile": _ROOT / "packages/contracts/src/issue-190-compile-cli.ts",
    "article-plan": _ROOT / "packages/contracts/src/article-shot-plan-cli.ts",
}
_SCHEMAS = {
    "needs": "vera-build-media-needs/v1",
    "compile": "issue-190-v2-compile/v1",
    "article-plan": "vera-article-shot-plan/v1",
}


class BlockedBuildReport(BuildJobError):
    """A validated compiler response that explains why the build must stop."""

    def __init__(
        self, report_json: str, report: dict[str, Any], response: BridgeOutput
    ) -> None:
        self.report_json = report_json
        self.response = response
        messages = [
            diagnostic["message"]
            for diagnostic in report.get("diagnostics", [])
            if isinstance(diagnostic, dict)
            and isinstance(diagnostic.get("message"), str)
            and diagnostic.get("severity") in {"blocking", "error"}
        ]
        detail = " ".join(messages[:3])
        super().__init__(f"compiler report is not ready: {detail}")


class BlockedMediaNeeds(BuildJobError):
    """The compiler's own reasons why a script's media needs cannot be met."""

    def __init__(self, message: str, response: str) -> None:
        super().__init__(message)
        self.diagnostics: list[dict[str, Any]] = []
        try:
            found = json.loads(response)["needs"]["diagnostics"]
        except (KeyError, TypeError, ValueError):
            return
        if isinstance(found, list):
            self.diagnostics = [item for item in found if isinstance(item, dict)]


@dataclass(frozen=True)
class BridgeOutput:
    kind: str
    document_sha256: str
    dependencies_sha256: str
    data: dict[str, Any]

    @property
    def needs(self) -> dict[str, Any]:
        value = self.data["needs"]
        if not isinstance(value, dict) or value.get("ok") is not True:
            raise BuildJobError("media requirements not verified")
        return value

    @property
    def result(self) -> dict[str, Any]:
        value = self.data.get("result")
        if not isinstance(value, dict) or value.get("ok") is not True:
            raise BuildJobError("v2 compiler is blocked")
        return value


def invoke_bridge(
    kind: Literal["needs", "compile", "article-plan"],
    document: Path,
    dependencies: Path,
    *,
    timeout: float = 60.0,
    article_sample: tuple[str, int, int] | None = None,
    article_base_dependencies: Path | None = None,
) -> BridgeOutput:
    if kind not in _SCRIPTS:
        raise BuildJobError("unrecognized local compiler operation")
    if article_sample is not None and kind != "article-plan":
        raise BuildJobError("frame sampling requires the article planner")
    if article_base_dependencies is not None and kind != "compile":
        raise BuildJobError("article base dependencies require compilation")
    extra = [str(value) for value in article_sample] if article_sample else []
    raw_doc, raw_deps = hash_file(document), hash_file(dependencies)
    input_pins = [f"sha256:{raw_doc}", f"sha256:{raw_deps}"]
    if article_base_dependencies is not None:
        extra.append(str(article_base_dependencies))
        input_pins.append("sha256:" + hash_file(article_base_dependencies))
    script = _SCRIPTS[kind]
    hash_file(script)
    try:
        version = subprocess.run(
            ["node", "--version"],
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (FileNotFoundError, subprocess.SubprocessError) as error:
        raise NeedsAction("pinned Node compiler runtime is unavailable") from error
    if version.stdout.strip() != "v24.19.0":
        raise NeedsAction("local compiler requires pinned Node v24.19.0")
    try:
        result = subprocess.run(
            ["node", str(script), str(document), str(dependencies), *extra],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except (FileNotFoundError, subprocess.SubprocessError) as error:
        raise NeedsAction(
            "v2 compiler invocation failed or timed out; inspect before retry"
        ) from error
    if result.returncode != 0:
        message = f"v2 {kind} refused: {(result.stderr or result.stdout)[:2000]}"
        if kind == "needs":
            raise BlockedMediaNeeds(message, result.stdout)
        raise BuildJobError(message)
    if len(result.stdout) > 16_000_000:
        raise BuildJobError("compiler response exceeds maximum")
    try:
        data = json.loads(result.stdout)
    except (UnicodeError, ValueError) as error:
        raise BuildJobError("malformed local compiler output") from error
    if (
        not isinstance(data, dict)
        or data.get("schemaVersion") != _SCHEMAS[kind]
        or data.get("runtime") != "v24.19.0"
    ):
        raise BuildJobError("wrong compiler bridge schema/runtime")
    if data.get("inputs") != input_pins:
        raise BuildJobError("compiler bridge input digest differs from frozen bytes")
    if (
        hash_file(document) != raw_doc
        or hash_file(dependencies) != raw_deps
        or (
            article_base_dependencies is not None
            and "sha256:" + hash_file(article_base_dependencies) != input_pins[2]
        )
    ):
        raise BuildJobError("compiler input changed during compilation")
    if kind == "article-plan":
        plan = data.get("result")
        if not isinstance(plan, dict) or plan.get("ok") is not True:
            raise BuildJobError("article shot plan is blocked")
        if article_sample is None:
            if not isinstance(plan.get("entries"), list) or "request" in data:
                raise BuildJobError("unexpected article plan response")
        else:
            payload_id, start, end = article_sample
            samples = plan.get("samples")
            entry = plan.get("entry")
            if (
                data.get("request")
                != {"payloadId": payload_id, "startFrame": start, "endFrame": end}
                or not isinstance(entry, dict)
                or entry.get("payloadId") != payload_id
                or not isinstance(samples, list)
                or not 0 < end - start <= 1200
                or len(samples) != end - start
                or any(
                    not isinstance(sample, dict) or sample.get("recordFrame") != frame
                    for frame, sample in enumerate(samples, start)
                )
            ):
                raise BuildJobError(
                    "article frame batch differs from the requested occurrence or range"
                )
        return BridgeOutput(kind, raw_doc, raw_deps, data)
    needs = data.get("needs")
    if not isinstance(needs, dict) or needs.get("ok") is not True:
        raise BuildJobError("compiler media requirements are blocked")
    if kind == "compile":
        compiled = data.get("result")
        if not isinstance(compiled, dict) or compiled.get("ok") is not True:
            raise BuildJobError("compiler produced no successful manifest/report")
        report = compiled.get("report")
        raw_report = compiled.get("reportJson")
        if (
            isinstance(report, dict)
            and report.get("status") == "blocked"
            and isinstance(raw_report, str)
        ):
            try:
                if json.loads(raw_report) != report:
                    raise BuildJobError("compiler JSON differs from its parsed report")
            except ValueError as error:
                raise BuildJobError("compiler report JSON is malformed") from error
            raise BlockedBuildReport(
                raw_report, report, BridgeOutput(kind, raw_doc, raw_deps, data)
            )
        if not isinstance(report, dict) or report.get("status") != "ready":
            raise BuildJobError("compiler report is not ready")
        if not all(
            isinstance(compiled.get(field), str)
            for field in ("manifestJson", "reportJson")
        ):
            raise BuildJobError("compiler response lacks deterministic JSON")
    return BridgeOutput(kind, raw_doc, raw_deps, data)
