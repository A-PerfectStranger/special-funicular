"""Private RFS24 recovery command: suspend door, bump epoch, reconcile WORM and resume."""

from __future__ import annotations

import base64
import json
import os
import uuid
from pathlib import Path
from typing import Any

import boto3
import psycopg
from archive_worker.verifier import ExternalVerifier, VerifiedExternalEvent
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError, CommandParser

from pickup.recovery import RecoveryBlocked, reconcile_restored_database


def _connect_importer() -> psycopg.Connection[Any]:
    db = psycopg.connect(os.environ["IMPORT_DATABASE_URL"], connect_timeout=3)
    if db.execute("SELECT current_user").fetchone() != ("retiro_importer",):
        db.close()
        raise ValueError("retiro_importer required")
    if (
        settings.APP_ENV in {"staging", "production"}
        and db.info.get_parameters().get("sslmode") != "verify-full"
    ):
        db.close()
        raise ValueError("verify-full TLS required")
    return db


def _load_snapshot_events(path: Path) -> list[VerifiedExternalEvent]:
    raw = json.loads(path.read_text())
    if not isinstance(raw, list):
        raise ValueError("Expected list of verified external events")
    events: list[VerifiedExternalEvent] = []
    for item in raw:
        events.append(
            VerifiedExternalEvent(
                sequence=int(item["sequence"]),
                event_id=str(item["event_id"]),
                kind=str(item["kind"]),
                actor_id=item.get("actor_id"),
                school_id=item.get("school_id"),
                occurred_at=str(item["occurred_at"]),
                correlation_id=str(item["correlation_id"]),
                canonical=base64.b64decode(item["canonical_base64"], validate=True),
                digest=str(item["digest"]),
                previous_digest=str(item["previous_digest"]),
                bucket=str(item["bucket"]),
                key=str(item["key"]),
                version_id=str(item["version_id"]),
                retained_until=str(item["retained_until"]),
                manifest_key=str(item["manifest_key"]),
                manifest_version=str(item["manifest_version"]),
            )
        )
    return events


class Command(BaseCommand):
    help = "Operate RFS24 disaster recovery: status, suspend, reconcile (WORM/snapshot) or resume."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("operation", choices=["status", "suspend", "reconcile", "resume"])
        parser.add_argument("--file", help="Private JSON input; see E5 runbook")
        parser.add_argument(
            "--external-snapshot",
            help="Verified external archive snapshot JSON (for offline/local drills)",
        )
        parser.add_argument("--retention-days", type=int, default=7)

    def handle(self, *args: Any, **options: Any) -> None:
        operation = options["operation"]
        try:
            with _connect_importer() as db:
                if operation == "status":
                    row = db.execute("SELECT public.e5_recovery_status()").fetchone()
                    if not row:
                        raise ValueError("status unavailable")
                    self.stdout.write(json.dumps(row[0]))
                    return

                if not options.get("file"):
                    raise ValueError("--file required")
                raw = Path(options["file"]).read_bytes()
                if len(raw) > 8192:
                    raise ValueError("input too large")
                data = json.loads(raw)

                if operation == "suspend":
                    if set(data) != {"id", "operator", "approval", "reason"}:
                        raise ValueError("invalid fields")
                    with db.transaction():
                        row = db.execute(
                            "SELECT public.e5_recovery_suspend(%s,%s,%s,%s)",
                            (
                                uuid.UUID(data["id"]),
                                data["operator"],
                                data["approval"],
                                data["reason"],
                            ),
                        ).fetchone()
                    if not row:
                        raise ValueError("suspend failed")
                    self.stdout.write(json.dumps(row[0]))
                    return

                if operation == "resume":
                    if set(data) != {"id", "operator", "approval", "reason"}:
                        raise ValueError("invalid fields")
                    with db.transaction():
                        row = db.execute(
                            "SELECT public.e5_recovery_resume(%s,%s,%s,%s)",
                            (
                                uuid.UUID(data["id"]),
                                data["operator"],
                                data["approval"],
                                data["reason"],
                            ),
                        ).fetchone()
                    if not row:
                        raise ValueError("resume failed")
                    self.stdout.write(json.dumps(row[0]))
                    return

                # reconcile
                if set(data) != {
                    "id",
                    "external_epoch",
                    "operator",
                    "approval",
                    "reason",
                }:
                    raise ValueError("invalid reconcile fields")
                if options.get("external_snapshot"):
                    external = _load_snapshot_events(Path(options["external_snapshot"]))
                else:
                    region = os.environ["AWS_REGION"]
                    verifier = ExternalVerifier(
                        boto3.client("s3", region_name=region),
                        boto3.client("kms", region_name=region),
                        os.environ["ARCHIVE_BUCKET"],
                        os.environ["MANIFEST_KMS_KEY_ARN"],
                        os.environ["ARCHIVE_KMS_KEY_ARN"],
                        retention_days=int(options["retention_days"]),
                    )
                    external = verifier.export_verified_events()
                result = reconcile_restored_database(
                    db,
                    external,
                    external_epoch=int(data["external_epoch"]),
                    correlation_id=uuid.UUID(data["id"]),
                    operator=data["operator"],
                    approval=data["approval"],
                    reason=data["reason"],
                )
                self.stdout.write(json.dumps(result))
        except RecoveryBlocked as blocked:
            raise CommandError(f"RECOVERY_BLOCKED: {blocked.code}") from None
        except Exception:
            raise CommandError(
                "Recovery operation rejected; inspect private input and configuration"
            ) from None
