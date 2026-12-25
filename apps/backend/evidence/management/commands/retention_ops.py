"""Private RFS17 retention command: validate policy, check immutability, apply cleanup."""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path
from typing import Any

import psycopg
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError, CommandParser

from evidence.retention import RetentionPolicyError, load_retention_policy


class Command(BaseCommand):
    help = "Validate and execute RFS17 automated operational retention without purging evidence."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("operation", choices=["validate", "apply"])
        parser.add_argument(
            "--policy",
            default="infra/environments/retention.json",
            help="Path to approved retention policy JSON",
        )
        parser.add_argument("--file", help="Private JSON command payload for apply")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args: Any, **options: Any) -> None:
        try:
            policy = load_retention_policy(Path(options["policy"]))
            with psycopg.connect(os.environ["IMPORT_DATABASE_URL"], connect_timeout=3) as db:
                if db.execute("SELECT current_user").fetchone() != ("retiro_importer",):
                    raise ValueError("retiro_importer required")
                if (
                    settings.APP_ENV in {"staging", "production"}
                    and db.info.get_parameters().get("sslmode") != "verify-full"
                ):
                    raise ValueError("verify-full TLS required")

                immut_row = db.execute("SELECT public.e5_check_evidence_immutability()").fetchone()
                if not immut_row or not immut_row[0].get("immutable"):
                    raise ValueError("Evidence immutability check failed")

                if options["operation"] == "validate":
                    self.stdout.write(
                        json.dumps(
                            {
                                "policy_valid": True,
                                "selection_basis": policy.selection_basis,
                                **immut_row[0],
                            }
                        )
                    )
                    return

                if not options.get("file"):
                    raise ValueError("--file required for apply")
                raw = Path(options["file"]).read_bytes()
                if len(raw) > 8192:
                    raise ValueError("input too large")
                data = json.loads(raw)
                if set(data) != {"id", "operator", "approval", "reason"}:
                    raise ValueError("invalid fields")

                with db.transaction():
                    row = db.execute(
                        "SELECT public.e5_apply_retention(%s,%s::jsonb,%s,%s,%s,%s)",
                        (
                            uuid.UUID(data["id"]),
                            json.dumps(policy.to_sql_json()),
                            bool(options["dry_run"]),
                            data["operator"],
                            data["approval"],
                            data["reason"],
                        ),
                    ).fetchone()
                if not row:
                    raise ValueError("retention cycle failed")
                self.stdout.write(json.dumps(row[0]))
        except RetentionPolicyError as exc:
            raise CommandError(f"RETENTION_POLICY_REJECTED: {exc}") from None
        except Exception:
            raise CommandError(
                "Retention operation rejected; inspect policy, input and credentials"
            ) from None
