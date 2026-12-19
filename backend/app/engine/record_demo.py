"""Record real empirical RTX 3050 sessions (1-4 cameras) into static replay files for Vercel Demo Mode.

Strictly captures real wall-clock telemetry, preview JPEGs, and incident snapshots
from LiveBenchManager (never synthesizes or fabricates numbers).
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

from backend.app.api.bench_manager import LiveBenchManager
from backend.app.engine.export_yolo import REPO_ROOT
from backend.app.schemas.api import BenchInjectFaultRequest, BenchStartRequest

DEMO_DIR = REPO_ROOT / "frontend" / "public" / "demo"
INCIDENTS_DIR = DEMO_DIR / "incidents"


async def _record_one(
    manager: LiveBenchManager,
    num_streams: int,
    duration_sec: float,
) -> tuple[dict[str, object], list[dict[str, object]]]:
    loop = asyncio.get_running_loop()
    sub = manager.subscribe(loop)

    events: list[dict[str, object]] = []
    markers: dict[str, int] = {"clear": 0}

    cfg = BenchStartRequest(
        num_streams=num_streams,
        precision="fp16",
        audio_mode="dsp",
        include_preview=True,
        preview_max_fps=1.8,
        preview_max_width=320,
    )

    print(f"Starting real {num_streams}-camera FP16 recording ({duration_sec:.0f}s)...")
    manager.start(cfg)

    t0: float | None = None
    deadline = time.perf_counter() + 30.0
    while t0 is None and time.perf_counter() < deadline:
        try:
            msg = await asyncio.wait_for(sub.queue.get(), timeout=1.0)
        except asyncio.TimeoutError:
            continue
        if (
            msg.get("type") == "telemetry"
            and msg.get("running")
            and int(msg.get("num_streams", 0)) == num_streams
            and int(msg.get("frames_processed", 0)) > 0
        ):
            t0 = time.perf_counter()
            events.append({"t_ms": 0, "msg": msg})

    if t0 is None:
        manager.unsubscribe(sub)
        manager.stop()
        raise RuntimeError(f"Timed out waiting for {num_streams}-camera telemetry.")

    cam_a = "cam_01"
    cam_b = f"cam_0{min(2, num_streams)}"
    cam_c = f"cam_0{min(3, num_streams)}"
    schedule: list[tuple[float, str, str, float]] = [
        (1.8, cam_a, "visual_obstacle", 1.8),
        (4.4, cam_b, "motor_vibration", 1.8),
        (7.0, cam_c, "occlusion", 1.8),
        (9.2, cam_c, "clear", 1.0),
    ]
    next_sched = 0
    seen_incidents: dict[str, dict[str, object]] = {}

    try:
        while True:
            elapsed = time.perf_counter() - t0
            if elapsed >= duration_sec:
                break

            while next_sched < len(schedule) and elapsed >= schedule[next_sched][0]:
                _, stream_id, fault_type, fault_dur = schedule[next_sched]
                try:
                    manager.inject_fault(
                        BenchInjectFaultRequest(
                            stream_id=stream_id,
                            fault_type=fault_type,  # type: ignore[arg-type]
                            duration_sec=fault_dur,
                        )
                    )
                    markers[fault_type] = int(elapsed * 1000)
                except Exception as exc:
                    print(f"  [{num_streams}c {elapsed:4.1f}s] Inject warning ({fault_type}): {exc}")
                next_sched += 1

            try:
                msg = await asyncio.wait_for(sub.queue.get(), timeout=0.1)
            except asyncio.TimeoutError:
                continue

            t_ms = int((time.perf_counter() - t0) * 1000)
            if msg.get("type") == "incident":
                inc = dict(msg.get("incident", {}))  # type: ignore[arg-type]
                inc_id = str(inc.get("incident_id", ""))
                if inc_id:
                    jpg = manager.get_incident_snapshot(inc_id)
                    if jpg:
                        (INCIDENTS_DIR / f"{inc_id}.jpg").write_bytes(jpg)
                    inc["snapshot_url"] = f"/demo/incidents/{inc_id}.jpg"
                    seen_incidents[inc_id] = inc
                    msg = {**msg, "incident": inc}
            events.append({"t_ms": t_ms, "msg": msg})
    finally:
        manager.unsubscribe(sub)
        manager.stop()

    health = manager.health().model_dump()
    payload = {
        "recorded_device": health["device_name"],
        "execution_provider": health["execution_provider"],
        "num_streams": num_streams,
        "duration_ms": int(duration_sec * 1000),
        "markers_ms": markers,
        "incidents": list(seen_incidents.values()),
        "events": events,
    }
    return payload, list(seen_incidents.values())


async def _record_all() -> None:
    DEMO_DIR.mkdir(parents=True, exist_ok=True)
    INCIDENTS_DIR.mkdir(parents=True, exist_ok=True)

    for old_jpg in INCIDENTS_DIR.glob("*.jpg"):
        old_jpg.unlink()
    old_single = DEMO_DIR / "replay.json"
    if old_single.exists():
        old_single.unlink()

    manager = LiveBenchManager()

    for n in (1, 2, 3, 4):
        payload, incs = await _record_one(manager, num_streams=n, duration_sec=10.5)
        out_path = DEMO_DIR / f"replay_{n}.json"
        out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        print(
            f"  Saved replay_{n}.json ({len(payload['events'])} events, "
            f"{len(incs)} incidents, {out_path.stat().st_size / 1024.0:.1f} KB)"
        )

    health_data = manager.health().model_dump()
    health_data["bench_running"] = True
    health_data["active_num_streams"] = 1

    (DEMO_DIR / "health.json").write_text(
        json.dumps(health_data, separators=(",", ":")), encoding="utf-8"
    )
    (DEMO_DIR / "results.json").write_text(
        json.dumps(manager.get_results().model_dump(), separators=(",", ":")),
        encoding="utf-8",
    )

    total_kb = sum(p.stat().st_size for p in DEMO_DIR.rglob("*") if p.is_file()) / 1024.0
    print(f"Done! Total demo bundle size: {total_kb:.1f} KB")


def main() -> None:
    asyncio.run(_record_all())


if __name__ == "__main__":
    main()
