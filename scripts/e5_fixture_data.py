"""Fresh one-use synthetic E5 dataset generator (AT01-AT08 / section 9 fixtures).

Generates a complete, isolated synthetic dataset per trial UUID without resetting or
mutating any prior cohorts or evidence:
- 2 schools with distinct IANA timezones (America/Bogota, America/Guayaquil)
- 2 families per school (principal + secondary, including multi-child families)
- Blocked student & revoked/deactivated parent account
- 20 distinct synthetic guards on School A (AT08 load + 2-guard concurrency) + 2 on School B
- 2 school admins (ADMIN_ESCUELA) + 1 system admin (ADMIN_SISTEMA)
- Synthetic non-person geometric caregiver PNG photos and synthetic document IDs
- family_ops / e2_import schema-valid bulk batches ready for private staging/local seeding
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from PIL import Image, ImageDraw

E5_ISSUER = "https://idp.synthetic.invalid/e5"
E5_QR_SCENARIOS = (
    "delivered_ok",
    "not_delivered_ok",
    "discrepancy_rejected",
    "evidence_timeout",
    "permission_expired",
    "concurrency_50",
    "revoked_mid_flight",
    "recovery_backup_replay",
)


def _ns_uuid(trial_id: uuid.UUID, label: str) -> str:
    return str(uuid.uuid5(trial_id, f"retiro-e5-synthetic/{label}"))


def synthetic_caregiver_photo_b64(seed_label: str) -> str:
    """Create a small, valid, non-person geometric JPEG encoded as base64."""
    digest = hashlib.sha256(seed_label.encode("utf-8")).digest()
    bg = (40 + digest[0] % 160, 40 + digest[1] % 160, 40 + digest[2] % 160)
    fg = (200 + digest[3] % 55, 200 + digest[4] % 55, 200 + digest[5] % 55)
    img = Image.new("RGB", (128, 128), color=bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle([16, 16, 112, 112], outline=fg, width=4)
    draw.ellipse([36, 36, 92, 92], fill=fg)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _all_week_windows(start_date: str, end_date: str) -> list[dict[str, Any]]:
    return [
        {
            "weekday": day,
            "from": "00:00",
            "until": "23:59",
            "start_date": start_date,
            "end_date": end_date,
        }
        for day in range(1, 8)
    ]


def build_e5_dataset(
    *,
    trial_id: str | None = None,
    issuer: str = E5_ISSUER,
    guards_school_a: int = 20,
    guards_school_b: int = 2,
    reference_date: datetime | None = None,
) -> dict[str, Any]:
    """Generate a brand-new, self-contained E5 synthetic dataset for one trial."""
    if guards_school_a < 2 or guards_school_b < 2:
        raise ValueError("E5 requires at least 2 guards per school")
    trial_uuid = uuid.UUID(trial_id) if trial_id else uuid.uuid4()
    trial_str = str(trial_uuid)
    stem = f"e5-{trial_uuid.hex[:12]}"
    today = (reference_date or datetime.now(UTC)).date()
    start_date = str(today - timedelta(days=1))
    end_date = str(today + timedelta(days=180))
    windows = _all_week_windows(start_date, end_date)

    schools = [
        {
            "key": "a",
            "id": _ns_uuid(trial_uuid, "school-a"),
            "name": f"Escuela Sintética E5 Norte ({stem})",
            "site_id": _ns_uuid(trial_uuid, "site-a"),
            "site_name": "Sede Norte E5",
            "timezone": "America/Bogota",
        },
        {
            "key": "b",
            "id": _ns_uuid(trial_uuid, "school-b"),
            "name": f"Escuela Sintética E5 Sur ({stem})",
            "site_id": _ns_uuid(trial_uuid, "site-b"),
            "site_name": "Sede Sur E5",
            "timezone": "America/Guayaquil",
        },
    ]

    accounts: list[dict[str, Any]] = []
    parents: list[dict[str, Any]] = []
    batches: dict[str, dict[str, Any]] = {}
    caregivers: list[dict[str, Any]] = []

    for school in schools:
        key = school["key"]
        school_id = school["id"]
        site_id = school["site_id"]
        batch_parents: list[dict[str, Any]] = []
        batch_students: list[dict[str, Any]] = []
        batch_links: list[dict[str, Any]] = []

        # Family 1 (multi-child: 2 students) & Family 2 (1 student), principal + secondary each.
        for fam in ("1", "2"):
            for kind in ("p", "s"):
                label = f"{key}-fam{fam}-{kind}"
                parent_id = _ns_uuid(trial_uuid, f"parent-{label}")
                account_id = _ns_uuid(trial_uuid, f"account-{label}")
                subject = _ns_uuid(trial_uuid, f"sub-{label}")
                contact = f"{stem}-{label}@synthetic.invalid"
                invitation_token = secrets.token_urlsafe(32)
                batch_parents.append({"id": parent_id, "contact": contact})
                parents.append(
                    {
                        "label": label,
                        "school_key": key,
                        "family": fam,
                        "principal": kind == "p",
                        "parent_id": parent_id,
                        "account_id": account_id,
                        "subject": subject,
                        "contact": contact,
                        "invitation_hash": hashlib.sha256(invitation_token.encode()).hexdigest(),
                        "active": True,
                    }
                )
                accounts.append(
                    {
                        "label": label,
                        "id": account_id,
                        "issuer": issuer,
                        "subject": subject,
                        "role": "PADRE",
                        "school_id": None,
                        "site_id": None,
                        "active": True,
                    }
                )

            student_slots = ("1", "2") if fam == "1" else ("3",)
            for slot in student_slots:
                student_id = _ns_uuid(trial_uuid, f"student-{key}-{slot}")
                batch_students.append(
                    {
                        "id": student_id,
                        "site_id": site_id,
                        "name": f"Estudiante Sintético E5 {key.upper()}{slot}",
                        "windows": windows,
                        "blocked": False,
                    }
                )
                for kind in ("p", "s"):
                    batch_links.append(
                        {
                            "student_id": student_id,
                            "parent_id": _ns_uuid(trial_uuid, f"parent-{key}-fam{fam}-{kind}"),
                            "principal": kind == "p",
                        }
                    )

        # School A also includes a blocked student, a revoked parent link, and scenario students
        if key == "a":
            blocked_student_id = _ns_uuid(trial_uuid, "student-a-blocked")
            batch_students.append(
                {
                    "id": blocked_student_id,
                    "site_id": site_id,
                    "name": "Estudiante Sintético E5 Bloqueado",
                    "windows": windows,
                    "blocked": True,
                }
            )
            batch_links.append(
                {
                    "student_id": blocked_student_id,
                    "parent_id": _ns_uuid(trial_uuid, "parent-a-fam1-p"),
                    "principal": True,
                }
            )

            # Revoked/deactivated secondary account linked to student a-1 for RFS08/AB11 testing
            revoked_parent_id = _ns_uuid(trial_uuid, "parent-a-revoked")
            revoked_account_id = _ns_uuid(trial_uuid, "account-a-revoked")
            revoked_sub = _ns_uuid(trial_uuid, "sub-a-revoked")
            revoked_contact = f"{stem}-a-revoked@synthetic.invalid"
            batch_parents.append({"id": revoked_parent_id, "contact": revoked_contact})
            batch_links.append(
                {
                    "student_id": _ns_uuid(trial_uuid, "student-a-1"),
                    "parent_id": revoked_parent_id,
                    "principal": False,
                }
            )
            parents.append(
                {
                    "label": "a-revoked",
                    "school_key": "a",
                    "family": "1",
                    "principal": False,
                    "parent_id": revoked_parent_id,
                    "account_id": revoked_account_id,
                    "subject": revoked_sub,
                    "contact": revoked_contact,
                    "invitation_hash": hashlib.sha256(
                        secrets.token_urlsafe(32).encode()
                    ).hexdigest(),
                    "active": False,
                }
            )
            accounts.append(
                {
                    "label": "a-revoked",
                    "id": revoked_account_id,
                    "issuer": issuer,
                    "subject": revoked_sub,
                    "role": "PADRE",
                    "school_id": None,
                    "site_id": None,
                    "active": False,
                }
            )

            # Dedicated scenario students so every E5 QR state has its own clean episode
            for scenario in E5_QR_SCENARIOS:
                sc_student_id = _ns_uuid(trial_uuid, f"student-e5-{scenario}")
                batch_students.append(
                    {
                        "id": sc_student_id,
                        "site_id": site_id,
                        "name": f"Estudiante E5 {scenario}",
                        "windows": windows,
                        "blocked": False,
                    }
                )
                for kind in ("p", "s"):
                    batch_links.append(
                        {
                            "student_id": sc_student_id,
                            "parent_id": _ns_uuid(trial_uuid, f"parent-a-fam1-{kind}"),
                            "principal": kind == "p",
                        }
                    )

        # Guards for this school
        guard_count = guards_school_a if key == "a" else guards_school_b
        for idx in range(1, guard_count + 1):
            label = f"{key}-guard-{idx:02d}"
            accounts.append(
                {
                    "label": label,
                    "id": _ns_uuid(trial_uuid, f"account-{label}"),
                    "issuer": issuer,
                    "subject": _ns_uuid(trial_uuid, f"sub-{label}"),
                    "role": "GUARDIA",
                    "school_id": school_id,
                    "site_id": site_id,
                    "active": True,
                }
            )

        # School admin (ADMIN_ESCUELA)
        admin_label = f"{key}-admin"
        accounts.append(
            {
                "label": admin_label,
                "id": _ns_uuid(trial_uuid, f"account-{admin_label}"),
                "issuer": issuer,
                "subject": _ns_uuid(trial_uuid, f"sub-{admin_label}"),
                "role": "ADMIN_ESCUELA",
                "school_id": school_id,
                "site_id": None,
                "active": True,
            }
        )

        # Synthetic caregivers for this school
        caregivers.append(
            {
                "label": f"{key}-caregiver-1",
                "school_key": key,
                "name": f"Cuidador Sintético E5 {key.upper()}1",
                "document": f"SYN-E5-{key.upper()}-{trial_uuid.hex[:6].upper()}",
                "photo_base64": synthetic_caregiver_photo_b64(f"{trial_str}-{key}-cg1"),
            }
        )

        batch: dict[str, Any] = {
            "schema_version": 1,
            "id": _ns_uuid(trial_uuid, f"batch-{key}"),
            "school_id": school_id,
            "parents": batch_parents,
            "students": batch_students,
            "links": batch_links,
        }
        batch_raw = json.dumps(batch, sort_keys=True)
        batches[key] = {
            "batch": batch,
            "sha256": hashlib.sha256(batch_raw.encode("utf-8")).hexdigest(),
        }

    # Global system admin (ADMIN_SISTEMA)
    accounts.append(
        {
            "label": "system-admin",
            "id": _ns_uuid(trial_uuid, "account-system-admin"),
            "issuer": issuer,
            "subject": _ns_uuid(trial_uuid, "sub-system-admin"),
            "role": "ADMIN_SISTEMA",
            "school_id": None,
            "site_id": None,
            "active": True,
        }
    )

    return {
        "schema_version": 1,
        "synthetic_only": True,
        "real_school_activated": False,
        "trial_id": trial_str,
        "stem": stem,
        "issuer": issuer,
        "generated_at": (reference_date or datetime.now(UTC)).isoformat(),
        "schools": schools,
        "accounts": accounts,
        "parents": parents,
        "caregivers": caregivers,
        "batches": batches,
        "scenarios": list(E5_QR_SCENARIOS),
    }
