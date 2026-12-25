"""Real E4 staging acceptance runner using permanent synthetic E1 identities."""

from __future__ import annotations

import json
import os
import subprocess

from scripts.e1_fixture_data import identifier
from scripts.e2_fixture_control import read_context

E4_USERS = ("e1-a-s1", "e1-a-admin", "e1-b-admin", "e1-system")


def main() -> int:
    state, config, environment = read_context()
    if environment.get("e4_enabled") is not True:
        raise RuntimeError("BLOCKED: E4 operations flag not enabled in staging configuration")
    users = {name: state["users"][name] for name in E4_USERS}
    payload = {
        "trial_id": "e4-synthetic-staging",
        "parent_username": "e1-a-s1",
        "users": users,
        "origin": environment["base_url"],
        "mobile_redirect": config["MobileRedirect"],
        "school_a_student_ids": [
            identifier("student-a-1"),
            identifier("student-a-2"),
            identifier("student-a-3"),
        ],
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
