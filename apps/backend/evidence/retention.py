"""RFS17 / CA-S17 / AB25: Retention policy validation and fail-closed enforcement rules."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any


class RetentionPolicyError(ValueError):
    """Raised when retention policy is missing, incomplete or weakens custody."""


@dataclass(frozen=True)
class RetentionPolicy:
    schema_version: int
    selection_basis: str
    evidence_and_signed_manifests_days: int
    school_access_and_sensitive_read_events_days: int
    operational_school_data_days_after_verified_deactivation: int
    caregiver_photos_days_after_last_authorization_ends: int
    notification_attempts_and_receipts_days: int
    inactive_push_endpoints_days: int
    expired_identity_sessions_and_invitation_hashes_days: int
    invitation_validity_hours: int
    encrypted_backup_days: int
    minimum_key_custody_days_after_last_protected_write: int
    manual_evidence_purge_allowed: bool
    active_references_or_incident_hold_override_deletion: bool

    def to_sql_json(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "evidence_and_signed_manifests_days": self.evidence_and_signed_manifests_days,
            "school_access_and_sensitive_read_events_days": (
                self.school_access_and_sensitive_read_events_days
            ),
            "operational_school_data_days_after_verified_deactivation": (
                self.operational_school_data_days_after_verified_deactivation
            ),
            "caregiver_photos_days_after_last_authorization_ends": (
                self.caregiver_photos_days_after_last_authorization_ends
            ),
            "notification_attempts_and_receipts_days": self.notification_attempts_and_receipts_days,
            "inactive_push_endpoints_days": self.inactive_push_endpoints_days,
            "expired_identity_sessions_and_invitation_hashes_days": (
                self.expired_identity_sessions_and_invitation_hashes_days
            ),
            "invitation_validity_hours": self.invitation_validity_hours,
            "encrypted_backup_days": self.encrypted_backup_days,
            "minimum_key_custody_days_after_last_protected_write": (
                self.minimum_key_custody_days_after_last_protected_write
            ),
            "manual_evidence_purge_allowed": self.manual_evidence_purge_allowed,
            "active_references_or_incident_hold_override_deletion": (
                self.active_references_or_incident_hold_override_deletion
            ),
        }


def validate_retention_policy(data: dict[str, Any]) -> RetentionPolicy:
    """Validate retention policy against RFS10/RFS12/RFS17 invariants."""
    if not isinstance(data, dict):
        raise RetentionPolicyError("Retention policy must be a JSON object")
    if data.get("schema_version") != 1:
        raise RetentionPolicyError("Unsupported retention schema_version")
    basis = data.get("selection_basis")
    if not isinstance(basis, str) or not basis.strip():
        raise RetentionPolicyError("Explicit selection_basis required")

    int_fields = [
        "evidence_and_signed_manifests_days",
        "school_access_and_sensitive_read_events_days",
        "operational_school_data_days_after_verified_deactivation",
        "caregiver_photos_days_after_last_authorization_ends",
        "notification_attempts_and_receipts_days",
        "inactive_push_endpoints_days",
        "expired_identity_sessions_and_invitation_hashes_days",
        "invitation_validity_hours",
        "encrypted_backup_days",
        "minimum_key_custody_days_after_last_protected_write",
    ]
    parsed: dict[str, int] = {}
    for field in int_fields:
        value = data.get(field)
        if type(value) is not int or value < 1:
            raise RetentionPolicyError(f"Invalid positive integer for {field}")
        parsed[field] = value

    if parsed["invitation_validity_hours"] != 24:
        raise RetentionPolicyError("RFS19 requires 24-hour invitation validity")
    if parsed["evidence_and_signed_manifests_days"] < 7:
        raise RetentionPolicyError("Evidence retention cannot be shorter than 7 days")
    if parsed["school_access_and_sensitive_read_events_days"] < 7:
        raise RetentionPolicyError("School access audit retention cannot be shorter than 7 days")
    max_protected = max(
        parsed["evidence_and_signed_manifests_days"],
        parsed["school_access_and_sensitive_read_events_days"],
        parsed["notification_attempts_and_receipts_days"],
    )
    if parsed["minimum_key_custody_days_after_last_protected_write"] < max_protected + 7:
        raise RetentionPolicyError(
            "RFS10/RFS17: key custody must exceed maximum protected evidence retention by >= 7 days"
        )
    if data.get("manual_evidence_purge_allowed") is not False:
        raise RetentionPolicyError("RFS17: manual evidence purge is strictly prohibited")
    if data.get("active_references_or_incident_hold_override_deletion") is not True:
        raise RetentionPolicyError(
            "RFS17: active references and incident holds must block deletion"
        )

    return RetentionPolicy(
        schema_version=1,
        selection_basis=basis.strip(),
        manual_evidence_purge_allowed=False,
        active_references_or_incident_hold_override_deletion=True,
        **parsed,
    )


def load_retention_policy(path: Path) -> RetentionPolicy:
    try:
        raw = json.loads(path.read_text())
    except (OSError, ValueError) as exc:
        raise RetentionPolicyError("Could not read retention policy file") from exc
    return validate_retention_policy(raw)
