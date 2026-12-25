"""Unit checks for E5 production IaC, 90-day WORM storage config, and deploy diagnostics."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from archive_worker.storage import ArchiveConfiguration, ArchiveUnavailable
from cfnlint.decode import decode

from scripts import production


def test_production_e5_template_enforces_90d_worm_kms_separation_and_least_privilege() -> None:
    template, matches = decode(Path("infra/aws/production-e5.yaml"))
    assert not matches
    assert isinstance(template, dict)
    resources: dict[str, Any] = template["Resources"]

    # Cognito enforces TOTP MFA and admin-only recovery.
    pool = resources["Pool"]["Properties"]
    assert pool["MfaConfiguration"] == "ON"
    assert pool["EnabledMfas"] == ["SOFTWARE_TOKEN_MFA"]
    assert pool["AccountRecoverySetting"]["RecoveryMechanisms"] == [
        {"Name": "admin_only", "Priority": 1}
    ]
    assert pool["DeletionProtection"] == "ACTIVE"

    # WORM S3 bucket enforces 90-day COMPLIANCE retention and Retain deletion policy.
    bucket = resources["EvidenceBucket"]
    assert bucket["DeletionPolicy"] == "Retain"
    assert bucket["UpdateReplacePolicy"] == "Retain"
    lock = bucket["Properties"]["ObjectLockConfiguration"]["Rule"]["DefaultRetention"]
    assert lock == {"Mode": "COMPLIANCE", "Days": 90}

    # Separate encryption and signing KMS keys both retained and protected from app role deletion.
    for key_name in ["EncryptionKey", "SigningKey"]:
        key = resources[key_name]
        assert key["DeletionPolicy"] == "Retain"
        statements = key["Properties"]["KeyPolicy"]["Statement"]
        deny = next(s for s in statements if s["Effect"] == "Deny")
        assert "kms:ScheduleKeyDeletion" in deny["Action"]
        assert "kms:DisableKey" in deny["Action"]
    assert resources["SigningKey"]["Properties"]["KeySpec"] == "RSA_3072"
    assert resources["SigningKey"]["Properties"]["KeyUsage"] == "SIGN_VERIFY"

    # Independent verifier role has NO s3:PutObject and NO kms:Sign.
    verifier_actions = [
        action
        for stmt in resources["VerifierRole"]["Properties"]["Policies"][0]["PolicyDocument"][
            "Statement"
        ]
        for action in stmt["Action"]
    ]
    assert "s3:PutObject" not in verifier_actions
    assert "kms:Sign" not in verifier_actions
    assert "kms:Verify" in verifier_actions
    assert "s3:GetObjectVersion" in verifier_actions
    trust_cond = resources["VerifierRole"]["Properties"]["AssumeRolePolicyDocument"]["Statement"][
        0
    ]["Condition"]["StringEquals"]
    assert trust_cond["token.actions.githubusercontent.com:sub"] == (
        "repo:A-PerfectStranger@144553443/special-funicular@1449067177:ref:refs/heads/main"
    )

    # Notifier role has NO S3/KMS access at all.
    assert "Policies" not in resources["NotifierTaskRole"]["Properties"]


def test_archive_configuration_gates_production_behind_e5_and_90_days(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base_env = {
        "ARCHIVE_BUCKET": "retiro-production-worm-028364485203",
        "ARCHIVE_KMS_KEY_ARN": "arn:aws:kms:us-east-1:028364485203:key/enc-1",
        "MANIFEST_KMS_KEY_ARN": "arn:aws:kms:us-east-1:028364485203:key/sign-1",
        "AWS_REGION": "us-east-1",
    }
    for k, v in base_env.items():
        monkeypatch.setenv(k, v)

    # Uncommissioned production MUST be rejected even with 90 days.
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("E5_PRODUCTION_COMMISSIONED", "false")
    monkeypatch.setenv("ARCHIVE_RETENTION_DAYS", "90")
    with pytest.raises(ArchiveUnavailable):
        ArchiveConfiguration.configured()

    # Commissioned production with 7 days MUST be rejected (requires 90 per retention.json).
    monkeypatch.setenv("E5_PRODUCTION_COMMISSIONED", "true")
    monkeypatch.setenv("ARCHIVE_RETENTION_DAYS", "7")
    with pytest.raises(ArchiveUnavailable):
        ArchiveConfiguration.configured()

    # Commissioned production with 90 days and distinct keys is accepted.
    monkeypatch.setenv("ARCHIVE_RETENTION_DAYS", "90")
    cfg = ArchiveConfiguration.configured()
    assert cfg.retention_days == 90


def test_production_failure_maps_deploy_errors_to_sanitized_codes(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    err = RuntimeError("BLOCKED: production digest/TLS/readiness verification failed")
    err.production_stage = "PRODUCTION_DEPLOY"  # type: ignore[attr-defined]
    assert production.failure(err) == 2
    out = json.loads(capsys.readouterr().out)
    assert out == {
        "status": "BLOCKED",
        "stage": "PRODUCTION_DEPLOY",
        "code": "PRODUCTION_VERIFY_FAILED",
        "business_enabled": False,
        "error_type": "RuntimeError",
    }
