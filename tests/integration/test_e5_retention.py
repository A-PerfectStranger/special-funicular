"""RFS17 / CA-S17 / AB25: Retention policy, operational lifecycle and evidence immutability.

Executed against real PostgreSQL with restricted roles. Verifies policy custody rules,
automated cleanup of expired operational rows, active-reference/incident hold override,
and strict denial of any evidence deletion or mutation.
"""

from __future__ import annotations

import io
import json
import os
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from evidence.retention import (
    RetentionPolicyError,
    load_retention_policy,
    validate_retention_policy,
)

from tests.integration.e1_support import connect, digest, login, roster
from tests.integration.test_e2_family import caregiver, command, technical
from tests.integration.test_e3_pickup import clock, confirm, issue, owner

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def runtime_database(django_db_blocker: Any) -> Any:
    with django_db_blocker.unblock():
        yield


def test_retention_policy_validation_and_custody_invariants() -> None:
    """RFS10/RFS17/AB25: Approved policy passes; weakened custody or manual purge is rejected."""
    policy_path = Path("infra/environments/retention.json")
    policy = load_retention_policy(policy_path)
    assert policy.evidence_and_signed_manifests_days == 90
    assert policy.minimum_key_custody_days_after_last_protected_write == 97
    assert policy.manual_evidence_purge_allowed is False
    assert policy.active_references_or_incident_hold_override_deletion is True

    base = json.loads(policy_path.read_text())
    for field, bad_value in [
        ("manual_evidence_purge_allowed", True),
        ("active_references_or_incident_hold_override_deletion", False),
        ("minimum_key_custody_days_after_last_protected_write", 90),  # < 90 + 7
        ("evidence_and_signed_manifests_days", 3),  # < 7
        ("invitation_validity_hours", 48),  # RFS19 fixes 24h
        ("encrypted_backup_days", 0),
    ]:
        mutated = {**base, field: bad_value}
        with pytest.raises(RetentionPolicyError):
            validate_retention_policy(mutated)


