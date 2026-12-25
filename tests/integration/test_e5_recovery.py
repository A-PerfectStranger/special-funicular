"""AT08 / RFS24 / CA-S24 / AB17: Domain recovery, epoch bump and WORM reconciliation.

PostgreSQL/RLS, epoch enforcement, session/token invalidation and reconciliation logic
are executed against real PostgreSQL with restricted roles. External WORM records here
use the exact pg-jsonb-utf8-v1 canonical format; live AWS RDS/S3 restore is separate.
"""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from archive_worker.verifier import VerifiedExternalEvent
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client, override_settings
from pickup.recovery import RecoveryBlocked, reconcile_restored_database

from tests.integration.e1_support import connect, digest, login, roster
from tests.integration.test_e2_family import caregiver, command, technical
from tests.integration.test_e3_pickup import clock, confirm, issue, resolve

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def runtime_database(django_db_blocker: Any) -> Any:
    with django_db_blocker.unblock():
        yield


@pytest.fixture
def ensure_door_open() -> Any:
    """Guarantee the singleton door gate is open after every recovery test."""
    try:
        yield
    finally:
        with connect("importer") as db:
            row = db.execute("SELECT public.e5_recovery_status()").fetchone()
            assert row is not None
            st = row[0]
            if st["door_suspended"]:
                with db.transaction():
                    if st["head_sequence"] >= 1:
                        db.execute(
                            "SELECT public.e5_recovery_mark_reconciled(%s,%s,%s,%s,%s,%s)",
                            (
                                uuid.uuid4(),
                                st["head_sequence"],
                                st["head_digest"],
                                "test-operator",
                                "test-approval",
                                "Cleanup after recovery test",
                            ),
                        )
                        db.execute(
                            "SELECT public.e5_recovery_resume(%s,%s,%s,%s)",
                            (
                                uuid.uuid4(),
                                "test-operator",
                                "test-approval",
                                "Resume door after recovery test",
                            ),
                        )


def _snapshot_db_events() -> list[VerifiedExternalEvent]:
    """Read current DB evidence prefix as verified external WORM events."""
    with connect("importer") as db:
        rows = db.execute(
            "SELECT sequence, event_id, canonical, digest FROM public.e5_evidence_prefix(NULL)"
        ).fetchall()
    now_iso = (datetime.now(UTC) + timedelta(days=90)).isoformat()
    events: list[VerifiedExternalEvent] = []
    for seq, eid, canonical, digest_hex in rows:
        raw = bytes(canonical)
        parsed = json.loads(raw)
        events.append(
            VerifiedExternalEvent(
                sequence=int(seq),
                event_id=str(eid),
                kind=str(parsed["kind"]),
                actor_id=parsed.get("actor_id"),
                school_id=parsed.get("school_id"),
                occurred_at=str(parsed["occurred_at"]),
                correlation_id=str(parsed["correlation_id"]),
                canonical=raw,
                digest=str(digest_hex),
                previous_digest=str(parsed["previous_digest"]),
                bucket="SIMULATED-WORM",
                key=f"events/{int(seq):020d}/{eid}.json",
                version_id=f"v-{seq}",
                retained_until=now_iso,
                manifest_key=f"manifests/{int(seq):020d}.json",
                manifest_version=f"mv-{seq}",
            )
        )
    return events


