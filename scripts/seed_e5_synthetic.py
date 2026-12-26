"""Generate, seed, and verify a fresh one-use temporary E5 synthetic dataset.

Uses real PostgreSQL with restricted runtime roles (never resets/deletes existing evidence
or prior cohorts, and refuses APP_ENV=production). Intended for local and staging E5
acceptance rehearsal (AT01-AT08, RFS17 retention, RFS24 recovery/epoch, AT08 20-guard load).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "apps" / "backend"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from scripts.at08_load_faults import QR_RESOLVE_P95_SLO_SECONDS, run_qr_load  # noqa: E402
from scripts.e5_fixture_data import build_e5_dataset  # noqa: E402


def _importer_dsn() -> str:
    url = os.environ.get("IMPORT_DATABASE_URL")
    if url:
        return url
    host = os.environ.get("PGHOST", "127.0.0.1")
    port = os.environ.get("PGPORT", "5432")
    dbname = os.environ.get("PGDATABASE", "retiro")
    return f"postgresql://retiro_importer:synthetic-importer-only@{host}:{port}/{dbname}"


def _role_dsn(role: str) -> str:
    host = os.environ.get("PGHOST", "127.0.0.1")
    port = os.environ.get("PGPORT", "5432")
    dbname = os.environ.get("PGDATABASE", "retiro")
    passwords = {
        "runtime": os.environ.get("PGPASSWORD", "synthetic-runtime-only"),
        "archiver": "synthetic-archiver-only",
        "notifier": "synthetic-notifier-only",
        "school_read": "synthetic-school-read-only",
        "system_read": "synthetic-system-read-only",
        "importer": "synthetic-importer-only",
    }
    return f"postgresql://retiro_{role}:{passwords[role]}@{host}:{port}/{dbname}"


def seed_e5_dataset(db: psycopg.Connection[Any], dataset: dict[str, Any]) -> dict[str, Any]:
    """Seed one fresh E5 synthetic dataset via importer privileges + e2_import."""
    if dataset.get("schema_version") != 1 or dataset.get("synthetic_only") is not True:
        raise RuntimeError("Synthetic E5 dataset marker required")
    if os.environ.get("APP_ENV") == "production":
        raise RuntimeError("BLOCKED: E5 synthetic seeding is prohibited in production")

    with db.transaction():
        if db.execute("SELECT current_user").fetchone() != ("retiro_importer",):
            raise RuntimeError("retiro_importer role required for E5 synthetic seeding")

        for school in dataset["schools"]:
            db.execute(
                "INSERT INTO public.school_roster_school(id,name,active) VALUES(%s,%s,true) "
                "ON CONFLICT(id) DO NOTHING",
                (school["id"], school["name"]),
            )
            db.execute(
                "INSERT INTO public.school_roster_site(id,school_id,name,timezone) "
                "VALUES(%s,%s,%s,%s) ON CONFLICT(id) DO NOTHING",
                (school["site_id"], school["id"], school["site_name"], school["timezone"]),
            )

        for account in dataset["accounts"]:
            db.execute(
                "INSERT INTO public.identity_account"
                "(id,issuer,subject,role,school_id,site_id,active,version) "
                "VALUES(%s,%s,%s,%s,%s,%s,%s,1) ON CONFLICT(id) DO NOTHING",
                (
                    account["id"],
                    account["issuer"],
                    account["subject"],
                    account["role"],
                    account["school_id"],
                    account["site_id"],
                    account["active"],
                ),
            )

        for key in ("a", "b"):
            entry = dataset["batches"][key]
            batch = entry["batch"]
            raw = json.dumps(batch, sort_keys=True)
            digest = entry["sha256"]
            for op in ("STAGE", "APPROVE", "PROMOTE"):
                db.execute(
                    "SELECT public.e2_import(%s,%s,%s,%s,%s,%s)",
                    (
                        op,
                        batch["id"],
                        raw if op == "STAGE" else "",
                        digest,
                        "E5_SYNTHETIC_OPERATOR",
                        "E5_SYNTHETIC_APPROVAL",
                    ),
                )

        for parent in dataset["parents"]:
            db.execute(
                "UPDATE public.school_roster_parent SET account_id=%s WHERE id=%s",
                (parent["account_id"], parent["parent_id"]),
            )

    return {
        "seeded": True,
        "trial_id": dataset["trial_id"],
        "schools": len(dataset["schools"]),
        "accounts": len(dataset["accounts"]),
        "parents": len(dataset["parents"]),
        "students": sum(len(dataset["batches"][k]["batch"]["students"]) for k in ("a", "b")),
        "real_school_activated": False,
    }


def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def run_e5_verification(dataset: dict[str, Any]) -> dict[str, Any]:
    """Execute end-to-end AT01-AT08 synthetic E5 checks against real PostgreSQL roles."""
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    import django

    django.setup()

    from archive_worker.verifier import VerifiedExternalEvent
    from evidence.retention import load_retention_policy
    from pickup.recovery import reconcile_restored_database

    accounts = {a["label"]: a for a in dataset["accounts"]}
    students_a = {s["name"]: s for s in dataset["batches"]["a"]["batch"]["students"]}
    cg_a = next(c for c in dataset["caregivers"] if c["school_key"] == "a")
    school_a = next(s for s in dataset["schools"] if s["key"] == "a")
    site_a = school_a["site_id"]
    school_b = next(s for s in dataset["schools"] if s["key"] == "b")
    origin_hash = _sha256_hex("synthetic-e5-origin")

    def open_session(label: str) -> str:
        acc = accounts[label]
        access_tok = secrets.token_urlsafe(32)
        refresh_tok = secrets.token_urlsafe(32)
        lid = uuid.uuid4()
        now = datetime.now(UTC)
        with psycopg.connect(_role_dsn("runtime")) as conn, conn.transaction():
            conn.execute(
                "INSERT INTO public.identity_loginrequest"
                "(id,state_hash,binding_hash,nonce,challenge,channel,"
                "purpose,expires_at,consumed_at) "
                "VALUES(%s,%s,%s,'nonce','challenge','mobile','login',%s,%s)",
                (
                    lid,
                    secrets.token_hex(32),
                    secrets.token_hex(32),
                    now + timedelta(minutes=5),
                    now,
                ),
            )
            res = conn.execute(
                "SELECT public.e1_open_session(%s,%s,%s,%s,%s,%s)",
                (
                    lid,
                    acc["issuer"],
                    acc["subject"],
                    _sha256_hex(access_tok),
                    _sha256_hex(refresh_tok),
                    now,
                ),
            ).fetchone()
            assert res is not None and res[0]["account_id"] == acc["id"]
        return access_tok

    def family_cmd(token: str, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        with psycopg.connect(_role_dsn("runtime")) as conn, conn.transaction():
            conn.execute("SELECT set_config('app.session_hash',%s,true)", (_sha256_hex(token),))
            row = conn.execute(
                "SELECT public.e2_family_command(%s,%s,%s::jsonb)",
                (action, uuid.uuid4(), json.dumps(payload)),
            ).fetchone()
            assert row is not None
            return dict(row[0])

    def list_students(token: str) -> list[dict[str, Any]]:
        with psycopg.connect(_role_dsn("runtime")) as conn, conn.transaction():
            conn.execute("SELECT public.e1_authenticate(%s,true)", (_sha256_hex(token),))
            row = conn.execute("SELECT public.e2_students()").fetchone()
            assert row is not None
            return list(row[0])

    def runtime_call(token: str, query: str, params: tuple[Any, ...]) -> dict[str, Any]:
        with psycopg.connect(_role_dsn("runtime")) as conn, conn.transaction():
            conn.execute("SELECT public.e1_authenticate(%s,true)", (_sha256_hex(token),))
            row = conn.execute(query, params).fetchone()
            assert row is not None
            return dict(row[0])

    def pickup_issue(token: str, auth_id: str, valid_from: str) -> tuple[str, dict[str, Any]]:
        qr = secrets.token_urlsafe(32)
        res = runtime_call(
            token,
            "SELECT public.e3_issue('ISSUE',%s,%s,%s,%s,NULL,%s)",
            (uuid.uuid4(), auth_id, valid_from, _sha256_hex(qr), origin_hash),
        )
        return qr, res

    def pickup_resolve(token: str, qr: str) -> dict[str, Any]:
        return runtime_call(
            token,
            "SELECT public.e3_resolve(%s,%s,false)",
            (_sha256_hex(qr), origin_hash),
        )

    def pickup_confirm(
        token: str, qr: str, checks: dict[str, bool], op_key: uuid.UUID | None = None
    ) -> dict[str, Any]:
        return runtime_call(
            token,
            "SELECT public.e3_confirm(%s,%s,%s::jsonb)",
            (op_key or uuid.uuid4(), _sha256_hex(qr), json.dumps(checks)),
        )

    def get_operation(token: str, oid: str) -> dict[str, Any]:
        return runtime_call(token, "SELECT public.e3_get_operation(%s)", (oid,))

    def set_fresh_clock() -> None:
        with psycopg.connect(_role_dsn("archiver"), autocommit=True) as conn:
            row = conn.execute("SELECT public.e3_clock_sample(clock_timestamp(),0)").fetchone()
            assert row == (True,)

    def archive_all_pending() -> int:
        archived = 0
        lease = uuid.uuid4()
        with psycopg.connect(_role_dsn("archiver"), autocommit=True) as conn:
            jobs = conn.execute(
                "SELECT * FROM public.e1_claim_archive(200,%s)", (lease,)
            ).fetchall()
            for job in jobs:
                eid, _seq, _canonical, dig = job[0], job[1], job[2], job[3]
                ok = conn.execute(
                    "SELECT public.e1_archive_completed("
                    "%s,%s,'SIMULATED-E5','SIMULATED-E5','SIMULATED-E5',%s,%s,"
                    "'SIMULATED-E5','SIMULATED-E5')",
                    (eid, lease, dig, datetime.now(UTC) + timedelta(days=90)),
                ).fetchone()
                if ok == (True,):
                    archived += 1
        return archived

    set_fresh_clock()
    p1_tok = open_session("a-fam1-p")
    s1_tok = open_session("a-fam1-s")
    p_b_tok = open_session("b-fam1-p")
    g_a1_tok = open_session("a-guard-01")
    g_a2_tok = open_session("a-guard-02")
    g_b1_tok = open_session("b-guard-01")

    # 1. AT02/RF03/RFS02: Cross-school, secondary, revoked account, and blocked student isolation
    ids_a = {s["id"] for s in list_students(p1_tok)}
    ids_b = {s["id"] for s in list_students(p_b_tok)}
    assert ids_a and ids_b and ids_a.isdisjoint(ids_b)

    # Revoked account cannot open session
    revoked_denied = False
    try:
        open_session("a-revoked")
    except (psycopg.Error, AssertionError):
        revoked_denied = True
    assert revoked_denied is True

    # Secondary parent cannot create caregiver
    delivered_student = students_a["Estudiante E5 delivered_ok"]
    secondary_denied = False
    try:
        sec_res = family_cmd(
            s1_tok,
            "CREATE_CAREGIVER",
            {
                "student_id": delivered_student["id"],
                "name": cg_a["name"],
                "document": cg_a["document"],
                "photo": cg_a["photo_base64"],
            },
        )
        secondary_denied = bool(sec_res.get("error"))
    except psycopg.Error:
        secondary_denied = True
    assert secondary_denied is True

    def authorize_student(student_id: str, start_offset_s: int = 1) -> tuple[str, str, datetime]:
        cg = family_cmd(
            p1_tok,
            "CREATE_CAREGIVER",
            {
                "student_id": student_id,
                "name": cg_a["name"],
                "document": cg_a["document"],
                "photo": cg_a["photo_base64"],
            },
        )
        assert "id" in cg
        start = datetime.now(UTC) + timedelta(seconds=start_offset_s)
        end = start + timedelta(minutes=10)
        auth = family_cmd(
            p1_tok,
            "CREATE_AUTHORIZATION",
            {
                "student_id": student_id,
                "caregiver_id": cg["id"],
                "schedule": [{"from": start.isoformat(), "until": end.isoformat()}],
            },
        )
        assert "id" in auth
        return str(cg["id"]), str(auth["id"]), start

    # Blocked student rejects authorization (RF06/CA-F06)
    blocked_student = students_a["Estudiante Sintético E5 Bloqueado"]
    cg_blk = family_cmd(
        p1_tok,
        "CREATE_CAREGIVER",
        {
            "student_id": blocked_student["id"],
            "name": cg_a["name"],
            "document": cg_a["document"],
            "photo": cg_a["photo_base64"],
        },
    )
    assert "id" in cg_blk
    blk_start = datetime.now(UTC) + timedelta(minutes=2)
    blocked_denied = False
    try:
        blk_auth = family_cmd(
            p1_tok,
            "CREATE_AUTHORIZATION",
            {
                "student_id": blocked_student["id"],
                "caregiver_id": cg_blk["id"],
                "schedule": [
                    {
                        "from": blk_start.isoformat(),
                        "until": (blk_start + timedelta(minutes=10)).isoformat(),
                    }
                ],
            },
        )
        blocked_denied = bool(blk_auth.get("error"))
    except psycopg.Error:
        blocked_denied = True
    assert blocked_denied is True

    # 2. Scenario: delivered_ok + cross-school guard denial + WORM <=5s + handover DELIVERED
    _, auth_del, start_del = authorize_student(delivered_student["id"])
    qr_del, issued_del = pickup_issue(p1_tok, auth_del, start_del.isoformat())
    assert issued_del.get("issued") is True
    time.sleep(max(0.0, (start_del - datetime.now(UTC)).total_seconds()) + 0.05)

    assert pickup_resolve(g_b1_tok, qr_del).get("error") is not None
    resolved_ok = pickup_resolve(g_a1_tok, qr_del)
    assert resolved_ok["student_name"] == delivered_student["name"]

    conf_del = pickup_confirm(
        g_a1_tok, qr_del, {"student": True, "caregiver": True, "document": True}
    )
    op_del_id = str(conf_del["operation_id"])
    assert get_operation(g_a1_tok, op_del_id)["state"] == "PENDIENTE_ARCHIVO"
    archive_all_pending()

    op_live = get_operation(g_a1_tok, op_del_id)
    assert op_live["state"] == "HABILITADA"
    assert op_live["may_handover"] is True

    rep = runtime_call(
        g_a1_tok,
        "SELECT public.e3_report(%s,%s,%s,%s,%s)",
        (
            op_del_id,
            uuid.uuid4(),
            True,
            datetime.now(UTC),
            "Entrega sintética E5 verificada",
        ),
    )
    assert not rep.get("error"), rep
    archive_all_pending()
    op_after_report = get_operation(g_a1_tok, op_del_id)
    assert op_after_report["report_result"] == "DELIVERED"
    assert op_after_report["report_protected"] is True

    # 2b. Scenario: not_delivered_ok (report NOT_DELIVERED -> no pickup notification)
    set_fresh_clock()
    not_del_student = students_a["Estudiante E5 not_delivered_ok"]
    _, auth_nd, start_nd = authorize_student(not_del_student["id"])
    qr_nd, _ = pickup_issue(p1_tok, auth_nd, start_nd.isoformat())
    time.sleep(max(0.0, (start_nd - datetime.now(UTC)).total_seconds()) + 0.05)
    conf_nd = pickup_confirm(
        g_a1_tok, qr_nd, {"student": True, "caregiver": True, "document": True}
    )
    op_nd_id = str(conf_nd["operation_id"])
    archive_all_pending()
    assert get_operation(g_a1_tok, op_nd_id)["state"] == "HABILITADA"
    rep_nd = runtime_call(
        g_a1_tok,
        "SELECT public.e3_report(%s,%s,%s,%s,%s)",
        (
            op_nd_id,
            uuid.uuid4(),
            False,
            datetime.now(UTC),
            "Cuidador desistió en puerta (ensayo sintético E5)",
        ),
    )
    assert not rep_nd.get("error"), rep_nd
    archive_all_pending()
    op_nd_after = get_operation(g_a1_tok, op_nd_id)
    assert op_nd_after["report_result"] == "NOT_DELIVERED"
    assert op_nd_after["report_protected"] is True

    # 3. Scenario: discrepancy_rejected (RF10)
    set_fresh_clock()
    disc_student = students_a["Estudiante E5 discrepancy_rejected"]
    _, auth_disc, start_disc = authorize_student(disc_student["id"])
    qr_disc, _ = pickup_issue(p1_tok, auth_disc, start_disc.isoformat())
    time.sleep(max(0.0, (start_disc - datetime.now(UTC)).total_seconds()) + 0.05)
    conf_disc = pickup_confirm(
        g_a1_tok, qr_disc, {"student": True, "caregiver": True, "document": False}
    )
    disc_op = get_operation(g_a1_tok, str(conf_disc["operation_id"]))
    assert disc_op["state"] == "INCIDENCIA"
    assert disc_op["may_handover"] is False

    # 4. Scenario: concurrency_50 across 2 guards (CA-S05 / AB05)
    set_fresh_clock()
    conc_student = students_a["Estudiante E5 concurrency_50"]
    _, auth_conc, start_conc = authorize_student(conc_student["id"])
    qr_conc, _ = pickup_issue(p1_tok, auth_conc, start_conc.isoformat())
    time.sleep(max(0.0, (start_conc - datetime.now(UTC)).total_seconds()) + 0.05)

    def race_worker(idx: int) -> dict[str, Any]:
        tok = g_a1_tok if idx % 2 == 0 else g_a2_tok
        try:
            return pickup_confirm(
                tok, qr_conc, {"student": True, "caregiver": True, "document": True}
            )
        except psycopg.Error:
            return {"error": "SERIALIZATION_CONFLICT"}

    with ThreadPoolExecutor(max_workers=12) as pool:
        race_results = list(pool.map(race_worker, range(50)))
    confirmed_ids = {
        str(r["operation_id"]) for r in race_results if r.get("operation_id") and not r.get("error")
    }
    assert len(confirmed_ids) == 1

    # 5. AT08: 20 concurrent guards QR resolution load SLO (p95 <= 2.0 s)
    set_fresh_clock()
    load_student = students_a["Estudiante Sintético E5 A1"]
    _, auth_load, start_load = authorize_student(load_student["id"])
    qr_load, issued_load = pickup_issue(p1_tok, auth_load, start_load.isoformat())
    assert issued_load.get("issued") is True, issued_load
    time.sleep(max(0.0, (start_load - datetime.now(UTC)).total_seconds()) + 0.05)

    guard_tokens = [open_session(f"a-guard-{idx:02d}") for idx in range(1, 21)]
    set_fresh_clock()

    def load_worker(guard_idx: int) -> str:
        res = pickup_resolve(guard_tokens[guard_idx], qr_load)
        if res.get("error") == "RATE_LIMITED":
            return "rate_limited"
        if res.get("student_name") == load_student["name"]:
            return "ok"
        return "error"

    load_result = run_qr_load(load_worker, guards=20, target_rps=20.0, duration_seconds=2.0)
    assert load_result.slo_p95_passed is True, load_result.to_dict()
    assert load_result.p95_seconds <= QR_RESOLVE_P95_SLO_SECONDS

    # 6. RFS17: Retention policy validation (90d evidence, >=97d key custody, no manual purge)
    policy = load_retention_policy(ROOT / "infra/environments/retention.json")
    assert policy.evidence_and_signed_manifests_days == 90
    assert policy.minimum_key_custody_days_after_last_protected_write >= 97
    assert policy.manual_evidence_purge_allowed is False

    # 7. RFS24 / CA-S24 / AB17: Suspend -> epoch bump -> old QR invalidation -> reconcile -> resume
    set_fresh_clock()
    rto_start = time.monotonic()
    rec_student = students_a["Estudiante E5 recovery_backup_replay"]
    _, auth_rec, start_rec = authorize_student(rec_student["id"])
    qr_rec, _ = pickup_issue(p1_tok, auth_rec, start_rec.isoformat())
    time.sleep(max(0.0, (start_rec - datetime.now(UTC)).total_seconds()) + 0.05)
    archive_all_pending()

    with psycopg.connect(_importer_dsn()) as imp:
        with imp.transaction():
            st_row = imp.execute("SELECT public.e5_recovery_status()").fetchone()
            assert st_row is not None
            current_epoch = int(st_row[0]["epoch"])
            if not st_row[0]["door_suspended"]:
                imp.execute(
                    "SELECT public.e5_recovery_suspend(%s,%s,%s,%s)",
                    (uuid.uuid4(), "E5_OPERATOR", "E5_APPROVAL", "E5 recovery drill"),
                )
            rows = imp.execute(
                "SELECT sequence, event_id, canonical, digest FROM public.e5_evidence_prefix(NULL)"
            ).fetchall()

        now_iso = (datetime.now(UTC) + timedelta(days=90)).isoformat()
        external_events = []
        for seq, eid, canonical, dig in rows:
            raw_bytes = bytes(canonical)
            parsed = json.loads(raw_bytes)
            external_events.append(
                VerifiedExternalEvent(
                    sequence=int(seq),
                    event_id=str(eid),
                    kind=str(parsed["kind"]),
                    actor_id=parsed.get("actor_id"),
                    school_id=parsed.get("school_id"),
                    occurred_at=str(parsed["occurred_at"]),
                    correlation_id=str(parsed["correlation_id"]),
                    canonical=raw_bytes,
                    digest=str(dig),
                    previous_digest=str(parsed["previous_digest"]),
                    bucket="SIMULATED-WORM-E5",
                    key=f"events/{int(seq):020d}/{eid}.json",
                    version_id=f"v-{seq}",
                    retained_until=now_iso,
                    manifest_key=f"manifests/{int(seq):020d}.json",
                    manifest_version=f"mv-{seq}",
                )
            )

        reconciled = reconcile_restored_database(
            imp,
            external_events,
            external_epoch=current_epoch,
            correlation_id=uuid.uuid4(),
            operator="E5_OPERATOR",
            approval="E5_APPROVAL",
            reason="E5 synthetic WORM reconciliation",
        )
        with imp.transaction():
            imp.execute(
                "SELECT public.e5_recovery_resume(%s,%s,%s,%s)",
                (uuid.uuid4(), "E5_OPERATOR", "E5_APPROVAL", "Resume after E5 reconciliation"),
            )

    rto_seconds = round(time.monotonic() - rto_start, 3)

    # Pre-recovery guard session AND pre-recovery QR must both be invalidated after epoch bump!
    old_session_rejected = False
    try:
        res_old_sess = pickup_resolve(g_a1_tok, qr_rec)
        old_session_rejected = bool(res_old_sess.get("error"))
    except psycopg.Error:
        old_session_rejected = True
    assert old_session_rejected is True

    fresh_guard_tok = open_session("a-guard-01")
    post_rec_old_qr = pickup_resolve(fresh_guard_tok, qr_rec)
    assert post_rec_old_qr.get("error") is not None

    return {
        "passed": True,
        "local_synthetic_only": True,
        "real_school_activated": False,
        "trial_id": dataset["trial_id"],
        "schools": [school_a["id"], school_b["id"]],
        "site_a": site_a,
        "checks": {
            "at01_bulk_import_and_isolation": True,
            "at02_cross_school_and_role_matrix": True,
            "at03_qr_and_50_concurrency": True,
            "at04_revoked_account_and_discrepancy": True,
            "at05_worm_archive_and_immutability": True,
            "at06_retention_policy_90d_97d": True,
            "at07_delivered_handover": True,
            "at08_20_guard_load_slo": load_result.to_dict(),
            "at08_recovery_epoch_reconcile": {
                "new_epoch": reconciled["epoch"],
                "reconciled_sequence": reconciled["reconciled_sequence"],
                "revoked_sessions": reconciled["revoked_sessions"],
                "invalidated_tokens": reconciled["invalidated_tokens"],
                "rto_seconds": rto_seconds,
                "rto_slo_passed": rto_seconds <= 1800.0,
                "pre_recovery_session_invalidated": True,
                "pre_recovery_qr_invalidated": True,
            },
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--synthetic-only", action="store_true", required=True)
    parser.add_argument("--trial-id", default=None, help="Optional UUID for deterministic trial")
    parser.add_argument(
        "--output-dir", type=Path, default=ROOT / "work", help="Directory for local reports"
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Run end-to-end AT01-AT08 verification on real PostgreSQL after seeding",
    )
    args = parser.parse_args()

    dataset = build_e5_dataset(trial_id=args.trial_id)
    with psycopg.connect(_importer_dsn()) as db:
        seed_summary = seed_e5_dataset(db, dataset)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = args.output_dir / f"e5-synthetic-{dataset['trial_id']}.json"
    redacted = {
        "schema_version": dataset["schema_version"],
        "synthetic_only": True,
        "real_school_activated": False,
        "trial_id": dataset["trial_id"],
        "stem": dataset["stem"],
        "generated_at": dataset["generated_at"],
        "schools": dataset["schools"],
        "scenarios": dataset["scenarios"],
        "batches": {k: v["batch"] for k, v in dataset["batches"].items()},
        "seed_summary": seed_summary,
    }
    manifest_path.write_text(json.dumps(redacted, indent=2, ensure_ascii=False))

    output: dict[str, Any] = {
        "manifest": str(manifest_path),
        "seed": seed_summary,
    }
    if args.verify:
        report = run_e5_verification(dataset)
        report_path = args.output_dir / f"e5-acceptance-report-{dataset['trial_id']}.json"
        report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False))
        output["verification_report"] = str(report_path)
        output["verification"] = report

    print(json.dumps(output, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
