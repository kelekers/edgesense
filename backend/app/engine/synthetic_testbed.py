"""Dynamic multi-zone synthetic industrial workcell simulator (Zones A-D, 1-4 streams)."""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass
from typing import Literal

import cv2
import numpy as np

FRAME_WIDTH = 640
FRAME_HEIGHT = 640
SOURCE_FPS = 30.0
AUDIO_SAMPLE_RATE = 16_000
AUDIO_BIT_DEPTH = 16
AUDIO_CHANNELS = 1
SAFETY_ZONE_XYXY: tuple[int, int, int, int] = (160, 160, 480, 480)

# Primary Zone A schedule exported for deterministic tests
CYCLE_SEC = 22.0
VISUAL_ANOMALY_WINDOW: tuple[float, float] = (3.5, 6.1)
AUDIO_ANOMALY_WINDOW: tuple[float, float] = (14.5, 17.1)

FaultType = Literal["visual_obstacle", "motor_vibration", "occlusion", "clear"]


@dataclass(frozen=True)
class StationConfig:
    """Per-camera workcell station geometry, motion profile, and independent schedule."""

    zone_name: str
    cell_role: str
    conveyor_dir: int  # +1 left-to-right, -1 right-to-left
    conveyor_speed_px_s: float
    arm_period_sec: float
    arm_phase_offset: float
    workpiece_bgr: tuple[int, int, int]
    cycle_sec: float
    visual_window: tuple[float, float]
    audio_window: tuple[float, float]
    obstacle_anchor: tuple[int, int]  # (x, y) inside safety zone
    obstacle_slide_dx: int
    obstacle_label: str
    fault_joint: Literal["shoulder", "elbow", "wrist"]


STATION_CONFIGS: tuple[StationConfig, ...] = (
    StationConfig(
        zone_name="Zone A",
        cell_role="Pick & Place Cell",
        conveyor_dir=1,
        conveyor_speed_px_s=62.0,
        arm_period_sec=5.2,
        arm_phase_offset=0.0,
        workpiece_bgr=(210, 216, 222),
        cycle_sec=22.0,
        visual_window=(3.5, 6.1),
        audio_window=(14.5, 17.1),
        obstacle_anchor=(366, 232),
        obstacle_slide_dx=-28,
        obstacle_label="FOREIGN CRATE",
        fault_joint="elbow",
    ),
    StationConfig(
        zone_name="Zone B",
        cell_role="Assembly Cell",
        conveyor_dir=-1,
        conveyor_speed_px_s=68.0,
        arm_period_sec=4.6,
        arm_phase_offset=1.6,
        workpiece_bgr=(216, 198, 178),
        cycle_sec=26.0,
        visual_window=(19.5, 22.1),
        audio_window=(9.0, 11.6),
        obstacle_anchor=(172, 240),
        obstacle_slide_dx=26,
        obstacle_label="TOOL CART",
        fault_joint="shoulder",
    ),
    StationConfig(
        zone_name="Zone C",
        cell_role="Inspection Cell",
        conveyor_dir=1,
        conveyor_speed_px_s=54.0,
        arm_period_sec=5.8,
        arm_phase_offset=3.1,
        workpiece_bgr=(184, 206, 214),
        cycle_sec=29.0,
        visual_window=(12.5, 15.1),
        audio_window=(24.5, 27.1),
        obstacle_anchor=(362, 186),
        obstacle_slide_dx=-22,
        obstacle_label="DROPPED BOX",
        fault_joint="elbow",
    ),
    StationConfig(
        zone_name="Zone D",
        cell_role="Packaging Cell",
        conveyor_dir=-1,
        conveyor_speed_px_s=60.0,
        arm_period_sec=5.0,
        arm_phase_offset=4.2,
        workpiece_bgr=(176, 184, 192),
        cycle_sec=31.0,
        visual_window=(27.0, 29.6),
        audio_window=(17.5, 20.1),
        obstacle_anchor=(176, 344),
        obstacle_slide_dx=24,
        obstacle_label="PALLET EDGE",
        fault_joint="wrist",
    ),
)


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
    ground_truth_audio_anomaly: bool = False
    ground_truth_vision_occlusion: bool = False
    zone_name: str = "Zone A"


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
    border_margin: int = 6,
) -> tuple[bool, float, tuple[float, float, float, float] | None]:
    """Measure real pixel occupancy of high-contrast hazard color inside safety ROI interior."""
    x1, y1, x2, y2 = roi_xyxy
    ix1 = min(x2 - 1, x1 + max(0, border_margin))
    iy1 = min(y2 - 1, y1 + max(0, border_margin))
    ix2 = max(ix1 + 1, x2 - max(0, border_margin))
    iy2 = max(iy1 + 1, y2 - max(0, border_margin))

    roi = frame_bgr[iy1:iy2, ix1:ix2]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    mask_low = cv2.inRange(hsv, np.array([0, 150, 140]), np.array([15, 255, 255]))
    mask_high = cv2.inRange(hsv, np.array([165, 150, 140]), np.array([180, 255, 255]))
    mask = cv2.bitwise_or(mask_low, mask_high)

    occupancy = float(np.count_nonzero(mask)) / float(mask.size)
    if occupancy < min_occupancy:
        return False, occupancy, None

    ys, xs = np.nonzero(mask)
    bbox = (
        float(ix1 + int(xs.min())),
        float(iy1 + int(ys.min())),
        float(ix1 + int(xs.max())),
        float(iy1 + int(ys.max())),
    )
    return True, occupancy, bbox


