"""Explicit bandwidth accounting comparing raw/H.264 streams vs filtered edge output."""

from __future__ import annotations

from backend.app.schemas.telemetry import BandwidthMetrics


class BandwidthTracker:
    """Tracks real serialized JSON + JPEG keyframe bytes against raw & H.264 baselines."""

    def __init__(
        self,
        num_streams: int = 1,
        width: int = 640,
        height: int = 640,
        source_fps: float = 30.0,
        audio_sample_rate: int = 16_000,
        audio_bit_depth: int = 16,
        audio_channels: int = 1,
        h264_est_bps_per_stream: float = 1_500_000.0,
    ) -> None:
        if num_streams < 1:
            raise ValueError("num_streams must be >= 1")
        self.num_streams = num_streams
        self.width = width
        self.height = height
        self.source_fps = source_fps
        self.audio_sample_rate = audio_sample_rate
        self.audio_bit_depth = audio_bit_depth
        self.audio_channels = audio_channels
        self.h264_est_bps_per_stream = h264_est_bps_per_stream
        self.json_bytes_sent = 0
        self.keyframe_bytes_sent = 0

    def record_payload(self, json_bytes: int, keyframe_bytes: int = 0) -> None:
        if json_bytes < 0 or keyframe_bytes < 0:
            raise ValueError("Byte counts must be non-negative")
        self.json_bytes_sent += json_bytes
        self.keyframe_bytes_sent += keyframe_bytes

    def reset(self) -> None:
        self.json_bytes_sent = 0
        self.keyframe_bytes_sent = 0

    @property
    def raw_video_bps(self) -> float:
        return float(self.width * self.height * 3 * self.source_fps * 8 * self.num_streams)

    @property
    def encoded_h264_est_bps(self) -> float:
        return float(self.h264_est_bps_per_stream * self.num_streams)

    @property
    def raw_audio_bps(self) -> float:
        return float(
            self.audio_sample_rate
            * self.audio_bit_depth
            * self.audio_channels
            * self.num_streams
        )

    def compute_metrics(self, window_sec: float) -> BandwidthMetrics:
        if window_sec <= 0.0:
            raise ValueError("window_sec must be > 0")
        total_edge_bytes = self.json_bytes_sent + self.keyframe_bytes_sent
        filtered_edge_bps = (total_edge_bytes * 8.0) / window_sec

        raw_total_bps = self.raw_video_bps + self.raw_audio_bps
        h264_total_bps = self.encoded_h264_est_bps + self.raw_audio_bps

        reduction_pct = (1.0 - filtered_edge_bps / raw_total_bps) * 100.0
        h264_reduction_pct = (1.0 - filtered_edge_bps / h264_total_bps) * 100.0

        return BandwidthMetrics(
            raw_video_bps=round(self.raw_video_bps, 2),
            encoded_h264_est_bps=round(self.encoded_h264_est_bps, 2),
            raw_audio_bps=round(self.raw_audio_bps, 2),
            filtered_edge_bps=round(filtered_edge_bps, 2),
            reduction_pct=round(reduction_pct, 4),
            h264_reduction_pct=round(h264_reduction_pct, 4),
            json_bytes_sent=self.json_bytes_sent,
            keyframe_bytes_sent=self.keyframe_bytes_sent,
            window_sec=round(window_sec, 4),
            h264_est_bps_per_stream=self.h264_est_bps_per_stream,
        )
