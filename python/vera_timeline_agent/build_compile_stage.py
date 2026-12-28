"""Pinned local Node v2 compiler port; blocked reports never ship as packages."""

from __future__ import annotations

import copy
import json
from pathlib import Path

from .article_frame_stage import has_article_intent, verify_article_delivery
from .build_compiler_bridge import BridgeOutput, invoke_bridge
from .build_composition import (
    EffectState,
    FrozenBuildSnapshot,
    Inspection,
    StageEvidence,
)
from .build_jobs import BuildJobError, StageContext, publish_immutable_output
from .build_stage_receipt import canonical_json, hash_file
from .local_media_import import IMAGE_SUFFIXES
from .ordinary_pdf_delivery import verify_ordinary_pdf_artifacts


class CompileStagePort:
    @staticmethod
    def paths(context: StageContext, snapshot: FrozenBuildSnapshot) -> dict[str, Path]:
        root = snapshot.write_root / context.job_id / "compiling"
        return {
            "manifest": root / "timeline-manifest.json",
            "report": root / "build-report.json",
        }

    @staticmethod
    def dependencies(context: StageContext, snapshot: FrozenBuildSnapshot) -> Path:
        return (
            snapshot.write_root
            / context.job_id
            / "resolving_media"
            / "compiler-dependencies.json"
        )

    def _checked_compile(
        self,
        context: StageContext,
        snapshot: FrozenBuildSnapshot,
        *,
        verify_only: bool = False,
    ) -> BridgeOutput:
        base = self.dependencies(context, snapshot)
        prepared = json.loads(base.read_bytes())
        if "articleFrameDelivery" in prepared:
            raise BuildJobError("unexpected article binding in base dependencies")
        inventory_dir = base.parent / "article-frames"
        if has_article_intent(snapshot.build_document) or inventory_dir.exists():
            delivery = verify_article_delivery(
                snapshot,
                base,
                inventory_dir,
                renew=context.renew_lease,
            )
        else:
            delivery = None
        if delivery is not None:
            if delivery["baseDependenciesHash"] != "sha256:" + hash_file(base):
                raise BuildJobError(
                    "article base dependencies changed after verification"
                )
            derived = self.paths(context, snapshot)["manifest"].with_name(
                "article-compiler-dependencies.json"
            )
            if any(part.is_symlink() for part in (derived, *derived.parents)):
                raise BuildJobError("untrusted article compiler dependency path")
            derived_bytes = canonical_json(
                {**prepared, "articleFrameDelivery": delivery}
            )
            if verify_only:
                hash_file(derived)
                if derived.read_bytes() != derived_bytes:
                    raise BuildJobError("article compiler dependency binding changed")
            else:
                publish_immutable_output(derived, derived_bytes)
            result = invoke_bridge(
                "compile",
                snapshot.build_document,
                derived,
                article_base_dependencies=base,
            )
        else:
            result = invoke_bridge("compile", snapshot.build_document, base)
        previous = (
            snapshot.write_root
            / context.job_id
            / "resolving_media"
            / "media-needs.json"
        )
        if not previous.is_file():
            raise BuildJobError("no independently verified media requirements")
        needs = json.loads(previous.read_bytes())
        expected = copy.deepcopy(needs)
        original = json.loads(snapshot.file("dependencies").read_bytes())
        if original.get("ordinaryPdfDeliveries") != prepared.get(
            "ordinaryPdfDeliveries"
        ):
            raise BuildJobError("ordinary PDF delivery differs from frozen inputs")
        verify_ordinary_pdf_artifacts(
            prepared,
            snapshot.inputs,
            tuple(
                path.parent
                for name, path in snapshot.inputs.items()
                if name.startswith("ordinary-pdf:")
            ),
        )
        spotlight_payloads = {
            item["payloadId"] for item in original.get("pageSpotlights", [])
        }
        article_sources = {
            (item["payloadId"], item["mediaReferenceId"])
            for item in (delivery or {}).get("shots", [])
        }
        for row in expected["requirements"]:
            matches = [
                d
                for d in original["occurrenceResolutions"]
                if d["payloadId"] == row["payloadId"]
                and d["mediaReferenceId"] == row["mediaReferenceId"]
            ]
            final = [
                d
                for d in prepared["occurrenceResolutions"]
                if d["payloadId"] == row["payloadId"]
                and d["mediaReferenceId"] == row["mediaReferenceId"]
            ]
            if (
                len(matches) == len(final) == 1
                and (
                    matches[0]["sourceSnapshot"]["system"] == "local_import"
                    or (
                        matches[0]["sourceSnapshot"]["system"] == "captured_frame"
                        and matches[0].get("selectedPage")
                        and (
                            row["payloadId"] in spotlight_payloads
                            or (
                                (row["payloadId"], row["mediaReferenceId"])
                                in article_sources
                                and matches[0]["selectedPage"]
                                == final[0].get("selectedPage")
                                and matches[0]["sourceSnapshot"]
                                == final[0]["sourceSnapshot"]
                            )
                        )
                    )
                )
                and snapshot.file(f"source:{row['mediaReferenceId']}").suffix.lower()
                in IMAGE_SUFFIXES
                and matches[0]["preparedMediaRequirementKey"]
                == row.get("requirementKey")
            ):
                row["requirementKey"] = final[0]["preparedMediaRequirementKey"]
        if result.needs != expected:
            raise BuildJobError(
                "compiler temporal plan differs from pre-preparation plan"
            )
        if result.result["report"].get("status") != "ready":
            raise BuildJobError("blocked report is not a usable build")
        return result

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        if context.stage != "compiling":
            raise BuildJobError("wrong compiler stage")
        paths = self.paths(context, snapshot)
        if not any(path.exists() for path in paths.values()):
            return Inspection(EffectState.ABSENT)
        if any(not path.is_file() for path in paths.values()):
            return Inspection(EffectState.UNCERTAIN, reason="partial compiler output")
        result = self._checked_compile(context, snapshot, verify_only=True)
        for key, field in (("manifest", "manifestJson"), ("report", "reportJson")):
            if (
                paths[key].is_symlink()
                or paths[key].read_bytes() != result.result[field].encode()
            ):
                raise BuildJobError(
                    f"compiler {key} differs from pinned verified Node output"
                )
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                adapter_id="compiler-v2",
                adapter_version="compiler/v2",
                inputs={
                    snapshot.build_document_key: snapshot.build_document,
                    "preparedDependencies": self.dependencies(context, snapshot),
                    "mediaNeeds": snapshot.write_root
                    / context.job_id
                    / "resolving_media"
                    / "media-needs.json",
                },
                outputs=paths,
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        context.renew_lease()
        result = self._checked_compile(context, snapshot)
        paths = self.paths(context, snapshot)
        publish_immutable_output(
            paths["manifest"], result.result["manifestJson"].encode()
        )
        publish_immutable_output(paths["report"], result.result["reportJson"].encode())
