"""Unit checks for the E4 integrated staging gate and CD workflow wiring."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import yaml

from scripts import run_e4_browser


def test_cd_wires_e4_acceptance_before_production() -> None:
    cd = yaml.safe_load(Path(".github/workflows/cd.yml").read_text())
    e4_checks = yaml.safe_load(Path(".github/workflows/e4-checks.yml").read_text())
    jobs = cd["jobs"]
    assert "e4-acceptance" in jobs
    assert jobs["e4-acceptance"]["uses"] == "./.github/workflows/e4-checks.yml"
    assert "e4-acceptance" in jobs["production-prepare"]["needs"]
    assert "e4-acceptance" in jobs["production"]["needs"]
    assert "needs.staging.outputs.e4_enabled == 'true'" in jobs["e4-acceptance"]["if"]
    assert "needs.e4-acceptance.result == 'success'" in jobs["production-prepare"]["if"]
    assert "needs.e4-acceptance.result == 'success'" in jobs["production"]["if"]
    steps = e4_checks["jobs"]["operations"]["steps"]
    commands = "\n".join(s.get("run", "") for s in steps)
    assert "scripts.run_e4_browser" in commands
    assert "scripts.verify_e1_staging" in commands
    assert "--role E1Verifier" in commands


def test_run_e4_browser_blocks_when_e4_flag_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    cohort: dict[str, Any] = {"trial_id": "t1", "users": {}}
    config = {"MobileRedirect": "retiro-seguro-staging://auth/callback"}
    env = {"base_url": "https://example.ecs.us-east-1.on.aws", "e4_enabled": False}
    monkeypatch.setattr(run_e4_browser, "load", lambda: (cohort, config, env))
    monkeypatch.setattr(run_e4_browser, "read_context", lambda: ({"users": {}}, config, env))
    with pytest.raises(RuntimeError, match="BLOCKED: E4 operations flag not enabled"):
        run_e4_browser.main()