def _synthetic_external_event(
    *,
    sequence: int,
    previous_digest: str,
    kind: str,
    actor_id: uuid.UUID | None,
    school_id: uuid.UUID | None,
    correlation_id: uuid.UUID,
    snapshot: dict[str, Any],
) -> VerifiedExternalEvent:
    eid = uuid.uuid4()
    stamp = datetime.now(UTC)
    occurred_iso = stamp.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    raw_json = json.dumps(
        {
            "id": str(eid),
            "sequence": sequence,
            "kind": kind,
            "schema_version": 1,
            "canonical_format": "pg-jsonb-utf8-v1",
            "actor_id": str(actor_id) if actor_id else None,
            "school_id": str(school_id) if school_id else None,
            "occurred_at": occurred_iso,
            "correlation_id": str(correlation_id),
            "previous_digest": previous_digest,
            "snapshot": snapshot,
        }
    )
    with connect("importer") as db:
        row = db.execute("SELECT convert_to((%s::jsonb)::text,'UTF8')", (raw_json,)).fetchone()
        assert row is not None
        payload = bytes(row[0])
    digest_hex = hashlib.sha256(payload).hexdigest()
    retained_until = (stamp + timedelta(days=90)).isoformat()
    return VerifiedExternalEvent(
        sequence=sequence,
        event_id=str(eid),
        kind=kind,
        actor_id=str(actor_id) if actor_id else None,
        school_id=str(school_id) if school_id else None,
        occurred_at=occurred_iso,
        correlation_id=str(correlation_id),
        canonical=payload,
        digest=digest_hex,
        previous_digest=previous_digest,
        bucket="SIMULATED-WORM",
        key=f"events/{sequence:020d}/{eid}.json",
        version_id=f"v-{sequence}",
        retained_until=retained_until,
        manifest_key=f"manifests/{sequence:020d}.json",
        manifest_version=f"mv-{sequence}",
    )


def _setup_ready_qr() -> dict[str, Any]:
    scope = roster()
    with connect("importer") as db:
        db.execute(
            "UPDATE school_roster_site SET timezone=%s WHERE id=%s",
            ("UTC" if datetime.now(UTC).hour < 12 else "America/Bogota", scope["site"]),
        )
    windows = [
        {
            "weekday": day,
            "from": "00:00",
            "until": "23:59",
            "start_date": "2020-01-01",
            "end_date": "2035-12-31",
        }
        for day in range(1, 8)
    ]
    technical(
        "SET_POLICY",
        {"windows": windows, "blocked": False},
        scope["school"],
        scope["student"],
    )
    clock()
    parent_access, parent_refresh, _ = login(scope["accounts"]["PADRE"])
    guard_access, guard_refresh, _ = login(scope["accounts"]["GUARDIA"])
    cg_id = caregiver(parent_access, scope)
    start = datetime.now(UTC) + timedelta(seconds=1)
    end = start + timedelta(minutes=10)
    auth = command(
        parent_access,
        "CREATE_AUTHORIZATION",
        {
            "student_id": str(scope["student"]),
            "caregiver_id": cg_id,
            "schedule": [{"from": start.isoformat(), "until": end.isoformat()}],
        },
    )
    valid_from = start.isoformat()
    qr, issued = issue(parent_access, auth["id"], valid_from)
    assert issued.get("issued") is True
    return {
        "scope": scope,
        "parent_access": parent_access,
        "parent_refresh": parent_refresh,
        "guard_access": guard_access,
        "guard_refresh": guard_refresh,
        "authorization_id": auth["id"],
        "episode_id": issued["episode_id"],
        "qr": qr,
        "valid_from": valid_from,
    }


