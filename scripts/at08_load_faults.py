"""AT08 / §9 SLO harness: concurrent QR resolution latency p95 <= 2.0 s under 20 guards.

Supports both real local PostgreSQL benchmarking and staging HTTPS benchmarking.
Never prints QR tokens, credentials, student names or provider payloads.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

QR_RESOLVE_P95_SLO_SECONDS = 2.0


@dataclass(frozen=True)
class LoadResult:
    guards: int
    target_rps: float
    duration_seconds: float
    total_requests: int
    succeeded: int
    rate_limited: int
    errors: int
    p50_seconds: float
    p95_seconds: float
    max_seconds: float
    slo_p95_passed: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "guards": self.guards,
            "target_rps": self.target_rps,
            "duration_seconds": round(self.duration_seconds, 3),
            "total_requests": self.total_requests,
            "succeeded": self.succeeded,
            "rate_limited": self.rate_limited,
            "errors": self.errors,
            "p50_seconds": round(self.p50_seconds, 4),
            "p95_seconds": round(self.p95_seconds, 4),
            "max_seconds": round(self.max_seconds, 4),
            "slo_p95_seconds": QR_RESOLVE_P95_SLO_SECONDS,
            "slo_p95_passed": self.slo_p95_passed,
        }


def percentile(samples: list[float], pct: float) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    index = max(0, min(len(ordered) - 1, math.ceil(pct * len(ordered)) - 1))
    return ordered[index]


def run_qr_load(
    worker_fn: Callable[[int], str],
    *,
    guards: int = 20,
    target_rps: float = 5.0,
    duration_seconds: float = 900.0,
) -> LoadResult:
    """Drive paced concurrent QR resolutions across `guards` distinct guard workers.

    `worker_fn(guard_index)` returns 'ok', 'rate_limited', or 'error'.
    """
    if guards < 1 or target_rps <= 0 or duration_seconds <= 0:
        raise ValueError("Invalid load parameters")
    total_planned = max(guards, int(round(target_rps * duration_seconds)))
    interval = 1.0 / target_rps
    latencies: list[float] = []
    succeeded = 0
    rate_limited = 0
    errors = 0

    def timed_call(guard_index: int) -> tuple[str, float]:
        t0 = time.monotonic()
        outcome = worker_fn(guard_index)
        return outcome, time.monotonic() - t0

    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=guards) as pool:
        futures = []
        for idx in range(total_planned):
            due = started + idx * interval
            remaining = due - time.monotonic()
            if remaining > 0:
                time.sleep(remaining)
            futures.append(pool.submit(timed_call, idx % guards))
        for fut in futures:
            outcome, elapsed = fut.result()
            latencies.append(elapsed)
            if outcome == "ok":
                succeeded += 1
            elif outcome == "rate_limited":
                rate_limited += 1
            else:
                errors += 1

    actual_duration = time.monotonic() - started
    p50 = percentile(latencies, 0.50)
    p95 = percentile(latencies, 0.95)
    mx = max(latencies) if latencies else 0.0
    return LoadResult(
        guards=guards,
        target_rps=target_rps,
        duration_seconds=actual_duration,
        total_requests=len(latencies),
        succeeded=succeeded,
        rate_limited=rate_limited,
        errors=errors,
        p50_seconds=p50,
        p95_seconds=p95,
        max_seconds=mx,
        slo_p95_passed=(errors == 0 and succeeded > 0 and p95 <= QR_RESOLVE_P95_SLO_SECONDS),
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--guards", type=int, default=20)
    parser.add_argument("--rps", type=float, default=5.0)
    parser.add_argument("--duration", type=float, default=900.0)
    parser.add_argument("--output", type=Path, default=Path("work/at08-load-report.json"))
    args = parser.parse_args()
    print(
        json.dumps(
            {
                "mode": "library_or_pytest",
                "guards": args.guards,
                "target_rps": args.rps,
                "duration_seconds": args.duration,
                "slo_p95_seconds": QR_RESOLVE_P95_SLO_SECONDS,
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
