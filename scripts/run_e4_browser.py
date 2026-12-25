"""Real E4 staging acceptance runner; reuses the job's E2/E3 cohort without resetting history."""

from __future__ import annotations

import json
import os
import subprocess

from scripts.e2_fixture_control import load, read_context
from scripts.e3_fixture_data import fixture_batch


def main() -> int:
    cohort, config, environment = load()
    state, _, _ = read_context()
    if environment.get("e4_enabled") is not True:
        raise RuntimeError("BLOCKED: E4 operations flag not enabled in staging configuration")
    primary = {name: value for name, value in cohort["users"].items() if value["principal"]}
    web_users = {name: state["users"][name] for name in ["e1-a-school", "e1-b-school", "e1-system"]}
    e3_batch = fixture_batch(cohort)
    payload = {
        "trial_id": cohort["trial_id"],
        "users": {**primary, **web_users},
        "origin": environment["base_url"],
        "mobile_redirect": config["MobileRedirect"],
        "school_a_student_ids": [student["id"] for student in e3_batch["students"]],
    }
    child_env = os.environ.copy()
    child_env["NODE_USE_ENV_PROXY"] = "1"
    for name in ["DEBUG", "PWDEBUG", "NODE_DEBUG"]:
        child_env.pop(name, None)
    return subprocess.run(
        ["node", "--experimental-strip-types", "tests/staging/e4-browser.mjs"],
        input=json.dumps(payload).encode(),
        env=child_env,
        check=False,
    ).returncode


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        print("BLOCKED: E4 synthetic setup failed; no reset or partial acceptance.")
        raise SystemExit(2) from None