def test_rfs24_backup_restore_reconciliation_blocks_replayed_qr_and_old_sessions(
    ensure_door_open: Any,
) -> None:
    """CA-S24 / AB17: Backup taken before a pickup cannot re-authorize that pickup after restore."""
    data = _setup_ready_qr()
    scope = data["scope"]

    # Capture the external archive as of the backup point, then append a post-backup
    # SALIDA_CONFIRMADA event that exists in WORM but NOT in the restored backup DB.
    external = _snapshot_db_events()
    last = external[-1]
    post_backup_op = uuid.uuid4()
    post_backup_pickup = _synthetic_external_event(
        sequence=last.sequence + 1,
        previous_digest=last.digest,
        kind="SALIDA_CONFIRMADA",
        actor_id=scope["accounts"]["GUARDIA"],
        school_id=scope["school"],
        correlation_id=post_backup_op,
        snapshot={
            "episode_id": data["episode_id"],
            "authorization_id": data["authorization_id"],
            "operation_id": str(post_backup_op),
            "checks": {"student": True, "caregiver": True, "document": True},
        },
    )
    external.append(post_backup_pickup)

    with connect("importer") as db:
        status_before = db.execute("SELECT public.e5_recovery_status()").fetchone()
        assert status_before is not None
        current_epoch = int(status_before[0]["epoch"])

        result = reconcile_restored_database(
            db,
            external,
            external_epoch=current_epoch + 5,
            correlation_id=uuid.uuid4(),
            operator="operator-e5",
            approval="approval-e5-drill",
            reason="Simulated backup-before-pickup restore drill",
        )
        assert result["reconciled"] is True
        assert result["door_suspended"] is True
        assert result["epoch"] == current_epoch + 6
        assert result["replayed_events"] == 1
        assert result["reconciled_sequence"] == post_backup_pickup.sequence
        assert result["reconciled_digest"] == post_backup_pickup.digest
        assert result["rto_within_target"] is True
        assert result["revoked_sessions"] >= 2
        assert result["invalidated_tokens"] >= 1

    # Old sessions from the backup epoch are immediately rejected online and cannot refresh.
    with connect("runtime") as db:
        assert db.execute(
            "SELECT public.e1_authenticate(%s,true)", (digest(data["parent_access"]),)
        ).fetchone() == (None,)
        assert db.execute(
            "SELECT public.e1_authenticate(%s,true)", (digest(data["guard_access"]),)
        ).fetchone() == (None,)
        assert db.execute(
            "SELECT public.e1_refresh(%s,%s,%s)",
            (digest(data["guard_refresh"]), digest("new-a"), digest("new-r")),
        ).fetchone() == (False,)

    # Fresh sessions in the new epoch still cannot operate while door_suspended=true.
    fresh_guard, _, _ = login(scope["accounts"]["GUARDIA"])
    fresh_parent, _, _ = login(scope["accounts"]["PADRE"])
    clock()
    assert resolve(fresh_guard, data["qr"]) == {"error": "DOOR_SUSPENDED"}
    assert confirm(fresh_guard, data["qr"]) == {"error": "DOOR_SUSPENDED"}

    # HTTP transport returns 503 when door is suspended.
    from django.urls import include, path

    routes = type("Routes", (), {"urlpatterns": [path("v1/", include("pickup.urls"))]})
    with override_settings(ROOT_URLCONF=routes, ALLOWED_HOSTS=["testserver"]):
        http = Client()
        resp = http.post(
            "/v1/guard/resolve-qr",
            data=json.dumps({"token": data["qr"]}),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {fresh_guard}",
        )
        assert resp.status_code == 503
        assert resp.json()["error"] == "DOOR_SUSPENDED"

    # Resume door after verified reconciliation.
    with connect("importer") as db, db.transaction():
        resumed = db.execute(
            "SELECT public.e5_recovery_resume(%s,%s,%s,%s)",
            (uuid.uuid4(), "operator-e5", "approval-e5-drill", "Reconciled cleanly"),
        ).fetchone()
        assert resumed is not None and resumed[0]["door_suspended"] is False

    # Even after door resumes:
    # 1) Old QR token from backup is DENIED (invalidated + old epoch + closed/blocked episode).
    assert resolve(fresh_guard, data["qr"]) == {"error": "DENIED"}
    assert confirm(fresh_guard, data["qr"]) == {"error": "DENIED"}

    # 2) Attempting to issue a brand new QR for the already-picked-up episode is CLOSED.
    _, reissued = issue(
        fresh_parent,
        data["authorization_id"],
        (datetime.now(UTC) + timedelta(seconds=30)).isoformat(),
    )
    assert reissued == {"error": "CLOSED"}


