"""Deterministic multi-stream synthetic video + audio testbed (1-4 streams)."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass

import cv2
import numpy as np

FRAME_WIDTH = 640
FRAME_HEIGHT = 640
SOURCE_FPS = 30.0
AUDIO_SAMPLE_RATE = 16_000
AUDIO_BIT_DEPTH = 16
AUDIO_CHANNELS = 1
CYCLE_SEC = 3.0
SAFETY_ZONE_XYXY: tuple[int, int, int, int] = (160, 160, 480, 480)


@dataclass(frozen=True)
class EncodedVideoFrame:
    """Encoded synthetic video frame ready for real OpenCV decoding."""

    stream_id: str
    frame_index: int
    sim_time_sec: float
    width: int
    height: int
    source_fps: float
    jpeg_bytes: bytes
    ground_truth_visual_anomaly: bool


@dataclass(frozen=True)
class AudioChunk:
    """Deterministic 16kHz PCM mono audio chunk."""

    stream_id: str
    sim_time_sec: float
    sample_rate: int
    bit_depth: int
    channels: int
    samples_f32: np.ndarray
    pcm_int16_bytes: bytes
    ground_truth_audio_anomaly: bool


def detect_roi_hazard_intrusion(
    frame_bgr: np.ndarray,
    roi_xyxy: tuple[int, int, int, int] = SAFETY_ZONE_XYXY,
    min_occupancy: float = 0.02,
) -> tuple[bool, float, tuple[float, float, float, float] | None]:
    """Measure real pixel occupancy of high-contrast hazard color inside safety ROI."""
    x1, y1, x2, y2 = roi_xyxy
    roi = frame_bgr[y1:y2, x1:x2]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    # High-saturation red/orange hazard band
    mask_low = cv2.inRange(hsv, np.array([0, 150, 140]), np.array([15, 255, 255]))
    mask_high = cv2.inRange(hsv, np.array([165, 150, 140]), np.array([180, 255, 255]))
    mask = cv2.bitwise_or(mask_low, mask_high)

    occupancy = float(np.count_nonzero(mask)) / float(mask.size)
    if occupancy < min_occupancy:
        return False, occupancy, None

    ys, xs = np.nonzero(mask)
    bbox = (
        float(x1 + int(xs.min())),
        float(y1 + int(ys.min())),
        float(x1 + int(xs.max())),
        float(y1 + int(ys.max())),
    )
    return True, occupancy, bbox


class SyntheticStream:
    """Single deterministic synthetic camera + microphone stream."""

    def __init__(
        self,
        stream_index: int,
        seed: int = 42,
        cycle_slots: int = 30,
        jpeg_quality: int = 85,
    ) -> None:
        self.stream_index = stream_index
        self.stream_id = f"cam_{stream_index + 1:02d}"
        self.seed = seed + stream_index * 1009
        self.cycle_slots = cycle_slots
        self.phase_offset_sec = 0.15 * stream_index
        self._jpeg_ring: list[tuple[bytes, bool]] = []
        self._build_video_ring(jpeg_quality=jpeg_quality)

    def _cycle_time(self, sim_time_sec: float) -> float:
        return (sim_time_sec + self.phase_offset_sec) % CYCLE_SEC

    def is_visual_anomaly_scheduled(self, sim_time_sec: float) -> bool:
        ct = self._cycle_time(sim_time_sec)
        return 1.2 <= ct < 1.8

    def is_audio_anomaly_scheduled(self, sim_time_sec: float) -> bool:
        ct = self._cycle_time(sim_time_sec)
        return 0.7 <= ct < 1.1

    def _render_frame(self, slot_idx: int) -> tuple[np.ndarray, bool]:
        slot_time = (slot_idx / self.cycle_slots) * CYCLE_SEC
        # Render relative to raw cycle time (phase offset applied at lookup)
        has_hazard = 1.2 <= slot_time < 1.8

        rng = np.random.default_rng(self.seed + slot_idx * 31)
        frame = np.full((FRAME_HEIGHT, FRAME_WIDTH, 3), (236, 232, 228), dtype=np.uint8)

        # Deterministic subtle sensor noise
        noise = rng.integers(-6, 7, size=(FRAME_HEIGHT, FRAME_WIDTH, 3), dtype=np.int16)
        frame = np.clip(frame.astype(np.int16) + noise, 0, 255).astype(np.uint8)

        # Industrial workcell grid lines
        for coord in range(0, FRAME_WIDTH, 64):
            cv2.line(frame, (coord, 0), (coord, FRAME_HEIGHT), (210, 206, 200), 1)
            cv2.line(frame, (0, coord), (FRAME_WIDTH, coord), (210, 206, 200), 1)

        # Workcell safety zone perimeter
        sx1, sy1, sx2, sy2 = SAFETY_ZONE_XYXY
        cv2.rectangle(frame, (sx1, sy1), (sx2, sy2), (160, 120, 40), 2)

        # Benign moving conveyor part outside safety zone
        part_x = 40 + int((slot_idx / self.cycle_slots) * 520)
        cv2.rectangle(frame, (part_x, 60), (part_x + 48, 108), (110, 125, 135), -1)

        if has_hazard:
            progress = (slot_time - 1.2) / 0.6
            hx = int(200 + progress * 110)
            hy = int(220 + 25 * math.sin(progress * math.pi))
            cv2.rectangle(frame, (hx, hy), (hx + 120, hy + 120), (18, 42, 240), -1)
            for offset in range(0, 120, 24):
                cv2.line(
                    frame,
                    (hx + offset, hy),
                    (hx, hy + offset),
                    (20, 200, 245),
                    4,
                )
            cv2.rectangle(frame, (hx, hy), (hx + 120, hy + 120), (15, 15, 15), 2)

        cv2.putText(
            frame,
            f"{self.stream_id} | t={slot_time:.2f}s",
            (16, 30),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.65,
            (35, 45, 60),
            2,
            cv2.LINE_AA,
        )
        return frame, has_hazard

    def _build_video_ring(self, jpeg_quality: int) -> None:
        encode_params = [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_quality]
        for slot in range(self.cycle_slots):
            frame, has_hazard = self._render_frame(slot)
            ok, buf = cv2.imencode(".jpg", frame, encode_params)
            if not ok:
                raise RuntimeError(f"Failed to encode synthetic JPEG slot {slot}")
            self._jpeg_ring.append((buf.tobytes(), has_hazard))

    def get_encoded_video_frame(
        self, sim_time_sec: float, frame_index: int
    ) -> EncodedVideoFrame:
        ct = self._cycle_time(sim_time_sec)
        slot = int((ct / CYCLE_SEC) * self.cycle_slots) % self.cycle_slots
        jpeg_bytes, has_hazard = self._jpeg_ring[slot]
        return EncodedVideoFrame(
            stream_id=self.stream_id,
            frame_index=frame_index,
            sim_time_sec=sim_time_sec,
            width=FRAME_WIDTH,
            height=FRAME_HEIGHT,
            source_fps=SOURCE_FPS,
            jpeg_bytes=jpeg_bytes,
            ground_truth_visual_anomaly=has_hazard,
        )

    def get_audio_chunk(
        self, sim_time_sec: float, duration_sec: float = 0.1
    ) -> AudioChunk:
        n_samples = max(1, int(round(AUDIO_SAMPLE_RATE * duration_sec)))
        chunk_idx = int(round(sim_time_sec / max(duration_sec, 1e-6)))
        rng = np.random.default_rng(self.seed + chunk_idx * 97 + 7)

        t = sim_time_sec + np.arange(n_samples, dtype=np.float64) / AUDIO_SAMPLE_RATE
        # Quiet ambient industrial motor hum (120Hz + 240Hz) + low noise floor
        signal = (
            0.012 * np.sin(2.0 * np.pi * 120.0 * t)
            + 0.006 * np.sin(2.0 * np.pi * 240.0 * t)
            + rng.normal(0.0, 0.004, size=n_samples)
        )

        anomaly = self.is_audio_anomaly_scheduled(sim_time_sec)
        if anomaly:
            # High-frequency metallic impact / spectral spike burst
            burst = (
                0.28 * np.sin(2.0 * np.pi * 2850.0 * t)
                + 0.18 * np.sin(2.0 * np.pi * 4600.0 * t)
                + rng.normal(0.0, 0.12, size=n_samples)
            )
            signal = signal + burst

        samples_f32 = np.clip(signal, -1.0, 1.0).astype(np.float32)
        pcm_int16 = (samples_f32 * 32767.0).astype(np.int16)
        return AudioChunk(
            stream_id=self.stream_id,
            sim_time_sec=sim_time_sec,
            sample_rate=AUDIO_SAMPLE_RATE,
            bit_depth=AUDIO_BIT_DEPTH,
            channels=AUDIO_CHANNELS,
            samples_f32=samples_f32,
            pcm_int16_bytes=pcm_int16.tobytes(),
            ground_truth_audio_anomaly=anomaly,
        )


def decode_video_frame(encoded: EncodedVideoFrame) -> tuple[np.ndarray, float]:
    """Decode JPEG bytes into a 640x640 BGR uint8 frame with real wall-clock timing."""
    t0 = time.perf_counter_ns()
    buf = np.frombuffer(encoded.jpeg_bytes, dtype=np.uint8)
    frame_bgr = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    decode_ms = (time.perf_counter_ns() - t0) / 1e6
    if frame_bgr is None:
        raise RuntimeError(f"OpenCV failed to decode frame for {encoded.stream_id}")
    return frame_bgr, decode_ms


class SyntheticMultiStreamTestbed:
    """Manages 1-4 concurrent deterministic synthetic video+audio streams."""

    def __init__(self, num_streams: int = 1, seed: int = 42) -> None:
        if not 1 <= num_streams <= 4:
            raise ValueError(f"num_streams must be between 1 and 4, got {num_streams}")
        self.num_streams = num_streams
        self.seed = seed
        self.streams: list[SyntheticStream] = [
            SyntheticStream(stream_index=i, seed=seed) for i in range(num_streams)
        ]

    def stream_ids(self) -> list[str]:
        return [s.stream_id for s in self.streams]
