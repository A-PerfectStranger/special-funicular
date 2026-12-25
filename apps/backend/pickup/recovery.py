"""RFS24 / CA-S24 / AB17: Domain recovery, epoch bump and external WORM reconciliation."""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from datetime import datetime
from typing import Any

import psycopg
from archive_worker.verifier import VerifiedExternalEvent

RTO_TARGET_SECONDS = 1800.0


class RecoveryBlocked(RuntimeError):
    """Fail-closed block preventing door reopening until gaps/divergence are resolved."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def validate_external_chain(events: list[VerifiedExternalEvent]) -> None:
    """Ensure contiguous 1..N external chain with exact SHA-256 and zero gaps."""
    if not events:
        raise RecoveryBlocked("EXTERNAL_ARCHIVE_EMPTY")
    previous = "0" * 64
    seen_ids: set[str] = set()
    for expected_seq, item in enumerate(events, 1):
        if item.sequence != expected_seq:
            raise RecoveryBlocked("EXTERNAL_SEQUENCE_GAP")
        if item.event_id in seen_ids:
            raise RecoveryBlocked("EXTERNAL_DUPLICATE_EVENT")
        if item.previous_digest != previous:
            raise RecoveryBlocked("EXTERNAL_CHAIN_DIVERGENCE")
        if hashlib.sha256(item.canonical).hexdigest() != item.digest:
            raise RecoveryBlocked("EXTERNAL_DIGEST_MISMATCH")
        parsed = json.loads(item.canonical)
        if (
            parsed.get("id") != item.event_id
            or parsed.get("sequence") != item.sequence
            or parsed.get("previous_digest") != previous
        ):
            raise RecoveryBlocked("EXTERNAL_CANONICAL_MISMATCH")
        previous = item.digest
        seen_ids.add(item.event_id)


def reconcile_restored_database(
    db: psycopg.Connection[Any],
    external_events: list[VerifiedExternalEvent],
    *,
    external_epoch: int,
    correlation_id: uuid.UUID,
    operator: str,
    approval: str,
    reason: str,
) -> dict[str, Any]:
    """Reconcile a restored PostgreSQL backup against verified external WORM events.

    Always leaves the door suspended if any lag, gap, divergence or missing reference
    is detected. Never reopens the door automatically; caller invokes resume explicitly
    only after reconciliation succeeds.
    """
    started = time.monotonic()
    if type(external_epoch) is not int or external_epoch < 1:
        raise RecoveryBlocked("INVALID_EXTERNAL_EPOCH")
    validate_external_chain(external_events)

    with db.transaction():
        if db.execute("SELECT current_user").fetchone() != ("retiro_importer",):
            raise RecoveryBlocked("IMPORTER_IDENTITY_REQUIRED")
        status_row = db.execute("SELECT public.e5_recovery_status()").fetchone()
        if not status_row or not isinstance(status_row[0], dict):
            raise RecoveryBlocked("RECOVERY_STATUS_UNAVAILABLE")
        current_status: dict[str, Any] = status_row[0]
        db_epoch = int(current_status["epoch"])
        db_head_seq = int(current_status["head_sequence"])
        new_epoch = max(db_epoch, external_epoch) + 1

        if db_head_seq > len(external_events):
            raise RecoveryBlocked("EXTERNAL_ARCHIVE_LAG")

        # Byte-for-byte verification of restored backup prefix against external WORM.
        prefix_rows = db.execute(
            "SELECT sequence, event_id, canonical, digest FROM public.e5_evidence_prefix(%s)",
            (db_head_seq,),
        ).fetchall()
        if len(prefix_rows) != db_head_seq:
            raise RecoveryBlocked("DATABASE_PREFIX_GAP")
        for seq, eid, canonical, digest_hex in prefix_rows:
            ext = external_events[seq - 1]
            if (
                int(seq) != ext.sequence
                or str(eid) != ext.event_id
                or bytes(canonical) != ext.canonical
                or str(digest_hex) != ext.digest
            ):
                raise RecoveryBlocked("DATABASE_ARCHIVE_DIVERGENCE")

        prep_row = db.execute(
            "SELECT public.e5_recovery_prepare_restore(%s,%s)",
            (new_epoch, reason[:120]),
        ).fetchone()
        if not prep_row:
            raise RecoveryBlocked("PREPARE_RESTORE_FAILED")
        prepared: dict[str, Any] = prep_row[0]

        replayed = 0
        missing_references = 0
        for ext in external_events[db_head_seq:]:
            applied_row = db.execute(
                "SELECT public.e5_recovery_apply_external_event("
                "%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (
                    uuid.UUID(ext.event_id),
                    ext.sequence,
                    ext.kind,
                    uuid.UUID(ext.actor_id) if ext.actor_id else None,
                    uuid.UUID(ext.school_id) if ext.school_id else None,
                    datetime.fromisoformat(ext.occurred_at),
                    uuid.UUID(ext.correlation_id),
                    ext.canonical,
                    ext.digest,
                    ext.previous_digest,
                    ext.bucket,
                    ext.key,
                    ext.version_id,
                    datetime.fromisoformat(ext.retained_until),
                    ext.manifest_key,
                    ext.manifest_version,
                ),
            ).fetchone()
            if not applied_row:
                raise RecoveryBlocked("EXTERNAL_APPLY_FAILED")
            replayed += 1
            if applied_row[0].get("missing_reference") is True:
                missing_references += 1

        if missing_references > 0:
            raise RecoveryBlocked("UNRECOVERED_REFERENCES")

        anchor = external_events[-1]
        mark_row = db.execute(
            "SELECT public.e5_recovery_mark_reconciled(%s,%s,%s,%s,%s,%s)",
            (
                correlation_id,
                anchor.sequence,
                anchor.digest,
                operator,
                approval,
                reason,
            ),
        ).fetchone()
        if not mark_row:
            raise RecoveryBlocked("MARK_RECONCILED_FAILED")
        marked: dict[str, Any] = mark_row[0]

    rto_seconds = round(time.monotonic() - started, 3)
    return {
        "reconciled": True,
        "door_suspended": True,
        "previous_epoch": prepared["previous_epoch"],
        "epoch": prepared["epoch"],
        "restored_from_sequence": db_head_seq,
        "replayed_events": replayed,
        "reconciled_sequence": marked["reconciled_sequence"],
        "reconciled_digest": marked["reconciled_digest"],
        "revoked_sessions": prepared["revoked_sessions"],
        "invalidated_tokens": prepared["invalidated_tokens"],
        "event_id": marked["event_id"],
        "rto_seconds": rto_seconds,
        "rto_within_target": rto_seconds <= RTO_TARGET_SECONDS,
    }
