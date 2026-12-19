"""Cross-modal sensor fusion state machine with sharpness-based trust, in-RAM PII redaction, and uncertainty escalation."""

from __future__ import annotations

import math
import time
from collections import deque
from dataclasses import dataclass, field

import cv2
import numpy as np

from backend.app.engine.audio_detector import AudioDetectionResult
from backend.app.schemas.telemetry import (
    ActionCode,
    DetectionItem,
    EscalationGate,
    FusionState,
    SemanticEventPayload,
    SensorTrust,
)

# Default central workcell safety ROI bounds (640x640 frame coordinates)
_DEFAULT_OPTICAL_ROI_XYXY: tuple[int, int, int, int] = (160, 160, 480, 480)


def measure_frame_optical_quality(frame_bgr: np.ndarray) -> tuple[float, float]:
    """Compute lightweight Laplacian focus variance and contrast std on the workcell ROI (~0.3 ms)."""
    h, w = frame_bgr.shape[:2]
    x1, y1, x2, y2 = _DEFAULT_OPTICAL_ROI_XYXY
    if h >= y2 and w >= x2:
        roi = frame_bgr[y1:y2:2, x1:x2:2]
    else:
        cy1, cy2 = max(0, h // 4), max(1, (3 * h) // 4)
        cx1, cx2 = max(0, w // 4), max(1, (3 * w) // 4)
        roi = frame_bgr[cy1:cy2, cx1:cx2]

    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY) if roi.ndim == 3 else roi
    lap = cv2.Laplacian(gray, cv2.CV_32F)
    _, lap_std = cv2.meanStdDev(lap)
    _, gray_std = cv2.meanStdDev(gray)
    lap_var = float(lap_std[0, 0] ** 2)
    contrast_std = float(gray_std[0, 0])
    return lap_var, contrast_std


def redact_pii_in_ram(
    frame_bgr: np.ndarray,
    detections: list[DetectionItem],
) -> np.ndarray:
    """Apply real in-RAM Gaussian blur over any detected 'person' bbox before JPEG encoding."""
    person_boxes = [d.bbox_xyxy for d in detections if d.label.lower() == "person"]
    if not person_boxes:
        return frame_bgr

    redacted = frame_bgr.copy()
    h, w = redacted.shape[:2]
    for bx1, by1, bx2, by2 in person_boxes:
        x1 = max(0, min(w, int(math.floor(bx1))))
        y1 = max(0, min(h, int(math.floor(by1))))
        x2 = max(0, min(w, int(math.ceil(bx2))))
        y2 = max(0, min(h, int(math.ceil(by2))))
        bw = x2 - x1
        bh = y2 - y1
        if bw < 2 or bh < 2:
            continue
        k = max(31, (min(bw, bh) // 2) | 1)
        k = min(99, k)
        redacted[y1:y2, x1:x2] = cv2.GaussianBlur(redacted[y1:y2, x1:x2], (k, k), 15.0)
    return redacted


@dataclass(frozen=True)
class FusionConfig:
    """Configuration for cross-modal adaptive rate control, trust estimation, and escalation."""

    normal_vision_fps: float = 3.0
    alert_vision_fps: float = 15.0
    alert_burst_sec: float = 0.5
    keyframe_jpeg_quality: int = 75
    keyframe_min_interval_sec: float = 1.0
    hazard_labels: frozenset[str] = field(
        default_factory=lambda: frozenset({"person"})
    )
    occlusion_trust_threshold: float = 0.30
    hazard_conf_threshold: float = 0.45
    min_weighted_detection_conf: float = 0.25
    escalation_uncertainty_threshold: float = 0.35
    min_laplacian_floor: float = 250.0
    min_contrast_floor: float = 18.0
    trust_decay_alpha: float = 0.86
    trust_recover_alpha: float = 0.55


@dataclass(frozen=True)
class FusionOutput:
    """Real emitted ROS2-aligned semantic event and wire byte payloads."""

    event: SemanticEventPayload
    json_bytes: bytes
    keyframe_jpeg_bytes: bytes | None
    target_vision_fps: float
    fusion_ms: float
    state_changed: bool


class CrossModalFusionEngine:
    """Per-stream NORMAL/ALERT fusion state machine with algorithmic sensor trust and escalation gating."""

    def __init__(self, stream_id: str, config: FusionConfig | None = None) -> None:
        self.stream_id = stream_id
        self.config = config or FusionConfig()
        self.state: FusionState = "NORMAL"
        self.alert_until_ns: int = 0
        self._last_keyframe_ns: int = 0
        self._prev_escalation_gate: EscalationGate = "LOCAL_ONLY"

        self.vision_trust: float = 0.98
        self.audio_trust: float = 0.96
        self.last_laplacian_var: float = 0.0
        self.last_contrast_std: float = 0.0
        self.last_uncertainty_score: float = 0.0
        self.last_escalation_gate: EscalationGate = "LOCAL_ONLY"

        self._lap_baseline: deque[float] = deque(maxlen=30)
        self._contrast_baseline: deque[float] = deque(maxlen=30)

    @property
    def target_vision_fps(self) -> float:
        return (
            self.config.alert_vision_fps
            if self.state == "ALERT"
            else self.config.normal_vision_fps
        )

    def reset(self) -> None:
        """Reset alert burst latches while preserving learned optical baseline so trust recovers smoothly."""
        self.state = "NORMAL"
        self.alert_until_ns = 0
        self._last_keyframe_ns = 0
        self._prev_escalation_gate = "LOCAL_ONLY"

    def _update_vision_trust(self, frame_bgr: np.ndarray) -> float:
        lap_var, contrast_std = measure_frame_optical_quality(frame_bgr)
        self.last_laplacian_var = lap_var
        self.last_contrast_std = contrast_std

        if self._lap_baseline:
            lap_ref = max(float(np.median(self._lap_baseline)), self.config.min_laplacian_floor)
            contrast_ref = max(
                float(np.median(self._contrast_baseline)), self.config.min_contrast_floor
            )
        else:
            lap_ref = self.config.min_laplacian_floor
            contrast_ref = self.config.min_contrast_floor

        sharpness_norm = min(1.0, lap_var / max(lap_ref * 0.65, self.config.min_laplacian_floor))
        contrast_norm = min(1.0, contrast_std / max(contrast_ref * 0.75, self.config.min_contrast_floor))
        raw_quality = sharpness_norm * (0.70 + 0.30 * contrast_norm)

        # Update rolling normal baseline only with optically healthy frames
        if lap_var >= max(self.config.min_laplacian_floor, lap_ref * 0.40) and contrast_std >= (
            self.config.min_contrast_floor * 0.65
        ):
            self._lap_baseline.append(lap_var)
            self._contrast_baseline.append(contrast_std)

        target_trust = max(0.10, min(0.99, 0.12 + 0.87 * raw_quality))
        alpha = (
            self.config.trust_decay_alpha
            if target_trust < self.vision_trust
            else self.config.trust_recover_alpha
        )
        self.vision_trust = max(
            0.0, min(1.0, self.vision_trust + alpha * (target_trust - self.vision_trust))
        )
        return self.vision_trust

    def _update_audio_trust(self, audio_result: AudioDetectionResult) -> float:
        rms_db = audio_result.metrics.rms_db
        flux = audio_result.metrics.spectral_flux
        if not (math.isfinite(rms_db) and math.isfinite(flux)):
            target_trust = 0.10
        elif rms_db < -78.0 or rms_db > -0.5:
            # Dead/disconnected microphone or hard ADC clipping
            target_trust = 0.18
        else:
            headroom_norm = max(0.0, min(1.0, (rms_db + 65.0) / 55.0))
            target_trust = 0.95 + 0.03 * headroom_norm

        self.audio_trust = max(
            0.0, min(1.0, self.audio_trust + 0.50 * (target_trust - self.audio_trust))
        )
        return self.audio_trust

    def _compute_uncertainty(
        self,
        audio_result: AudioDetectionResult,
        raw_detections: list[DetectionItem],
        triggers: list[str],
    ) -> float:
        """Deterministic uncertainty in [0.0, 1.0] from sensor trust, boundary proximity, and modality disagreement."""
        u_trust = 0.70 * (1.0 - self.vision_trust) + 0.30 * (1.0 - self.audio_trust)

        a_score = audio_result.metrics.anomaly_score
        u_audio_margin = (
            max(0.0, 1.0 - abs(a_score - 3.0) / 1.5) * 0.45 if a_score > 1.5 else 0.0
        )

        u_vis_margin = 0.0
        for det in raw_detections:
            weighted_conf = det.conf * self.vision_trust
            margin = max(0.0, 1.0 - abs(weighted_conf - self.config.hazard_conf_threshold) / 0.25) * 0.45
            if margin > u_vis_margin:
                u_vis_margin = margin

        u_margin = max(u_audio_margin, u_vis_margin)
        has_vis_alert = (
            "vision_zone_intrusion" in triggers or "vision_yolo_hazard" in triggers
        )
        has_aud_alert = (
            "audio_spectral_spike" in triggers or "audio_autoencoder_anomaly" in triggers
        )
        u_disagree = 0.25 if (has_vis_alert != has_aud_alert) else 0.0

        base_u = max(u_trust, u_margin)
        combined = base_u + u_disagree * (1.0 - 0.5 * base_u)
        return round(max(0.0, min(1.0, combined)), 3)

    def step(
        self,
        timestamp_ns: int,
        audio_result: AudioDetectionResult,
        detections: list[DetectionItem],
        roi_hazard_detected: bool = False,
        roi_hazard_bbox: tuple[float, float, float, float] | None = None,
        frame_bgr: np.ndarray | None = None,
    ) -> FusionOutput:
        """Advance state machine, emit serialized UTF-8 JSON and optional PII-redacted ALERT JPEG."""
        t0 = time.perf_counter_ns()
        prev_state = self.state

        if frame_bgr is not None:
            self._update_vision_trust(frame_bgr)
        self._update_audio_trust(audio_result)

        vision_occluded = self.vision_trust < self.config.occlusion_trust_threshold
        triggers: list[str] = list(audio_result.triggers)
        if vision_occluded:
            triggers.append("sensor_fault_vision_occlusion")

        emitted_detections: list[DetectionItem] = []
        has_yolo_hazard = False
        for det in detections:
            weighted_conf = round(max(0.0, min(1.0, det.conf * self.vision_trust)), 4)
            if weighted_conf >= self.config.min_weighted_detection_conf:
                emitted_detections.append(det.model_copy(update={"conf": weighted_conf}))
            if (
                not vision_occluded
                and det.label in self.config.hazard_labels
                and weighted_conf >= self.config.hazard_conf_threshold
            ):
                has_yolo_hazard = True

        if has_yolo_hazard:
            triggers.append("vision_yolo_hazard")

        roi_weighted_conf = round(max(0.0, min(1.0, self.vision_trust)), 4)
        if (
            roi_hazard_detected
            and not vision_occluded
            and roi_weighted_conf >= self.config.hazard_conf_threshold
        ):
            triggers.append("vision_zone_intrusion")
            if roi_hazard_bbox is not None:
                emitted_detections.append(
                    DetectionItem(
                        label="hazard_zone_intrusion",
                        conf=roi_weighted_conf,
                        bbox_xyxy=roi_hazard_bbox,
                    )
                )

        burst_ns = int(self.config.alert_burst_sec * 1e9)
        if triggers:
            self.state = "ALERT"
            self.alert_until_ns = max(self.alert_until_ns, timestamp_ns + burst_ns)
        elif self.state == "ALERT" and timestamp_ns < self.alert_until_ns:
            self.state = "ALERT"
        else:
            self.state = "NORMAL"
            self.alert_until_ns = 0

        state_changed = self.state != prev_state
        action_code = self._recommend_action(triggers)
        uncertainty_score = self._compute_uncertainty(audio_result, detections, triggers)
        escalation_gate: EscalationGate = (
            "ESCALATE_SERVER"
            if (
                self.state == "ALERT"
                or vision_occluded
                or uncertainty_score >= self.config.escalation_uncertainty_threshold
            )
            else "LOCAL_ONLY"
        )
        self.last_uncertainty_score = uncertainty_score
        self.last_escalation_gate = escalation_gate

        keyframe_bytes: bytes | None = None
        if escalation_gate == "ESCALATE_SERVER" and frame_bgr is not None:
            min_interval_ns = int(self.config.keyframe_min_interval_sec * 1e9)
            entered_escalation = self._prev_escalation_gate != "ESCALATE_SERVER"
            if entered_escalation or (timestamp_ns - self._last_keyframe_ns) >= min_interval_ns:
                redacted_frame = redact_pii_in_ram(frame_bgr, detections)
                ok, buf = cv2.imencode(
                    ".jpg",
                    redacted_frame,
                    [int(cv2.IMWRITE_JPEG_QUALITY), self.config.keyframe_jpeg_quality],
                )
                if ok:
                    keyframe_bytes = buf.tobytes()
                    self._last_keyframe_ns = timestamp_ns

        self._prev_escalation_gate = escalation_gate

        raw_event = SemanticEventPayload(
            timestamp_ns=timestamp_ns,
            stream_id=self.stream_id,
            fusion_state=self.state,
            triggers=triggers,
            detections=emitted_detections,
            audio_metrics=audio_result.metrics,
            recommended_action_code=action_code,
            privacy_boundary="in_ram_pii_redacted",
            sensor_trust=SensorTrust(
                vision=round(self.vision_trust, 2),
                audio=round(self.audio_trust, 2),
            ),
            uncertainty_score=uncertainty_score,
            escalation_gate=escalation_gate,
        )
        exact_event, json_bytes = raw_event.serialize_exact()
        fusion_ms = (time.perf_counter_ns() - t0) / 1e6

        return FusionOutput(
            event=exact_event,
            json_bytes=json_bytes,
            keyframe_jpeg_bytes=keyframe_bytes,
            target_vision_fps=self.target_vision_fps,
            fusion_ms=fusion_ms,
            state_changed=state_changed,
        )

    def _recommend_action(self, triggers: list[str]) -> ActionCode:
        if self.state == "NORMAL":
            return "CONTINUE"
        if (
            "vision_zone_intrusion" in triggers
            or "vision_yolo_hazard" in triggers
        ):
            return "HOLD_TRAJECTORY"
        return "REDUCE_SPEED"
