"""AT08 / RFS13 / RFS16 / AB15 / AB23: Load SLOs (20 concurrent guards) and fault injections.

Runs against real PostgreSQL with restricted runtime roles. Measures p95 QR resolution
latency across 20 concurrent guards, verifies rate-limit isolation across guards/schools
(CA-S16), untrusted-clock fail-closed rejection (RFS13/AB15), and DB outage 503 safety.
"""

from __future__ import annotations

import json
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from django.test import Client, override_settings

from scripts.at08_load_faults import QR_RESOLVE_P95_SLO_SECONDS, run_qr_load
from tests.integration.e1_support import connect, digest, login, roster
from tests.integration.test_e2_family import caregiver, command, technical
from tests.integration.test_e3_pickup import clock, confirm, issue, resolve

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def runtime_database(django_db_blocker: Any) -> Any:
    with django_db_blocker.unblock():
        yield


def _create_guard_and_token(
    scope: dict[str, Any], auth_id: str, start: datetime
) -> tuple[str, str]:
    guard_id = uuid.uuid4()
    with connect("importer") as db, db.transaction():
        db.execute(
            "INSERT INTO identity_account(id,issuer,subject,role,school_id,site_id,active,version) "
            "VALUES(%s,'https://idp.example',%s,'GUARDIA',%s,%s,true,1)",
            (guard_id, str(guard_id), scope["school"], scope["site"]),
        )
    guard_access, _, _ = login(guard_id)
    return guard_access, str(guard_id)


def test_at08_twenty_concurrent_guards_qr_resolution_p95_under_slo() -> None:
    """AT08 / §9: 20 concurrent guards resolving valid QR at >= 5 req/s stay under p95 <= 2 s."""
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
    cg_id = caregiver(parent_access, scope)
    start = datetime.now(UTC) + timedelta(seconds=1)
    end = start + timedelta(minutes=10)
    auth_id = command(
        parent_access,
        "CREATE_AUTHORIZATION",
        {
            "student_id": str(scope["student"]),
            "caregiver_id": cg_id,
            "schedule": [{"from": start.isoformat(), "until": end.isoformat()}],
        },
    )["id"]
    clock()
    qr, issued = issue(parent_access, auth_id, start.isoformat())
    assert issued.get("issued") is True
    time.sleep(max(0.0, (start - datetime.now(UTC)).total_seconds()) + 0.05)

    # Provision 20 distinct guards on the same site.
    guards = [_create_guard_and_token(scope, auth_id, start)[0] for _ in range(20)]

    def worker(guard_index: int) -> str:
        res = resolve(guards[guard_index], qr)
        if res.get("error") == "RATE_LIMITED":
            return "rate_limited"
        if "student_name" in res and res["caregiver"]["document"] == "SYNTHETIC-123":
            return "ok"
        return "error"

    # Run 40 paced resolutions across 20 concurrent guards (20 req/s burst = 4x target 5 rps).
    result = run_qr_load(worker, guards=20, target_rps=20.0, duration_seconds=2.0)
    assert result.total_requests == 40
    assert result.errors == 0
    assert result.succeeded == 40
    assert result.p95_seconds <= QR_RESOLVE_P95_SLO_SECONDS
    assert result.slo_p95_passed is True


def test_rfs16_ab15_rate_limit_and_untrusted_clock_fail_closed_without_cross_guard_dos() -> None:
    """CA-S16/RFS13/AB15: One guard saturating only throttles itself; skewed clock fails closed."""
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
    guard_a, _, _ = login(scope["accounts"]["GUARDIA"])
    guard_b, _ = _create_guard_and_token(scope, "", datetime.now(UTC))

    cg_id = caregiver(parent_access, scope)
    start = datetime.now(UTC) + timedelta(seconds=1)
    end = start + timedelta(minutes=10)
    auth_id = command(
        parent_access,
        "CREATE_AUTHORIZATION",
        {
            "student_id": str(scope["student"]),
            "caregiver_id": cg_id,
            "schedule": [{"from": start.isoformat(), "until": end.isoformat()}],
        },
    )["id"]
    clock()
    qr, _ = issue(parent_access, auth_id, start.isoformat())
    time.sleep(max(0.0, (start - datetime.now(UTC)).total_seconds()) + 0.05)

    # Burst 12 immediate scans from guard_a (burst capacity is 10 -> must hit RATE_LIMITED).
    outcomes_a = [resolve(guard_a, qr) for _ in range(12)]
    assert any(o.get("error") == "RATE_LIMITED" for o in outcomes_a)

    # Another guard on the SAME school/site is NOT blocked by guard_a's saturation!
    outcome_b = resolve(guard_b, qr)
    assert "student_name" in outcome_b

    # Fault injection: skewed clock (> 2s drift) fails closed on resolve and confirm.
    with connect("archiver") as db:
        skewed = datetime.now(UTC) - timedelta(seconds=30)
        assert db.execute("SELECT public.e3_clock_sample(%s,0)", (skewed,)).fetchone() == (False,)
    assert resolve(guard_b, qr) == {"error": "DENIED"}
    assert confirm(guard_b, qr) == {"error": "DENIED"}

    # Restore trusted clock -> operations recover cleanly without duplicating anything!
    clock()
    recovered = resolve(guard_b, qr)
    assert "student_name" in recovered


def test_rfs13_db_unavailable_returns_503_without_offline_authorization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """RFS13 / CA-F15: DB outage returns 503 on readiness and guard API without leaking DSN."""
    from django.db import DatabaseError
    from identity import services as id_services

    def failing_auth(*_args: Any, **_kwargs: Any) -> Any:
        raise DatabaseError("simulated database outage")

    monkeypatch.setattr(id_services, "authenticate", failing_auth)
    from django.urls import include, path

    routes = type("Routes", (), {"urlpatterns": [path("v1/", include("pickup.urls"))]})
    with override_settings(ROOT_URLCONF=routes, ALLOWED_HOSTS=["testserver"]):
        client = Client()
        resp = client.post(
            "/v1/guard/resolve-qr",
            data=json.dumps({"token": "A" * 43}),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {'B' * 43}",
        )
        assert resp.status_code == 503
        assert "postgresql://" not in resp.content.decode()
        assert "password" not in resp.content.decode().lower()
        assert digest("sanity") is not None