def _smoothstep(u: float) -> float:
    x = max(0.0, min(1.0, u))
    return x * x * (3.0 - 2.0 * x)


def _solve_2link_ik(
    base_x: float,
    base_y: float,
    target_x: float,
    target_y: float,
    l1: float,
    l2: float,
    elbow_sign: float = 1.0,
) -> tuple[tuple[int, int], tuple[int, int], float]:
    """Analytical 2-link planar inverse kinematics returning (elbow, wrist, grip_angle)."""
    dx = target_x - base_x
    dy = target_y - base_y
    dist = math.hypot(dx, dy)
    max_r = l1 + l2 - 2.0
    min_r = abs(l1 - l2) + 4.0
    if dist > max_r:
        scale = max_r / dist
        dx *= scale
        dy *= scale
        dist = max_r
    elif dist < min_r and dist > 1e-6:
        scale = min_r / dist
        dx *= scale
        dy *= scale
        dist = min_r

    cos_q2 = max(-1.0, min(1.0, (dist * dist - l1 * l1 - l2 * l2) / (2.0 * l1 * l2)))
    q2 = elbow_sign * math.acos(cos_q2)
    base_angle = math.atan2(dy, dx)
    k1 = l1 + l2 * math.cos(q2)
    k2 = l2 * math.sin(q2)
    q1 = base_angle - math.atan2(k2, k1)

    ex = base_x + l1 * math.cos(q1)
    ey = base_y + l1 * math.sin(q1)
    wx = ex + l2 * math.cos(q1 + q2)
    wy = ey + l2 * math.sin(q1 + q2)
    return (int(round(ex)), int(round(ey))), (int(round(wx)), int(round(wy))), q1 + q2


def _draw_dashed_line(
    img: np.ndarray,
    pt1: tuple[int, int],
    pt2: tuple[int, int],
    color: tuple[int, int, int],
    thickness: int = 2,
    dash_len: int = 12,
    gap_len: int = 8,
) -> None:
    x1, y1 = pt1
    x2, y2 = pt2
    dist = math.hypot(x2 - x1, y2 - y1)
    if dist < 1.0:
        return
    dx = (x2 - x1) / dist
    dy = (y2 - y1) / dist
    pos = 0.0
    stride = float(dash_len + gap_len)
    while pos < dist:
        end = min(pos + dash_len, dist)
        p_start = (int(round(x1 + dx * pos)), int(round(y1 + dy * pos)))
        p_end = (int(round(x1 + dx * end)), int(round(y1 + dy * end)))
        cv2.line(img, p_start, p_end, color, thickness, cv2.LINE_AA)
        pos += stride


def _draw_dashed_rect(
    img: np.ndarray,
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    color: tuple[int, int, int],
    thickness: int = 2,
) -> None:
    _draw_dashed_line(img, (x1, y1), (x2, y1), color, thickness)
    _draw_dashed_line(img, (x2, y1), (x2, y2), color, thickness)
    _draw_dashed_line(img, (x2, y2), (x1, y2), color, thickness)
    _draw_dashed_line(img, (x1, y2), (x1, y1), color, thickness)


def _draw_tapered_link(
    img: np.ndarray,
    p1: tuple[int, int],
    p2: tuple[int, int],
    w1: float,
    w2: float,
    fill_bgr: tuple[int, int, int],
    border_bgr: tuple[int, int, int],
) -> None:
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    length = math.hypot(dx, dy)
    if length < 1e-3:
        return
    nx = -dy / length
    ny = dx / length
    pts = np.array(
        [
            [int(round(p1[0] + nx * w1)), int(round(p1[1] + ny * w1))],
            [int(round(p2[0] + nx * w2)), int(round(p2[1] + ny * w2))],
            [int(round(p2[0] - nx * w2)), int(round(p2[1] - ny * w2))],
            [int(round(p1[0] - nx * w1)), int(round(p1[1] - ny * w1))],
        ],
        dtype=np.int32,
    )
    cv2.fillConvexPoly(img, pts, fill_bgr, cv2.LINE_AA)
    cv2.polylines(img, [pts], isClosed=True, color=border_bgr, thickness=2, lineType=cv2.LINE_AA)


