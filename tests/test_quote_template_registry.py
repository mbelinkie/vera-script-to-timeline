from __future__ import annotations

import hashlib
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent.quote_template_registry import (
    QuoteInstallIdentity,
    QuoteProbeEvidence,
    QuoteRegistryError,
    QuoteTemplateRegistry,
    ev24_profile,
    local_quote_template_registry,
    profile_digest,
    validate_profile,
)


def fixture(
    tmp_path: Path,
) -> tuple[QuoteTemplateRegistry, QuoteInstallIdentity, dict[str, Any], Path]:
    setting = tmp_path / "neutral.setting"
    setting.write_bytes(b"fake setting")
    profile = ev24_profile()
    profile["settingSha256"] = (
        "sha256:" + hashlib.sha256(setting.read_bytes()).hexdigest()
    )
    profile["fields"] = {
        "quote": "Quote",
        "speakerName": "Name",
        "speakerTitle": "Title",
        "citation": "Citation",
        "italicStart": "ItalicStart",
        "italicEnd": "ItalicEnd",
    }
    identity = QuoteInstallIdentity(
        "project-a",
        "revision_" + "a" * 24,
        "sha256:" + "b" * 64,
        profile["settingSha256"],
        profile_digest(profile),
    )
    registry = QuoteTemplateRegistry(
        tmp_path / "receipts",
        lambda value: value == identity,
        lambda _: setting,
    )
    return registry, identity, profile, setting


def proof(data: bytes, profile: Any) -> QuoteProbeEvidence:
    return QuoteProbeEvidence(
        "sha256:" + hashlib.sha256(data).hexdigest(),
        profile_digest(profile),
        tuple(sorted(validate_profile(profile))),
        profile["graph"],
        "fake Studio",
        400,
        1080,
    )


def test_ev24_profile_is_unchanged() -> None:
    assert "Speaker" in validate_profile(ev24_profile())


def test_separate_install_restart_and_exact_resolution(tmp_path: Path) -> None:
    registry, identity, profile, setting = fixture(tmp_path)
    record = registry.install(identity, profile, proof)
    restarted = QuoteTemplateRegistry(
        tmp_path / "receipts",
        lambda value: value == identity,
        lambda _: setting,
    )
    assert restarted.resolve(identity) == record
    assert (
        restarted.resolve_pin(
            identity.project_id, identity.project_revision_id, identity.setting_sha256
        ).frozen_binding()
        == record.frozen_binding()
    )
    with pytest.raises(QuoteRegistryError, match="identity mismatch"):
        restarted.resolve_pin(
            "other", identity.project_revision_id, identity.setting_sha256
        )
    with pytest.raises(QuoteRegistryError, match="identity mismatch"):
        restarted.resolve_pin(
            identity.project_id, identity.project_revision_id, "sha256:" + "0" * 64
        )
    revoked = QuoteTemplateRegistry(
        tmp_path / "receipts", lambda _: False, lambda _: setting
    )
    with pytest.raises(QuoteRegistryError, match="Unauthorized"):
        revoked.resolve_pin(
            identity.project_id, identity.project_revision_id, identity.setting_sha256
        )

    with pytest.raises(QuoteRegistryError, match="Unauthorized"):
        restarted.resolve(replace(identity, project_id="other"))
    with pytest.raises(QuoteRegistryError, match="already registered"):
        restarted.install(identity, profile, proof)
    setting.write_bytes(b"changed")
    with pytest.raises(QuoteRegistryError, match="SHA mismatch"):
        restarted.resolve(identity)


@pytest.mark.parametrize("missing", ["Title", "ItalicStart"])
def test_missing_native_control_never_publishes(tmp_path: Path, missing: str) -> None:
    registry, identity, profile, _ = fixture(tmp_path)

    def bad_probe(data: bytes, candidate: Any) -> QuoteProbeEvidence:
        evidence = proof(data, candidate)
        return replace(
            evidence,
            verified_controls=tuple(
                name for name in evidence.verified_controls if name != missing
            ),
        )

    with pytest.raises(QuoteRegistryError, match=missing):
        registry.install(identity, profile, bad_probe)
    assert not list((tmp_path / "receipts").glob("*.json"))


def test_wrong_hash_or_unauthorized_revision_never_probes(tmp_path: Path) -> None:
    registry, identity, profile, setting = fixture(tmp_path)

    def never_probe(data: bytes, candidate: Any) -> QuoteProbeEvidence:
        pytest.fail("must refuse before native probe")

    with pytest.raises(QuoteRegistryError, match="Unauthorized"):
        registry.install(replace(identity, project_id="other"), profile, never_probe)
    setting.write_bytes(b"wrong bytes")
    with pytest.raises(QuoteRegistryError, match="SHA mismatch"):
        registry.install(identity, profile, never_probe)
    assert not list((tmp_path / "receipts").glob("*.json"))


def test_declared_control_collision_and_missing_title(tmp_path: Path) -> None:
    _, _, profile, _ = fixture(tmp_path)
    profile["fields"]["speakerTitle"] = "Name"
    with pytest.raises(QuoteRegistryError, match="unique"):
        validate_profile(profile)
    del profile["fields"]["speakerTitle"]
    with pytest.raises(QuoteRegistryError, match="speakerTitle"):
        validate_profile(profile)


def test_workstation_install_is_discoverable_and_freezes_exact_pin(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent.quote_box_inputs import freeze_quote_box_inputs

    _, _, profile, setting = fixture(tmp_path)
    project = "10000000-0000-4000-8000-000000000001"
    other_project = "10000000-0000-4000-8000-000000000002"
    root = tmp_path / "workstation"
    monkeypatch.setenv("VERA_QUOTE_TEMPLATE_ROOT", str(root))
    registry = local_quote_template_registry()

    def missing_title(data: bytes, candidate: Any) -> QuoteProbeEvidence:
        evidence = proof(data, candidate)
        return replace(
            evidence,
            verified_controls=tuple(
                control for control in evidence.verified_controls if control != "Title"
            ),
        )

    with pytest.raises(QuoteRegistryError, match="Title"):
        registry.install_local(
            project, "Second title", "1", profile, setting, missing_title
        )
    assert registry.choices(project) == []

    record = registry.install_local(
        project, "Second title", "1", profile, setting, proof
    )
    identity = record.identity
    assert local_quote_template_registry().choices(project) == [
        {
            "projectId": project,
            "projectRevisionId": identity.project_revision_id,
            "displayName": "Second title",
            "revisionLabel": "1",
            "settingSha256": identity.setting_sha256,
            "attribution": "separate",
        }
    ]
    assert registry.choices(other_project) == []
    project_revision = identity.project_revision_id
    document = {
        "projectId": project,
        "activeDraft": {
            "blocks": [
                {
                    "type": "narration",
                    "state": "active",
                    "overlayEvents": [
                        {
                            "quoteBox": {
                                "templateProjectRevisionId": project_revision,
                                "templateRevision": identity.setting_sha256,
                            }
                        }
                    ],
                }
            ]
        },
    }
    deps: dict[str, Any] = {
        "tracks": [{"id": "picture", "kind": "video", "index": 1, "name": "Picture"}],
        "roles": {
            "overlayTrackIds": [],
            "primaryRootTrackId": "picture",
            "childTrackIds": [],
        },
    }
    assert freeze_quote_box_inputs(document, deps)
    assert deps["quoteBoxTemplateBindings"] == [record.frozen_binding()]

    (root / f"{identity.project_revision_id}.json").unlink()
    assert registry.choices(project) == []
    assert freeze_quote_box_inputs(document, deps)
    assert deps["quoteBoxTemplateBindings"] == []
