"""Lightweight audio anomaly detectors (Mode A DSP + Mode B Autoencoder interface)."""

from __future__ import annotations

import math
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

import numpy as np

from backend.app.schemas.telemetry import AudioMetrics

AudioMode = Literal["dsp", "autoencoder"]


@dataclass(frozen=True)
class AudioDetectionResult:
    """Output of a single audio chunk analysis."""

    is_anomaly: bool
    metrics: AudioMetrics
    triggers: list[str]
    process_ms: float


class AudioAnomalyDetector(Protocol):
    """Common interface for Mode A (DSP) and Mode B (Autoencoder ONNX) detectors."""

    mode: AudioMode

    def analyze(
        self, samples_f32: np.ndarray, sample_rate: int = 16_000
    ) -> AudioDetectionResult:
        """Analyze one mono float32 PCM chunk."""

    def reset(self) -> None:
        """Reset adaptive baseline state."""


class DspAudioAnomalyDetector:
    """Mode A (default, zero-training): RMS, spectral flux, ZCR + adaptive Z-score."""

    mode: AudioMode = "dsp"

    def __init__(
        self,
        window_size: int = 50,
        warmup_chunks: int = 3,
        z_threshold: float = 3.0,
        warmup_rms_db_threshold: float = -20.0,
    ) -> None:
        self.window_size = window_size
        self.warmup_chunks = warmup_chunks
        self.z_threshold = z_threshold
        self.warmup_rms_db_threshold = warmup_rms_db_threshold
        self._rms_history: deque[float] = deque(maxlen=window_size)
        self._flux_history: deque[float] = deque(maxlen=window_size)
        self._zcr_history: deque[float] = deque(maxlen=window_size)
        self._prev_spectrum: np.ndarray | None = None

    def reset(self) -> None:
        self._rms_history.clear()
        self._flux_history.clear()
        self._zcr_history.clear()
        self._prev_spectrum = None

    def analyze(
        self, samples_f32: np.ndarray, sample_rate: int = 16_000
    ) -> AudioDetectionResult:
        del sample_rate  # Kept in interface for Mode B parity.
        t0 = time.perf_counter_ns()
        x = np.asarray(samples_f32, dtype=np.float32)
        if x.size == 0:
            raise ValueError("Audio chunk must contain at least one sample.")

        rms = float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))
        rms_db = 20.0 * math.log10(rms + 1e-9)

        # Zero-crossing rate in [0, 1]
        if x.size > 1:
            signs = x >= 0.0
            zcr = float(np.mean(signs[1:] != signs[:-1]))
        else:
            zcr = 0.0

        # Half-wave rectified spectral flux on Hann-windowed magnitude spectrum
        window = np.hanning(x.size).astype(np.float32)
        spectrum = np.abs(np.fft.rfft(x * window)).astype(np.float64) / float(x.size)
        if self._prev_spectrum is not None and self._prev_spectrum.shape == spectrum.shape:
            diff = np.maximum(spectrum - self._prev_spectrum, 0.0)
            spectral_flux = float(np.sqrt(np.sum(diff * diff)))
        else:
            spectral_flux = 0.0
        self._prev_spectrum = spectrum

        if len(self._rms_history) < self.warmup_chunks:
            is_anomaly = rms_db > self.warmup_rms_db_threshold
            anomaly_score = max(0.0, (rms_db - self.warmup_rms_db_threshold) / 5.0 + 3.0) if is_anomaly else 0.0
        else:
            rms_arr = np.asarray(self._rms_history, dtype=np.float64)
            flux_arr = np.asarray(self._flux_history, dtype=np.float64)
            zcr_arr = np.asarray(self._zcr_history, dtype=np.float64)

            z_rms = max(0.0, (rms_db - float(rms_arr.mean())) / max(float(rms_arr.std()), 1.5))
            z_flux = max(0.0, (spectral_flux - float(flux_arr.mean())) / max(float(flux_arr.std()), 1e-3))
            z_zcr = max(0.0, (zcr - float(zcr_arr.mean())) / max(float(zcr_arr.std()), 0.02))

            anomaly_score = 0.50 * z_rms + 0.35 * z_flux + 0.15 * z_zcr
            is_anomaly = anomaly_score >= self.z_threshold

        # Only update adaptive baseline with normal background chunks
        if not is_anomaly:
            self._rms_history.append(rms_db)
            self._flux_history.append(spectral_flux)
            self._zcr_history.append(zcr)

        metrics = AudioMetrics(
            rms_db=round(rms_db, 3),
            spectral_flux=round(spectral_flux, 6),
            zcr=round(zcr, 4),
            anomaly_score=round(anomaly_score, 4),
        )
        triggers = ["audio_spectral_spike"] if is_anomaly else []
        process_ms = (time.perf_counter_ns() - t0) / 1e6
        return AudioDetectionResult(
            is_anomaly=is_anomaly,
            metrics=metrics,
            triggers=triggers,
            process_ms=process_ms,
        )


class TinyAudioAutoencoderDetector:
    """Mode B stub/interface: Tiny Conv Autoencoder ONNX reconstruction-error detector."""

    mode: AudioMode = "autoencoder"

    def __init__(
        self,
        model_path: str | Path | None = None,
        recon_threshold: float = 0.05,
    ) -> None:
        self.model_path = Path(model_path) if model_path is not None else None
        self.recon_threshold = recon_threshold
        self._session = None

    def reset(self) -> None:
        return None

    def _ensure_session(self) -> None:
        if self._session is not None:
            return
        if self.model_path is None or not self.model_path.exists():
            raise NotImplementedError(
                "Mode B Tiny Conv Autoencoder ONNX model is not configured. "
                "Provide a valid ONNX model_path or use mode='dsp'."
            )
        import onnxruntime as ort

        self._session = ort.InferenceSession(
            str(self.model_path), providers=["CPUExecutionProvider"]
        )

    def analyze(
        self, samples_f32: np.ndarray, sample_rate: int = 16_000
    ) -> AudioDetectionResult:
        del sample_rate
        t0 = time.perf_counter_ns()
        self._ensure_session()
        assert self._session is not None

        x = np.asarray(samples_f32, dtype=np.float32)
        rms = float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))
        rms_db = 20.0 * math.log10(rms + 1e-9)

        input_name = self._session.get_inputs()[0].name
        inp = x.reshape(1, 1, -1)
        recon = self._session.run(None, {input_name: inp})[0]
        mse = float(np.mean(np.square(inp - recon)))
        is_anomaly = mse >= self.recon_threshold

        metrics = AudioMetrics(
            rms_db=round(rms_db, 3),
            spectral_flux=0.0,
            zcr=0.0,
            anomaly_score=round(mse / max(self.recon_threshold, 1e-9), 4),
        )
        process_ms = (time.perf_counter_ns() - t0) / 1e6
        return AudioDetectionResult(
            is_anomaly=is_anomaly,
            metrics=metrics,
            triggers=["audio_autoencoder_anomaly"] if is_anomaly else [],
            process_ms=process_ms,
        )


def create_audio_detector(
    mode: AudioMode = "dsp",
    model_path: str | Path | None = None,
) -> AudioAnomalyDetector:
    """Factory to instantiate Mode A (DSP) or Mode B (Autoencoder ONNX)."""
    if mode == "dsp":
        return DspAudioAnomalyDetector()
    if mode == "autoencoder":
        return TinyAudioAutoencoderDetector(model_path=model_path)
    raise ValueError(f"Unsupported audio detector mode: {mode}")
