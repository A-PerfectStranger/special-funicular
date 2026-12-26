"""Unit tests for the fresh one-use synthetic E5 dataset generator."""

from __future__ import annotations

import base64
import io

from jsonschema import Draft202012Validator, FormatChecker
from PIL import Image
from school_roster.management.commands.family_ops import BATCH

from scripts.e5_fixture_data import E5_QR_SCENARIOS, build_e5_dataset


def test_e5_dataset_covers_section_9_fixtures_and_family_ops_schema() -> None:
    dataset = build_e5_dataset()
    assert dataset["schema_version"] == 1
    assert dataset["synthetic_only"] is True
    assert dataset["real_school_activated"] is False
    assert len(dataset["schools"]) == 2
    assert {s["timezone"] for s in dataset["schools"]} == {"America/Bogota", "America/Guayaquil"}

    # Validate both generated bulk batches against the strict family_ops JSON Schema
    validator = Draft202012Validator(BATCH, format_checker=FormatChecker())
    for key in ("a", "b"):
        batch = dataset["batches"][key]["batch"]
        assert validator.is_valid(batch)
        assert all(p["contact"].endswith("@synthetic.invalid") for p in batch["parents"])

    # Verify roles: 20 guards on School A, 2 guards on School B, 2 school admins, 1 system admin
    roles = [a["role"] for a in dataset["accounts"]]
    assert roles.count("GUARDIA") == 22
    assert roles.count("ADMIN_ESCUELA") == 2
    assert roles.count("ADMIN_SISTEMA") == 1
    assert any(a["role"] == "PADRE" and a["active"] is False for a in dataset["accounts"])
    assert any(s["blocked"] is True for s in dataset["batches"]["a"]["batch"]["students"])
    assert set(dataset["scenarios"]) == set(E5_QR_SCENARIOS)

    # Verify synthetic caregiver photos are valid small JPEGs
    for cg in dataset["caregivers"]:
        raw = base64.b64decode(cg["photo_base64"], validate=True)
        with Image.open(io.BytesIO(raw)) as img:
            assert img.format == "JPEG"
            assert img.size == (128, 128)


def test_e5_dataset_generates_isolated_unique_ids_per_trial() -> None:
    d1 = build_e5_dataset()
    d2 = build_e5_dataset()
    assert d1["trial_id"] != d2["trial_id"]
    ids1 = {a["id"] for a in d1["accounts"]}
    ids2 = {a["id"] for a in d2["accounts"]}
    assert ids1.isdisjoint(ids2)
