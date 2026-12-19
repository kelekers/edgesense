"""Record a real empirical RTX 3050 session into static replay files for Vercel Demo Mode.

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


async def _record_session() -> None:
    DEMO_DIR.mkdir(parents=True, exist_ok=True)
    INCIDENTS_DIR.mkdir(parents=True, exist_ok=True)

    # Clean old incident snapshots
    for old_jpg in INCIDENTS_DIR.glob("*.jpg"):
        old_jpg.unlink()

    manager = LiveBenchManager()
    loop = asyncio.get_running_loop()
    sub = manager.subscribe(loop)

    events: list[dict[str, object]] = []
    markers: dict[str, int] = {"clear": 0}

    cfg = BenchStartRequest(
        num_streams=4,
        precision="fp16",
        audio_mode="dsp",
        include_preview=True,
        preview_max_fps=2.0,
        preview_max_width=320,
    )

    print("Starting real 4-stream FP16 empirical recording...")
    manager.start(cfg)

    # Wait for first real running telemetry frame (after CUDA warmup)
    t0: float | None = None
    deadline = time.perf_counter() + 30.0
    while t0 is None and time.perf_counter() < deadline:
        try:
            msg = await asyncio.wait_for(sub.queue.get(), timeout=1.0)
        except asyncio.TimeoutError:
            continue
        if msg.get("type") == "telemetry" and msg.get("running") and int(msg.get("frames_processed", 0)) > 0:
            t0 = time.perf_counter()
            events.append({"t_ms": 0, "msg": msg})

    if t0 is None:
        manager.stop()
        raise RuntimeError("Timed out waiting for empirical telemetry frames.")

    print("Warmup complete; recording 15.0s multi-zone timeline...")

    schedule: list[tuple[float, str, str, float]] = [
        (2.5, "cam_01", "visual_obstacle", 2.2),
        (6.0, "cam_02", "motor_vibration", 2.2),
        (9.5, "cam_03", "occlusion", 2.4),
        (13.0, "cam_03", "clear", 1.0),
    ]
    next_sched = 0
    duration_sec = 15.0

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
                    print(f"  [{elapsed:5.2f}s] Injected {fault_type} on {stream_id}")
                except Exception as exc:
                    print(f"  [{elapsed:5.2f}s] Inject warning ({fault_type}): {exc}")
                next_sched += 1

            try:
                msg = await asyncio.wait_for(sub.queue.get(), timeout=0.1)
            except asyncio.TimeoutError:
                continue

            t_ms = int((time.perf_counter() - t0) * 1000)
            msg_type = msg.get("type")
            if msg_type == "incident":
                inc = dict(msg.get("incident", {}))  # type: ignore[arg-type]
                inc_id = str(inc.get("incident_id", ""))
                if inc_id:
                    jpg = manager.get_incident_snapshot(inc_id)
                    if jpg:
                        (INCIDENTS_DIR / f"{inc_id}.jpg").write_bytes(jpg)
                    inc["snapshot_url"] = f"/demo/incidents/{inc_id}.jpg"
                    msg = {**msg, "incident": inc}
            events.append({"t_ms": t_ms, "msg": msg})
    finally:
        health = manager.health()
        results = manager.get_results()
        incidents = manager.list_incidents()
        manager.unsubscribe(sub)
        manager.stop()

    # Rewrite incident snapshot URLs to static /demo/incidents/*.jpg
    static_incidents = []
    for inc in incidents.incidents:
        data = inc.model_dump()
        inc_id = data["incident_id"]
        jpg = manager.get_incident_snapshot(inc_id)
        if jpg and not (INCIDENTS_DIR / f"{inc_id}.jpg").exists():
            (INCIDENTS_DIR / f"{inc_id}.jpg").write_bytes(jpg)
        data["snapshot_url"] = f"/demo/incidents/{inc_id}.jpg"
        static_incidents.append(data)

    health_data = health.model_dump()
    health_data["bench_running"] = True
    health_data["active_num_streams"] = 4

    (DEMO_DIR / "health.json").write_text(
        json.dumps(health_data, separators=(",", ":")), encoding="utf-8"
    )
    (DEMO_DIR / "results.json").write_text(
        json.dumps(results.model_dump(), separators=(",", ":")), encoding="utf-8"
    )
    replay_payload = {
        "recorded_device": health_data["device_name"],
        "execution_provider": health_data["execution_provider"],
        "num_streams": 4,
        "duration_ms": int(duration_sec * 1000),
        "markers_ms": markers,
        "incidents": static_incidents,
        "events": events,
    }
    replay_path = DEMO_DIR / "replay.json"
    replay_path.write_text(
        json.dumps(replay_payload, separators=(",", ":")), encoding="utf-8"
    )

    total_kb = sum(p.stat().st_size for p in DEMO_DIR.rglob("*") if p.is_file()) / 1024.0
    print(
        f"Saved demo bundle to {DEMO_DIR} "
        f"({len(events)} events, {len(static_incidents)} incidents, {total_kb:.1f} KB total)"
    )


def main() -> None:
    asyncio.run(_record_session())


if __name__ == "__main__":
    main()