def test_rfs24_gaps_lag_divergence_and_missing_references_block_reopening(
    ensure_door_open: Any,
) -> None:
    """CA-S24: Gaps, archive lag, prefix divergence or missing refs block door reopening."""
    data = _setup_ready_qr()
    scope = data["scope"]
    external = _snapshot_db_events()
    last = external[-1]

    # 1. Suspend door first; resuming without reconciliation MUST fail.
    with connect("importer") as db, db.transaction():
        db.execute(
            "SELECT public.e5_recovery_suspend(%s,%s,%s,%s)",
            (uuid.uuid4(), "op", "appr", "Testing fail-closed reopen"),
        )
    with connect("importer") as db, pytest.raises(psycopg.errors.InvalidParameterValue):
        db.execute(
            "SELECT public.e5_recovery_resume(%s,%s,%s,%s)",
            (uuid.uuid4(), "op", "appr", "Premature resume"),
        )

    # 2. Sequence gap in external events -> blocked.
    gapped = external[:-1] + [
        _synthetic_external_event(
            sequence=last.sequence + 1,
            previous_digest=last.digest,
            kind="SESSION_OPENED",
            actor_id=scope["accounts"]["GUARDIA"],
            school_id=scope["school"],
            correlation_id=uuid.uuid4(),
            snapshot={"result": "VERIFIED"},
        )
    ]
    with connect("importer") as db, pytest.raises(RecoveryBlocked) as exc:
        reconcile_restored_database(
            db,
            gapped,
            external_epoch=10,
            correlation_id=uuid.uuid4(),
            operator="op",
            approval="appr",
            reason="Gap drill",
        )
    assert exc.value.code == "EXTERNAL_SEQUENCE_GAP"

    # 3. External archive lag (fewer events than DB head) -> blocked.
    with connect("importer") as db, pytest.raises(RecoveryBlocked) as exc:
        reconcile_restored_database(
            db,
            external[:-1],
            external_epoch=10,
            correlation_id=uuid.uuid4(),
            operator="op",
            approval="appr",
            reason="Lag drill",
        )
    assert exc.value.code == "EXTERNAL_ARCHIVE_LAG"

    # 4. Missing actor reference in post-backup WORM event -> blocked, door stays suspended.
    # First get fresh snapshot including RECOVERY_DOOR_SUSPENDED.
    full = _snapshot_db_events()
    tail = full[-1]
    unknown_actor_event = _synthetic_external_event(
        sequence=tail.sequence + 1,
        previous_digest=tail.digest,
        kind="SALIDA_CONFIRMADA",
        actor_id=uuid.uuid4(),  # Not in restored backup!
        school_id=scope["school"],
        correlation_id=uuid.uuid4(),
        snapshot={"episode_id": str(uuid.uuid4())},
    )
    with connect("importer") as db, pytest.raises(RecoveryBlocked) as exc:
        reconcile_restored_database(
            db,
            [*full, unknown_actor_event],
            external_epoch=20,
            correlation_id=uuid.uuid4(),
            operator="op",
            approval="appr",
            reason="Missing reference drill",
        )
    assert exc.value.code == "UNRECOVERED_REFERENCES"

    # Door must STILL be suspended and resume must STILL be rejected.
    with connect("importer") as db:
        st = db.execute("SELECT public.e5_recovery_status()").fetchone()
        assert st is not None and st[0]["door_suspended"] is True
        with pytest.raises(psycopg.errors.InvalidParameterValue):
            db.execute(
                "SELECT public.e5_recovery_resume(%s,%s,%s,%s)",
                (uuid.uuid4(), "op", "appr", "Still blocked"),
            )


def test_rfs24_recovery_permissions_and_cli(
    ensure_door_open: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """RFS22/RFS24: Only retiro_importer executes recovery commands; runtime/readers are denied."""
    for role in ["runtime", "school_read", "system_read", "notifier"]:
        with connect(role) as db:
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute(
                    "SELECT public.e5_recovery_suspend(%s,'op','appr','unauthorized')",
                    (uuid.uuid4(),),
                )
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute("UPDATE public.pickup_recoverystate SET door_suspended=false")

    # Verify CLI status and suspend rejection with bad payload using isolated importer DSN.
    monkeypatch.setenv(
        "IMPORT_DATABASE_URL",
        os.environ.get(
            "IMPORT_DATABASE_URL",
            "postgresql://retiro_importer:synthetic-importer-only@127.0.0.1:5432/retiro",
        ),
    )
    call_command("recovery_ops", "status")
    bad_file = tmp_path / "bad.json"
    bad_file.write_text(json.dumps({"unexpected": True}))
    with pytest.raises(CommandError):
        call_command("recovery_ops", "suspend", "--file", str(bad_file))
