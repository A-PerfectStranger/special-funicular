"""End-to-end E5 synthetic dataset seeding and AT01-AT08 verification on real PostgreSQL."""

from __future__ import annotations

from typing import Any

import psycopg
import pytest

from scripts.e5_fixture_data import build_e5_dataset
from scripts.seed_e5_synthetic import _importer_dsn, run_e5_verification, seed_e5_dataset

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def runtime_database(django_db_blocker: Any) -> Any:
    with django_db_blocker.unblock():
        yield


def test_e5_fresh_synthetic_dataset_passes_end_to_end_at01_to_at08() -> None:
    """Seed a brand-new temporary E5 dataset and verify AT01-AT08 with real PostgreSQL roles."""
    dataset = build_e5_dataset()
    with psycopg.connect(_importer_dsn()) as db:
        seed_summary = seed_e5_dataset(db, dataset)
    assert seed_summary["seeded"] is True
    assert seed_summary["schools"] == 2
    assert seed_summary["real_school_activated"] is False

    report = run_e5_verification(dataset)
    assert report["passed"] is True
    assert report["local_synthetic_only"] is True
    assert report["real_school_activated"] is False
    checks = report["checks"]
    assert checks["at01_bulk_import_and_isolation"] is True
    assert checks["at02_cross_school_and_role_matrix"] is True
    assert checks["at03_qr_and_50_concurrency"] is True
    assert checks["at04_revoked_account_and_discrepancy"] is True
    assert checks["at05_worm_archive_and_immutability"] is True
    assert checks["at06_retention_policy_90d_97d"] is True
    assert checks["at07_delivered_handover"] is True
    assert checks["at08_20_guard_load_slo"]["slo_p95_passed"] is True
    assert checks["at08_recovery_epoch_reconcile"]["rto_slo_passed"] is True
    assert checks["at08_recovery_epoch_reconcile"]["pre_recovery_session_invalidated"] is True
    assert checks["at08_recovery_epoch_reconcile"]["pre_recovery_qr_invalidated"] is True
