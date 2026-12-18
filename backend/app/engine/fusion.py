"""Cross-modal sensor fusion state machine (NORMAL 3 FPS -> ALERT 15 FPS burst)."""

from __future__ import annotations

import time
from dataclasses import dataclass, field

import cv2
import numpy as np

from backend.app.engine.audio_detector import AudioDetectionResult
from backend.app.schemas.telemetry import (
    ActionCode,
    DetectionItem,
    FusionState,
    SemanticEventPayload,
)


@dataclass(frozen=True)
class FusionConfig:
    """Configuration for cross-modal adaptive rate control."""

    normal_vision_fps: float = 3.0
    alert_vision_fps: float = 15.0
    alert_burst_sec: float = 3.0
    keyframe_jpeg_quality: int = 75
    keyframe_min_interval_sec: float = 1.0
    hazard_labels: frozenset[str] = field(
        default_factory=lambda: frozenset({"person", "knife", "scissors"})
    )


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
    """Per-stream NORMAL/ALERT fusion state machine emitting UTF-8 JSON + ALERT keyframes."""

    def __init__(self, stream_id: str, config: FusionConfig | None = None) -> None:
        self.stream_id = stream_id
        self.config = config or FusionConfig()
        self.state: FusionState = "NORMAL"
        self.alert_until_ns: int = 0
        self._last_keyframe_ns: int = 0

    @property
    def target_vision_fps(self) -> float:
        return (
            self.config.alert_vision_fps
            if self.state == "ALERT"
            else self.config.normal_vision_fps
        )

    def reset(self) -> None:
        self.state = "NORMAL"
        self.alert_until_ns = 0
        self._last_keyframe_ns = 0

    def step(
        self,
        timestamp_ns: int,
        audio_result: AudioDetectionResult,
        detections: list[DetectionItem],
        roi_hazard_detected: bool = False,
        roi_hazard_bbox: tuple[float, float, float, float] | None = None,
        frame_bgr: np.ndarray | None = None,
    ) -> FusionOutput:
        """Advance state machine, emit serialized UTF-8 JSON and optional ALERT JPEG."""
        t0 = time.perf_counter_ns()
        prev_state = self.state

        triggers: list[str] = list(audio_result.triggers)
        emitted_detections = list(detections)

        has_yolo_hazard = any(
            d.label in self.config.hazard_labels for d in detections
        )
        if has_yolo_hazard:
            triggers.append("vision_yolo_hazard")

        if roi_hazard_detected:
            triggers.append("vision_zone_intrusion")
            if roi_hazard_bbox is not None:
                emitted_detections.append(
                    DetectionItem(
                        label="hazard_zone_intrusion",
                        conf=1.0,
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

        keyframe_bytes: bytes | None = None
        if self.state == "ALERT" and frame_bgr is not None:
            min_interval_ns = int(self.config.keyframe_min_interval_sec * 1e9)
            entered_alert = state_changed and self.state == "ALERT"
            if entered_alert or (timestamp_ns - self._last_keyframe_ns) >= min_interval_ns:
                ok, buf = cv2.imencode(
                    ".jpg",
                    frame_bgr,
                    [int(cv2.IMWRITE_JPEG_QUALITY), self.config.keyframe_jpeg_quality],
                )
                if ok:
                    keyframe_bytes = buf.tobytes()
                    self._last_keyframe_ns = timestamp_ns

        raw_event = SemanticEventPayload(
            timestamp_ns=timestamp_ns,
            stream_id=self.stream_id,
            fusion_state=self.state,
            triggers=triggers,
            detections=emitted_detections,
            audio_metrics=audio_result.metrics,
            recommended_action_code=action_code,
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
