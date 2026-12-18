"""Deterministic Markdown, CSV, and JSON formatters for empirical benchmark reports."""

from __future__ import annotations

import csv
import io
from typing import Literal

from backend.app.schemas.telemetry import EmpiricalBenchmarkReport

ExportFormat = Literal["md", "csv", "json"]

CSV_FIELDNAMES: tuple[str, ...] = (
    "measurement_source",
    "num_streams",
    "duration_sec",
    "model_precision",
    "execution_provider",
    "frames_processed",
    "alert_events",
    "achieved_total_fps",
    "achieved_per_stream_fps",
    "decode_ms",
    "preprocess_ms",
    "infer_ms",
    "fusion_ms",
    "total_ms",
    "p95_total_latency_ms",
    "raw_video_bps",
    "encoded_h264_est_bps",
    "raw_audio_bps",
    "filtered_edge_bps",
    "reduction_pct",
    "h264_reduction_pct",
)


def format_report_json(report: EmpiricalBenchmarkReport) -> str:
    """Serialize empirical benchmark report as formatted JSON."""
    return report.model_dump_json(indent=2) + "\n"


def format_report_csv(report: EmpiricalBenchmarkReport) -> str:
    """Serialize empirical benchmark runs as canonical CSV."""
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=list(CSV_FIELDNAMES))
    writer.writeheader()
    for r in sorted(report.runs, key=lambda x: x.num_streams):
        writer.writerow(
            {
                "measurement_source": r.measurement_source,
                "num_streams": r.num_streams,
                "duration_sec": r.duration_sec,
                "model_precision": r.model_precision,
                "execution_provider": r.execution_provider,
                "frames_processed": r.frames_processed,
                "alert_events": r.alert_events,
                "achieved_total_fps": r.achieved_total_fps,
                "achieved_per_stream_fps": r.achieved_per_stream_fps,
                "decode_ms": r.mean_latency_ms.decode_ms,
                "preprocess_ms": r.mean_latency_ms.preprocess_ms,
                "infer_ms": r.mean_latency_ms.infer_ms,
                "fusion_ms": r.mean_latency_ms.fusion_ms,
                "total_ms": round(r.mean_latency_ms.total_ms, 3),
                "p95_total_latency_ms": r.p95_total_latency_ms,
                "raw_video_bps": r.bandwidth.raw_video_bps,
                "encoded_h264_est_bps": r.bandwidth.encoded_h264_est_bps,
                "raw_audio_bps": r.bandwidth.raw_audio_bps,
                "filtered_edge_bps": r.bandwidth.filtered_edge_bps,
                "reduction_pct": r.bandwidth.reduction_pct,
                "h264_reduction_pct": r.bandwidth.h264_reduction_pct,
            }
        )
    return buf.getvalue()


def format_report_markdown(report: EmpiricalBenchmarkReport) -> str:
    """Render an engineering-grade Markdown summary of empirical local benchmark runs."""
    runs = sorted(report.runs, key=lambda x: x.num_streams)
    lines = [
        "# EdgeSense-Bench — Empirical Local Benchmark Report",
        "",
        f"- **Measurement Source:** `{report.measurement_source}` (measured local wall-clock & byte telemetry)",
        f"- **Created (UTC):** `{report.created_at_utc}`",
        f"- **Execution Provider:** `{report.execution_provider}`",
        f"- **Host CPU:** `{report.host_cpu}`",
        "",
        "| Streams | Dur (s) | Frames | Total FPS | FPS/Str | Decode (ms) | Pre (ms) | Infer (ms) | Fusion (ms) | Mean (ms) | P95 (ms) | Alerts | Edge (kbps) | Raw Red. (%) | H.264 Red. (%) |",
        "|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in runs:
        lat = r.mean_latency_ms
        bw = r.bandwidth
        lines.append(
            f"| {r.num_streams} "
            f"| {r.duration_sec:.2f} "
            f"| {r.frames_processed} "
            f"| {r.achieved_total_fps:.2f} "
            f"| {r.achieved_per_stream_fps:.2f} "
            f"| {lat.decode_ms:.2f} "
            f"| {lat.preprocess_ms:.2f} "
            f"| {lat.infer_ms:.2f} "
            f"| {lat.fusion_ms:.2f} "
            f"| {lat.total_ms:.2f} "
            f"| {r.p95_total_latency_ms:.2f} "
            f"| {r.alert_events} "
            f"| {bw.filtered_edge_bps / 1000.0:.1f} "
            f"| {bw.reduction_pct:.3f}% "
            f"| {bw.h264_reduction_pct:.2f}% |"
        )

    lines.extend(
        [
            "",
            "## Bandwidth Accounting Assumptions",
            "- **Raw baseline:** Uncompressed 640x640x3 RGB @ 30 FPS + 16 kHz 16-bit mono PCM audio per stream.",
            "- **H.264 baseline:** Estimated 1.5 Mbps H.264 video + 256 kbps raw PCM audio per stream.",
            "- **Filtered edge:** Actual UTF-8 ROS2-compatible JSON payload bytes + ALERT-only JPEG keyframe bytes measured over the run window.",
            "",
        ]
    )
    return "\n".join(lines)


def serialize_benchmark_export(
    report: EmpiricalBenchmarkReport, fmt: ExportFormat
) -> tuple[str, str, str]:
    """Return (content, media_type, filename) for the requested export format."""
    if fmt == "json":
        return (
            format_report_json(report),
            "application/json",
            "edgesense_benchmark_report.json",
        )
    if fmt == "csv":
        return (
            format_report_csv(report),
            "text/csv; charset=utf-8",
            "edgesense_benchmark_report.csv",
        )
    return (
        format_report_markdown(report),
        "text/markdown; charset=utf-8",
        "edgesense_benchmark_report.md",
    )