def _draw_workpiece(
    img: np.ndarray,
    cx: int,
    cy: int,
    size: int,
    fill_bgr: tuple[int, int, int],
    shadow: bool = True,
) -> None:
    half = size // 2
    if shadow:
        cv2.rectangle(
            img,
            (cx - half + 3, cy - half + 3),
            (cx + half + 3, cy + half + 3),
            (46, 44, 42),
            -1,
        )
    cv2.rectangle(img, (cx - half, cy - half), (cx + half, cy + half), fill_bgr, -1)
    cv2.rectangle(img, (cx - half, cy - half), (cx + half, cy + half), (108, 114, 122), 1)
    cv2.circle(img, (cx, cy), max(4, size // 5), (144, 150, 158), -1, cv2.LINE_AA)
    cv2.circle(img, (cx, cy), max(2, size // 10), (88, 94, 102), -1, cv2.LINE_AA)


def _cumulative_motion_time(
    sim_time_sec: float,
    cycle_sec: float,
    v_win: tuple[float, float],
    a_win: tuple[float, float],
) -> float:
    """Continuous motion clock that pauses seamlessly during scheduled anomaly windows."""
    v0, v1 = v_win
    a0, a1 = a_win
    active_per_cycle = cycle_sec - (v1 - v0) - (a1 - a0)
    full_cycles = math.floor(sim_time_sec / cycle_sec)
    ct = sim_time_sec - full_cycles * cycle_sec

    windows = sorted((v_win, a_win), key=lambda w: w[0])
    paused = 0.0
    for w0, w1 in windows:
        if ct <= w0:
            break
        if ct < w1:
            paused += ct - w0
            break
        paused += w1 - w0
    return full_cycles * active_per_cycle + (ct - paused)


class SyntheticStream:
    """Single dynamic factory workcell camera + microphone stream (Zone A-D)."""

    def __init__(
        self,
        stream_index: int,
        seed: int = 42,
        jpeg_quality: int = 84,
    ) -> None:
        self.stream_index = stream_index
        self.station = STATION_CONFIGS[stream_index % len(STATION_CONFIGS)]
        self.stream_id = f"cam_{stream_index + 1:02d}"
        self.zone_name = self.station.zone_name
        self.camera_label = f"Cam {stream_index + 1} · {self.zone_name}"
        self.seed = seed + stream_index * 1009
        self.jpeg_quality = jpeg_quality

        self._fault_lock = threading.Lock()
        self._manual_fault: Literal["visual_obstacle", "motor_vibration", "occlusion"] | None = None
        self._manual_fault_start: float = 0.0
        self._manual_fault_until: float = 0.0
        self._manual_frozen_motion_t: float = 0.0
        self._manual_clear_until: float = 0.0

        self._base_floor = self._build_base_floor()
        self._occlusion_keep_alpha, self._occlusion_tint_premult = self._build_occlusion_mask()

    def inject_fault(
        self,
        fault_type: FaultType,
        now_sim_time: float,
        duration_sec: float = 3.2,
    ) -> None:
        """Dynamically inject or clear a live anomaly on this specific workcell zone."""
        with self._fault_lock:
            if fault_type == "clear":
                self._manual_fault = None
                self._manual_fault_until = 0.0
                # If a scheduled window is active right now, suppress its remainder cleanly
                ct = now_sim_time % self.station.cycle_sec
                v0, v1 = self.station.visual_window
                a0, a1 = self.station.audio_window
                clear_until = 0.0
                if v0 <= ct < v1:
                    clear_until = max(clear_until, now_sim_time + (v1 - ct) + 0.15)
                if a0 <= ct < a1:
                    clear_until = max(clear_until, now_sim_time + (a1 - ct) + 0.15)
                self._manual_clear_until = clear_until
                return
            self._manual_clear_until = 0.0
            self._manual_fault = fault_type
            self._manual_fault_start = now_sim_time
            self._manual_fault_until = now_sim_time + max(0.5, duration_sec)
            self._manual_frozen_motion_t = _cumulative_motion_time(
                now_sim_time,
                self.station.cycle_sec,
                self.station.visual_window,
                self.station.audio_window,
            )

    def _is_manually_cleared(self, sim_time_sec: float) -> bool:
        with self._fault_lock:
            if self._manual_clear_until <= 0.0:
                return False
            if sim_time_sec >= self._manual_clear_until:
                self._manual_clear_until = 0.0
                return False
            return True

    def _active_manual_fault(
        self, sim_time_sec: float
    ) -> tuple[Literal["visual_obstacle", "motor_vibration", "occlusion"] | None, float, float]:
        with self._fault_lock:
            if self._manual_fault is None:
                return None, 0.0, 0.0
            if sim_time_sec >= self._manual_fault_until:
                self._manual_fault = None
                return None, 0.0, 0.0
            span = max(self._manual_fault_until - self._manual_fault_start, 1e-6)
            progress = max(0.0, min(1.0, (sim_time_sec - self._manual_fault_start) / span))
            return self._manual_fault, progress, self._manual_frozen_motion_t

    def _cycle_time(self, sim_time_sec: float) -> float:
        return sim_time_sec % self.station.cycle_sec

    def is_visual_anomaly_scheduled(self, sim_time_sec: float) -> bool:
        manual, _, _ = self._active_manual_fault(sim_time_sec)
        if manual == "visual_obstacle":
            return True
        if self._is_manually_cleared(sim_time_sec):
            return False
        ct = self._cycle_time(sim_time_sec)
        v0, v1 = self.station.visual_window
        return v0 <= ct < v1

    def is_audio_anomaly_scheduled(self, sim_time_sec: float) -> bool:
        manual, _, _ = self._active_manual_fault(sim_time_sec)
        if manual == "motor_vibration":
            return True
        if self._is_manually_cleared(sim_time_sec):
            return False
        ct = self._cycle_time(sim_time_sec)
        a0, a1 = self.station.audio_window
        return a0 <= ct < a1

    def is_occlusion_active(self, sim_time_sec: float) -> bool:
        manual, _, _ = self._active_manual_fault(sim_time_sec)
        return manual == "occlusion"

    def _build_occlusion_mask(self) -> tuple[np.ndarray, np.ndarray]:
        """Precompute deterministic dark oil/coolant smear mask covering >= 60% of safety ROI."""
        mask = np.zeros((FRAME_HEIGHT, FRAME_WIDTH), dtype=np.float32)
        sx1, sy1, sx2, sy2 = SAFETY_ZONE_XYXY
        cx = (sx1 + sx2) // 2
        cy = (sy1 + sy2) // 2

        # Layered organic ellipses modeling thick coolant/oil splatter across the optical window
        blobs = (
            ((cx - 18, cy - 12), (178, 138), 18.0 + self.stream_index * 7.0, 0.78),
            ((cx + 52, cy + 36), (146, 118), -24.0 + self.stream_index * 5.0, 0.74),
            ((cx - 72, cy + 54), (124, 96), 11.0, 0.70),
            ((cx + 22, cy - 82), (132, 88), -14.0, 0.68),
            ((cx, cy + 8), (215, 165), 6.0, 0.42),
        )
        for center, axes, angle, opacity in blobs:
            layer = np.zeros((FRAME_HEIGHT, FRAME_WIDTH), dtype=np.float32)
            cv2.ellipse(layer, center, axes, angle, 0.0, 360.0, opacity, -1, cv2.LINE_AA)
            mask = np.maximum(mask, layer)

        # Feather edges so oil film transitions smoothly like real lens contamination
        mask = cv2.GaussianBlur(mask, (41, 41), 14.0)
        # Mild ambient mist across the entire lens + dense opaque film over the ROI
        alpha = np.clip(0.18 + mask * 0.72, 0.0, 0.84)[..., None].astype(np.float32)
        keep_alpha = (1.0 - alpha).astype(np.float32)
        # Dark machine-oil / coolant slate-amber tint (BGR)
        oil_tint = np.array([34.0, 40.0, 44.0], dtype=np.float32)
        tint_premult = (alpha * oil_tint).astype(np.float32)
        return keep_alpha, tint_premult

    def _apply_lens_occlusion(self, frame: np.ndarray) -> np.ndarray:
        """Apply heavy optical Gaussian blur + translucent oil/coolant smear before JPEG encode."""
        blurred = cv2.GaussianBlur(frame, (35, 35), 11.0)
        blended = blurred.astype(np.float32) * self._occlusion_keep_alpha + self._occlusion_tint_premult
        return np.clip(blended, 0.0, 255.0).astype(np.uint8)

    def _build_base_floor(self) -> np.ndarray:
        """Render deterministic static workcell floor, conveyor rails, and fixture once."""
        rng = np.random.default_rng(self.seed + 17)
        base = np.full((FRAME_HEIGHT, FRAME_WIDTH, 3), (242, 244, 245), dtype=np.uint8)
        noise = rng.integers(-2, 3, size=(FRAME_HEIGHT, FRAME_WIDTH, 3), dtype=np.int16)
        base = np.clip(base.astype(np.int16) + noise, 0, 255).astype(np.uint8)

        for coord in range(0, FRAME_WIDTH, 64):
            cv2.line(base, (coord, 50), (coord, 582), (229, 231, 234), 1)
            cv2.line(base, (0, coord), (FRAME_WIDTH, coord), (229, 231, 234), 1)

        # Conveyor aluminum rails & vulcanized dark belt bed
        belt_y1, belt_y2 = 62, 136
        cv2.rectangle(base, (16, belt_y1), (624, belt_y1 + 8), (192, 196, 200), -1)
        cv2.rectangle(base, (16, belt_y2 - 8), (624, belt_y2), (192, 196, 200), -1)
        cv2.rectangle(base, (16, belt_y1), (624, belt_y2), (118, 122, 128), 1)
        cv2.rectangle(base, (17, belt_y1 + 9), (623, belt_y2 - 9), (64, 60, 56), -1)

        # Assembly / inspection / packaging fixture tray (y = 496..570)
        cv2.rectangle(base, (192, 496), (448, 570), (220, 224, 228), -1)
        cv2.rectangle(base, (192, 496), (448, 570), (144, 150, 158), 1)
        for slot_x in (222, 297, 372):
            cv2.rectangle(base, (slot_x, 506), (slot_x + 46, 546), (192, 197, 202), -1)
            cv2.rectangle(base, (slot_x, 506), (slot_x + 46, 546), (132, 138, 146), 1)
        cv2.putText(
            base,
            f"{self.station.cell_role.upper()} - {self.zone_name.upper()}",
            (224, 563),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.37,
            (92, 98, 106),
            1,
            cv2.LINE_AA,
        )
        return base

    def _render_dynamic_frame(self, sim_time_sec: float) -> tuple[np.ndarray, bool, bool, bool]:
        manual_fault, manual_prog, manual_frozen_t = self._active_manual_fault(sim_time_sec)
        cleared = self._is_manually_cleared(sim_time_sec)
        ct = self._cycle_time(sim_time_sec)
        v0, v1 = self.station.visual_window
        a0, a1 = self.station.audio_window

        sched_visual = (not cleared) and (v0 <= ct < v1)
        sched_audio = (not cleared) and (a0 <= ct < a1)
        has_visual = (manual_fault == "visual_obstacle") or sched_visual
        has_audio = (manual_fault == "motor_vibration") or sched_audio
        has_occlusion = manual_fault == "occlusion"
        is_alert = has_visual or has_audio

        if manual_fault in ("visual_obstacle", "motor_vibration"):
            motion_t = manual_frozen_t
        else:
            motion_t = _cumulative_motion_time(
                sim_time_sec, self.station.cycle_sec, self.station.visual_window, self.station.audio_window
            )

        frame = self._base_floor.copy()
        st = self.station

        # --- 1. Moving Conveyor Slats & Workpieces ---
        belt_y1, belt_y2 = 62, 136
        travel = motion_t * st.conveyor_speed_px_s * st.conveyor_dir
        belt_offset = int(travel % 36.0)
        for sx in range(20 + belt_offset, 620, 36):
            cv2.line(frame, (sx, belt_y1 + 11), (sx, belt_y2 - 11), (86, 82, 78), 2)

        # Directional belt chevrons
        for cx in (120, 320, 520):
            if st.conveyor_dir > 0:
                pts = np.array([[cx - 6, 92], [cx + 4, 99], [cx - 6, 106]], dtype=np.int32)
            else:
                pts = np.array([[cx + 6, 92], [cx - 4, 99], [cx + 6, 106]], dtype=np.int32)
            cv2.polylines(frame, [pts], False, (108, 104, 100), 2, cv2.LINE_AA)

        for part_i in range(4):
            raw_x = (travel + part_i * 155.0) % 620.0
            cx = int(round(raw_x)) + 10
            if 44 <= cx <= 596:
                _draw_workpiece(frame, cx, 99, 36, st.workpiece_bgr, shadow=True)

        # --- 2. Real Pick-and-Place Trajectory & Fixture Slot Accumulation ---
        cycle_raw = (motion_t + st.arm_phase_offset) / st.arm_period_sec
        cycle_num = int(math.floor(cycle_raw))
        phase = cycle_raw - cycle_num  # [0, 1)
        slot_centers = (245, 320, 395)
        active_slot = cycle_num % 3
        placed_count = active_slot + (1 if phase >= 0.56 else 0)

        # Draw already-placed workpieces sitting inside fixture slots
        for idx in range(min(placed_count, 3)):
            _draw_workpiece(frame, slot_centers[idx], 526, 34, st.workpiece_bgr, shadow=False)

        # Smooth 4-stage pick-and-place target point for end-effector:
        # [0.00..0.22] reach up to conveyor pickup
        # [0.22..0.30] grasp dwell
        # [0.30..0.56] carry workpiece in smooth arc down to active fixture slot
        # [0.56..0.64] release dwell
        # [0.64..1.00] return sweep back toward conveyor ready pose
        pick_pt = (320.0 + 28.0 * st.conveyor_dir, 152.0)
        place_pt = (float(slot_centers[active_slot]), 482.0)
        ready_pt = (320.0 - 44.0 * st.conveyor_dir, 240.0)
        mid_carry = (320.0 + 78.0 * st.conveyor_dir, 305.0)

        carrying = False
        gripper_closed = False
        if phase < 0.22:
            u = _smoothstep(phase / 0.22)
            tx = ready_pt[0] + (pick_pt[0] - ready_pt[0]) * u
            ty = ready_pt[1] + (pick_pt[1] - ready_pt[1]) * u
        elif phase < 0.30:
            tx, ty = pick_pt
            gripper_closed = phase >= 0.26
            carrying = gripper_closed
        elif phase < 0.56:
            u = _smoothstep((phase - 0.30) / 0.26)
            # Quadratic Bezier arc so arm sweeps gracefully around the pedestal
            tx = (1 - u) ** 2 * pick_pt[0] + 2 * (1 - u) * u * mid_carry[0] + u**2 * place_pt[0]
            ty = (1 - u) ** 2 * pick_pt[1] + 2 * (1 - u) * u * mid_carry[1] + u**2 * place_pt[1]
            gripper_closed = True
            carrying = True
        elif phase < 0.64:
            tx, ty = place_pt
            gripper_closed = phase < 0.60
            carrying = False
        else:
            u = _smoothstep((phase - 0.64) / 0.36)
            tx = place_pt[0] + (ready_pt[0] - place_pt[0]) * u
            ty = place_pt[1] + (ready_pt[1] - place_pt[1]) * u

        # --- 3. Dashed Safety Perimeter (SAFETY_ZONE_XYXY) ---
        sx1, sy1, sx2, sy2 = SAFETY_ZONE_XYXY
        if has_visual:
            perimeter_color = (22, 92, 232)
        elif has_audio:
            perimeter_color = (20, 178, 230)  # Golden-amber (HSV H~23)
        else:
            perimeter_color = (84, 136, 94)

        _draw_dashed_rect(frame, sx1, sy1, sx2, sy2, perimeter_color, thickness=2)
        bracket = 16
        for bx, by, dx, dy in (
            (sx1, sy1, 1, 1),
            (sx2, sy1, -1, 1),
            (sx1, sy2, 1, -1),
            (sx2, sy2, -1, -1),
        ):
            cv2.line(frame, (bx, by), (bx + dx * bracket, by), perimeter_color, 3)
            cv2.line(frame, (bx, by), (bx, by + dy * bracket), perimeter_color, 3)

        cv2.putText(
            frame,
            f"SAFETY {self.zone_name.upper()}",
            (sx1 + 6, sy1 - 7),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.42,
            perimeter_color,
            1,
            cv2.LINE_AA,
        )

        # --- 4. 2-Link Robotic Arm (Analytical IK) ---
        base_x, base_y = 320, 346
        elbow_sign = 1.0 if st.conveyor_dir > 0 else -1.0
        elbow, wrist, grip_angle = _solve_2link_ik(
            float(base_x), float(base_y), tx, ty, l1=122.0, l2=108.0, elbow_sign=elbow_sign
        )

        # Subtle arm drop shadows
        _draw_tapered_link(
            frame,
            (base_x + 5, base_y + 6),
            (elbow[0] + 5, elbow[1] + 6),
            15,
            11,
            (214, 216, 219),
            (214, 216, 219),
        )
        _draw_tapered_link(
            frame,
            (elbow[0] + 5, elbow[1] + 6),
            (wrist[0] + 5, wrist[1] + 6),
            10,
            7,
            (214, 216, 219),
            (214, 216, 219),
        )

        # Pedestal turret base
        cv2.circle(frame, (base_x, base_y), 32, (176, 180, 186), -1, cv2.LINE_AA)
        cv2.circle(frame, (base_x, base_y), 32, (82, 86, 94), 2, cv2.LINE_AA)
        for bolt_idx in range(6):
            ang = bolt_idx * (math.pi / 3.0)
            bx = int(round(base_x + 24 * math.cos(ang)))
            by = int(round(base_y + 24 * math.sin(ang)))
            cv2.circle(frame, (bx, by), 3, (96, 102, 110), -1, cv2.LINE_AA)
        cv2.circle(frame, (base_x, base_y), 19, (58, 62, 68), -1, cv2.LINE_AA)

        # Link 1 & Link 2
        _draw_tapered_link(
            frame, (base_x, base_y), elbow, 15, 11, (236, 238, 240), (58, 62, 68)
        )
        cv2.line(frame, (base_x, base_y), elbow, (174, 180, 188), 3, cv2.LINE_AA)
        _draw_tapered_link(
            frame, elbow, wrist, 10, 7, (244, 245, 247), (58, 62, 68)
        )

        # Parallel gripper + carried workpiece
        gx = math.cos(grip_angle)
        gy = math.sin(grip_angle)
        px_n = -gy
        py_n = gx
        spread = 8.0 if gripper_closed else 12.0
        if carrying:
            part_cx = int(round(wrist[0] + gx * 12))
            part_cy = int(round(wrist[1] + gy * 12))
            _draw_workpiece(frame, part_cx, part_cy, 24, st.workpiece_bgr, shadow=False)
        for side in (-1, 1):
            f_base = (
                int(round(wrist[0] + px_n * spread * side)),
                int(round(wrist[1] + py_n * spread * side)),
            )
            f_tip = (
                int(round(f_base[0] + gx * 16)),
                int(round(f_base[1] + gy * 16)),
            )
            cv2.line(frame, f_base, f_tip, (46, 50, 56), 4, cv2.LINE_AA)

        cv2.circle(frame, wrist, 8, (72, 78, 86), -1, cv2.LINE_AA)
        cv2.circle(frame, wrist, 4, (200, 204, 210), -1, cv2.LINE_AA)
        cv2.circle(frame, (base_x, base_y), 11, (206, 210, 216), -1, cv2.LINE_AA)
        cv2.circle(frame, (base_x, base_y), 5, (58, 62, 68), -1, cv2.LINE_AA)
        cv2.circle(frame, elbow, 12, (58, 62, 68), -1, cv2.LINE_AA)
        cv2.circle(frame, elbow, 6, (206, 210, 216), -1, cv2.LINE_AA)

        # --- 5. Dynamic Anomaly Overlays ---
        if has_visual:
            if manual_fault == "visual_obstacle":
                v_prog = manual_prog
            else:
                v_prog = max(0.0, min(1.0, (ct - v0) / max(v1 - v0, 1e-6)))
            slide = min(1.0, v_prog * 3.0)
            hw, hh = 102, 88
            hx = int(round(st.obstacle_anchor[0] + st.obstacle_slide_dx * slide))
            hy = int(round(st.obstacle_anchor[1] + 6.0 * math.sin(v_prog * math.pi)))
            hx = max(sx1 + 6, min(sx2 - hw - 6, hx))
            hy = max(sy1 + 6, min(sy2 - hh - 6, hy))

            cv2.rectangle(frame, (hx + 5, hy + 5), (hx + hw + 5, hy + hh + 5), (182, 184, 188), -1)
            cv2.rectangle(frame, (hx, hy), (hx + hw, hy + hh), (16, 58, 240), -1)
            for offset in range(12, hw, 24):
                cv2.line(
                    frame,
                    (hx + offset, hy + 4),
                    (hx + 4, hy + min(hh - 4, offset)),
                    (24, 128, 248),
                    3,
                    cv2.LINE_AA,
                )
            cv2.rectangle(frame, (hx, hy), (hx + hw, hy + hh), (28, 28, 32), 2)
            cv2.putText(
                frame,
                st.obstacle_label,
                (hx + 7, hy + hh // 2 + 4),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.35,
                (255, 255, 255),
                1,
                cv2.LINE_AA,
            )

        if has_audio:
            a_prog = (
                manual_prog
                if manual_fault == "motor_vibration"
                else max(0.0, min(1.0, (ct - a0) / max(a1 - a0, 1e-6)))
            )
            pulse = 0.5 + 0.5 * math.sin(a_prog * 10.0 * math.pi)
            amber_bgr = (18, 198, 245)  # HSV H~24 -> strictly distinct from visual ROI hazard
            joint_pt = (
                (base_x, base_y)
                if st.fault_joint == "shoulder"
                else wrist
                if st.fault_joint == "wrist"
                else elbow
            )
            cv2.circle(frame, joint_pt, 16, amber_bgr, 3, cv2.LINE_AA)
            cv2.circle(frame, joint_pt, int(25 + pulse * 10), amber_bgr, 2, cv2.LINE_AA)
            cv2.circle(frame, joint_pt, int(36 + pulse * 13), (30, 175, 225), 1, cv2.LINE_AA)
            tag_x = min(458, max(172, joint_pt[0] + 24))
            tag_y = max(186, min(468, joint_pt[1] - 16))
            cv2.rectangle(frame, (tag_x, tag_y - 16), (tag_x + 114, tag_y + 6), (34, 34, 38), -1)
            cv2.putText(
                frame,
                "MOTOR VIBRATION",
                (tag_x + 6, tag_y - 1),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.35,
                amber_bgr,
                1,
                cv2.LINE_AA,
            )

        # --- 6. Top Status Header Overlay (y = 0..48) ---
        if is_alert:
            advisory_txt = (
                "ADVISORY: HOLD_TRAJECTORY (Read-Only)"
                if has_visual
                else "ADVISORY: REDUCE_SPEED"
            )
            cv2.rectangle(frame, (0, 0), (FRAME_WIDTH, 48), (242, 247, 255), -1)
            cv2.line(frame, (0, 48), (FRAME_WIDTH, 48), (12, 88, 234), 2)
            cv2.circle(frame, (20, 24), 6, (12, 88, 234), -1, cv2.LINE_AA)
            cv2.putText(
                frame,
                advisory_txt,
                (34, 29),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.50,
                (12, 68, 200),
                2,
                cv2.LINE_AA,
            )
            rate_txt = f"{self.zone_name} | 15 FPS"
            rate_col = (12, 68, 200)
        else:
            cv2.rectangle(frame, (0, 0), (FRAME_WIDTH, 48), (255, 255, 255), -1)
            cv2.line(frame, (0, 48), (FRAME_WIDTH, 48), (226, 226, 230), 1)
            cv2.circle(frame, (20, 24), 6, (61, 128, 21), -1, cv2.LINE_AA)
            cv2.putText(
                frame,
                "Workcell Operating Normally",
                (34, 29),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.56,
                (48, 108, 22),
                2,
                cv2.LINE_AA,
            )
            rate_txt = f"{self.zone_name} | 3 FPS"
            rate_col = (88, 92, 98)

        (rate_w, _), _ = cv2.getTextSize(rate_txt, cv2.FONT_HERSHEY_SIMPLEX, 0.46, 1)
        cv2.putText(
            frame,
            rate_txt,
            (FRAME_WIDTH - rate_w - 14, 29),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.46,
            rate_col,
            1,
            cv2.LINE_AA,
        )

        # --- 7. Bottom Human-Readable Callout Box (y = 582..632, outside safety ROI) ---
        if is_alert:
            callout_msg = (
                f"ALERT: Foreign object in {self.zone_name}"
                if has_visual
                else f"ALERT: Abnormal motor vibration in {self.zone_name}"
            )
            cv2.rectangle(frame, (16, 582), (624, 628), (255, 255, 255), -1)
            cv2.rectangle(frame, (16, 582), (24, 628), (12, 88, 234), -1)
            cv2.rectangle(frame, (16, 582), (624, 628), (186, 200, 238), 1)
            cv2.putText(
                frame,
                callout_msg,
                (36, 611),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                (24, 24, 27),
                2,
                cv2.LINE_AA,
            )
        else:
            cv2.rectangle(frame, (0, 588), (FRAME_WIDTH, FRAME_HEIGHT), (250, 250, 248), -1)
            cv2.line(frame, (0, 588), (FRAME_WIDTH, 588), (228, 228, 231), 1)
            cv2.putText(
                frame,
                f"{self.zone_name} Clear  |  {st.cell_role}  |  Pick-and-Place Active",
                (24, 618),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.47,
                (92, 96, 104),
                1,
                cv2.LINE_AA,
            )

        if has_occlusion:
            frame = self._apply_lens_occlusion(frame)

        return frame, has_visual, has_audio, has_occlusion

    def get_encoded_video_frame(
        self, sim_time_sec: float, frame_index: int
    ) -> EncodedVideoFrame:
        frame, has_visual, has_audio, has_occlusion = self._render_dynamic_frame(sim_time_sec)
        ok, buf = cv2.imencode(
            ".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), self.jpeg_quality]
        )
        if not ok:
            raise RuntimeError(f"Failed to encode synthetic JPEG frame for {self.stream_id}")
        return EncodedVideoFrame(
            stream_id=self.stream_id,
            frame_index=frame_index,
            sim_time_sec=sim_time_sec,
            width=FRAME_WIDTH,
            height=FRAME_HEIGHT,
            source_fps=SOURCE_FPS,
            jpeg_bytes=buf.tobytes(),
            ground_truth_visual_anomaly=has_visual,
            ground_truth_audio_anomaly=has_audio,
            ground_truth_vision_occlusion=has_occlusion,
            zone_name=self.zone_name,
        )

    def get_audio_chunk(
        self, sim_time_sec: float, duration_sec: float = 0.1
    ) -> AudioChunk:
        n_samples = max(1, int(round(AUDIO_SAMPLE_RATE * duration_sec)))
        chunk_idx = int(round(sim_time_sec / max(duration_sec, 1e-6)))
        rng = np.random.default_rng(self.seed + chunk_idx * 97 + 7)

        t = sim_time_sec + np.arange(n_samples, dtype=np.float64) / AUDIO_SAMPLE_RATE
        base_freq = 110.0 + self.stream_index * 18.0
        signal = (
            0.012 * np.sin(2.0 * np.pi * base_freq * t)
            + 0.006 * np.sin(2.0 * np.pi * (base_freq * 2.0) * t)
            + rng.normal(0.0, 0.004, size=n_samples)
        )

        anomaly = self.is_audio_anomaly_scheduled(sim_time_sec)
        if anomaly:
            spike_f1 = 2750.0 + self.stream_index * 220.0
            spike_f2 = 4400.0 + self.stream_index * 190.0
            burst = (
                0.28 * np.sin(2.0 * np.pi * spike_f1 * t)
                + 0.18 * np.sin(2.0 * np.pi * spike_f2 * t)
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
    """Manages 1-4 concurrent dynamic factory workcell streams (Zones A-D)."""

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

    def inject_fault(
        self,
        stream_id: str,
        fault_type: FaultType,
        now_sim_time: float,
        duration_sec: float = 3.2,
    ) -> bool:
        for stream in self.streams:
            if stream.stream_id == stream_id:
                stream.inject_fault(
                    fault_type=fault_type,
                    now_sim_time=now_sim_time,
                    duration_sec=duration_sec,
                )
                return True
        return False