def test_rfs17_operational_cleanup_honors_holds_and_preserves_evidence(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CA-S17/AB14/AB25: Cleanup purges expired operational rows, honors holds, keeps evidence."""
    scope = roster()
    with connect("importer") as db:
        db.execute(
            "UPDATE school_roster_site SET timezone=%s WHERE id=%s",
            ("UTC" if datetime.now(UTC).hour < 12 else "America/Bogota", scope["site"]),
        )
    windows = [
        {
            "weekday": d,
            "from": "00:00",
            "until": "23:59",
            "start_date": "2020-01-01",
            "end_date": "2035-12-31",
        }
        for d in range(1, 8)
    ]
    technical(
        "SET_POLICY", {"windows": windows, "blocked": False}, scope["school"], scope["student"]
    )
    parent_access, _, _ = login(scope["accounts"]["PADRE"])
    guard_access, _, _ = login(scope["accounts"]["GUARDIA"])

    # 1) Create an expired invitation (> 30 days old) and a fresh one.
    old_inv_id = uuid.uuid4()
    fresh_inv_id = uuid.uuid4()
    old_ts = datetime.now(UTC) - timedelta(days=45)
    fresh_ts = datetime.now(UTC) + timedelta(hours=12)
    owner(
        "INSERT INTO identity_invitation(id,parent_id,token_hash,issued_at,expires_at) "
        "VALUES(%s,%s,%s,%s,%s),(%s,%s,%s,%s,%s)",
        (
            old_inv_id,
            scope["parent"],
            digest("old-" + secrets.token_hex(8)),
            old_ts - timedelta(hours=24),
            old_ts,
            fresh_inv_id,
            scope["parent"],
            digest("fresh-" + secrets.token_hex(8)),
            datetime.now(UTC),
            fresh_ts,
        ),
    )

    # 2) Create an inactive push endpoint > 30d old (unreferenced) and an active one.
    old_ep_id = uuid.uuid4()
    active_ep_id = uuid.uuid4()
    owner(
        "INSERT INTO notification_worker_endpoint(id,account_id,token,active,updated_at) "
        "VALUES(%s,%s,%s,false,%s),(%s,%s,%s,true,%s)",
        (
            old_ep_id,
            scope["accounts"]["PADRE"],
            f"ExpoPushToken[old_{secrets.token_hex(8)}]",
            old_ts,
            active_ep_id,
            scope["accounts"]["PADRE"],
            f"ExpoPushToken[act_{secrets.token_hex(8)}]",
            datetime.now(UTC),
        ),
    )

    # 3) Create two caregivers:
    #    - cg_expired: authorization revoked > 7d ago, NO hold -> photo cleared.
    #    - cg_held: authorization revoked > 7d ago, WITH open INCIDENCIA -> photo preserved.
    cg_expired = caregiver(parent_access, scope)
    start = datetime.now(UTC) + timedelta(seconds=1)
    end = start + timedelta(minutes=10)
    au_expired = command(
        parent_access,
        "CREATE_AUTHORIZATION",
        {
            "student_id": str(scope["student"]),
            "caregiver_id": cg_expired,
            "schedule": [{"from": start.isoformat(), "until": end.isoformat()}],
        },
    )["id"]
    owner(
        "UPDATE authorization_authorization SET revoked_at=%s WHERE id=%s",
        (datetime.now(UTC) - timedelta(days=15), au_expired),
    )

    # Create a second student with an INCIDENCIA hold.
    held_scope = roster()
    with connect("importer") as db:
        db.execute(
            "UPDATE school_roster_site SET timezone=%s WHERE id=%s",
            ("UTC" if datetime.now(UTC).hour < 12 else "America/Bogota", held_scope["site"]),
        )
    technical(
        "SET_POLICY",
        {"windows": windows, "blocked": False},
        held_scope["school"],
        held_scope["student"],
    )
    held_parent, _, _ = login(held_scope["accounts"]["PADRE"])
    held_guard, _, _ = login(held_scope["accounts"]["GUARDIA"])
    cg_held = caregiver(held_parent, held_scope)
    au_held = command(
        held_parent,
        "CREATE_AUTHORIZATION",
        {
            "student_id": str(held_scope["student"]),
            "caregiver_id": cg_held,
            "schedule": [{"from": start.isoformat(), "until": end.isoformat()}],
        },
    )["id"]
    clock()
    held_qr, _ = issue(held_parent, au_held, start.isoformat())
    import time

    time.sleep(max(0.0, (start - datetime.now(UTC)).total_seconds()) + 0.05)
    # Reject physical mismatch -> creates an INCIDENCIA row for held_scope["student"]!
    res_inc = confirm(
        held_guard, held_qr, checks={"student": True, "caregiver": True, "document": False}
    )
    assert "operation_id" in res_inc
    # Even if the authorization is backdated > 7 days revoked, INCIDENCIA hold blocks photo purge.
    owner(
        "UPDATE authorization_authorization SET revoked_at=%s WHERE id=%s",
        (datetime.now(UTC) - timedelta(days=15), au_held),
    )

    evidence_count_before = owner("SELECT count(*) FROM evidence_event")[0][0]

    monkeypatch.setenv(
        "IMPORT_DATABASE_URL",
        os.environ.get(
            "IMPORT_DATABASE_URL",
            "postgresql://retiro_importer:synthetic-importer-only@127.0.0.1:5432/retiro",
        ),
    )
    # Validate CLI
    out = io.StringIO()
    call_command("retention_ops", "validate", stdout=out)
    validated = json.loads(out.getvalue())
    assert validated["policy_valid"] is True
    assert validated["immutable"] is True
    assert validated["offending_grant_count"] == 0

    # Dry-run CLI
    cmd_file = tmp_path / "retention_cmd.json"
    cmd_file.write_text(
        json.dumps(
            {
                "id": str(uuid.uuid4()),
                "operator": "operator-rfs17",
                "approval": "approval-rfs17",
                "reason": "Scheduled automated operational retention test",
            }
        )
    )
    dry_out = io.StringIO()
    call_command("retention_ops", "apply", "--file", str(cmd_file), "--dry-run", stdout=dry_out)
    dry = json.loads(dry_out.getvalue())
    assert dry["dry_run"] is True
    assert dry["expired_invitations_purged"] >= 1
    assert dry["inactive_endpoints_purged"] >= 1
    assert dry["expired_caregiver_photos_cleared"] >= 1
    assert dry["evidence_events_purged"] == 0

    # Real apply CLI
    apply_out = io.StringIO()
    call_command("retention_ops", "apply", "--file", str(cmd_file), stdout=apply_out)
    applied = json.loads(apply_out.getvalue())
    assert applied["dry_run"] is False
    assert applied["expired_invitations_purged"] >= 1
    assert applied["inactive_endpoints_purged"] >= 1
    assert applied["expired_caregiver_photos_cleared"] >= 1
    assert applied["evidence_events_purged"] == 0
    assert applied["event_id"] is not None

    # Verify exact rows kept vs purged:
    assert owner("SELECT count(*) FROM identity_invitation WHERE id=%s", (old_inv_id,))[0][0] == 0
    assert owner("SELECT count(*) FROM identity_invitation WHERE id=%s", (fresh_inv_id,))[0][0] == 1
    assert (
        owner("SELECT count(*) FROM notification_worker_endpoint WHERE id=%s", (old_ep_id,))[0][0]
        == 0
    )
    assert (
        owner("SELECT count(*) FROM notification_worker_endpoint WHERE id=%s", (active_ep_id,))[0][
            0
        ]
        == 1
    )
    # Expired caregiver photo cleared; incident-held caregiver photo PRESERVED!
    assert (
        owner("SELECT octet_length(photo) FROM authorization_caregiver WHERE id=%s", (cg_expired,))[
            0
        ][0]
        == 0
    )
    assert (
        owner("SELECT octet_length(photo) FROM authorization_caregiver WHERE id=%s", (cg_held,))[0][
            0
        ]
        > 0
    )
    # Evidence count ONLY GREW (by RETENTION_CYCLE_EXECUTED), never decreased!
    evidence_count_after = owner("SELECT count(*) FROM evidence_event")[0][0]
    assert evidence_count_after == evidence_count_before + 1

    # Verify least privilege: runtime/readers/notifier cannot call retention or delete evidence!
    for role in ["runtime", "school_read", "system_read", "notifier"]:
        with connect(role) as db:
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute("DELETE FROM public.evidence_event")
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute(
                    "SELECT public.e5_apply_retention(%s,%s::jsonb,true,'op','ap','rs')",
                    (
                        uuid.uuid4(),
                        json.dumps(
                            load_retention_policy(
                                Path("infra/environments/retention.json")
                            ).to_sql_json()
                        ),
                    ),
                )

    # Tampered policy file is rejected by CLI.
    bad_policy = tmp_path / "bad_retention.json"
    bad_policy.write_text(
        json.dumps(
            {
                **json.loads(Path("infra/environments/retention.json").read_text()),
                "manual_evidence_purge_allowed": True,
            }
        )
    )
    with pytest.raises(CommandError, match="RETENTION_POLICY_REJECTED"):
        call_command("retention_ops", "validate", "--policy", str(bad_policy))
