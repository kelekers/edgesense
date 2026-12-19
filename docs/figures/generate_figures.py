"""Deterministic SVG + high-DPI PNG generator for EdgeSense proposal figures.

Generates:
  - fig2_bandwidth_curve.{svg,png}  (Modelled bandwidth vs anomaly share, log-log)
  - fig5_architecture.{svg,png}     (Edge-to-server architecture with RAM & PLC boundaries)
  - fig6_roadmap_gantt.{svg,png}    (Four-week sprint + Leipzig hardware trials Gantt)

Run:
  .venv\\Scripts\\python.exe docs\\figures\\generate_figures.py
"""

from __future__ import annotations

import math
import subprocess
from pathlib import Path
from xml.sax.saxutils import escape

from PIL import Image

OUT_DIR = Path(__file__).resolve().parent

# EdgeSense industrial light-mode palette (matches GEMINI.md & proposal Figs 1, 3, 4)
C_WHITE = "#FFFFFF"
C_BG_SUBTLE = "#F8FAFD"
C_BG_TINT = "#F1F5F9"
C_BORDER = "#E2E8F0"
C_BORDER_STRONG = "#CBD5E1"
C_INK = "#14223B"
C_INK_SEC = "#4E5D78"
C_INK_MUTED = "#7C8BA1"

C_BLUE = "#2563EB"
C_BLUE_DARK = "#1D4ED8"
C_BLUE_SOFT = "#EFF6FF"
C_BLUE_BORDER = "#BFDBFE"

C_ORANGE = "#F26522"
C_ORANGE_SOFT = "#FFF7ED"
C_ORANGE_BORDER = "#FED7AA"

C_GREEN = "#16A34A"
C_GREEN_DARK = "#15803D"
C_GREEN_SOFT = "#F0FDF4"
C_GREEN_BORDER = "#BBF7D0"

C_RED = "#DC2626"
C_RED_SOFT = "#FEF2F2"
C_RED_BORDER = "#FECACA"

C_AMBER = "#D97706"
C_AMBER_SOFT = "#FFFBEB"

FONT_SANS = "'Google Sans Flex', 'Plus Jakarta Sans', 'Segoe UI Variable', 'Segoe UI', Arial, sans-serif"
FONT_NUM = "'Google Sans Flex', 'Plus Jakarta Sans', 'Segoe UI Variable', 'Segoe UI', Arial, sans-serif"


def _svg_open(width: int, height: int, extra_defs: str = "") -> str:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">
  <defs>
    <style>
      .sans {{ font-family: {FONT_SANS}; }}
      .mono {{ font-family: {FONT_NUM}; font-variant-numeric: tabular-nums; }}
    </style>
{extra_defs}
  </defs>
  <rect x="0" y="0" width="{width}" height="{height}" fill="{C_WHITE}"/>
"""


# ---------------------------------------------------------------------------
# Figure 2: Modelled bandwidth vs anomaly share (log-log)
# ---------------------------------------------------------------------------

def build_fig2() -> str:
    w, h = 960, 540
    x0, x1 = 92.0, 916.0
    y0, y1 = 92.0, 444.0

    # Axes bounds (log10)
    p_min, p_max = 0.30, 80.0   # percent
    r_min, r_max = 0.01, 100.0  # Mbps

    def sx(p_pct: float) -> float:
        t = (math.log10(p_pct) - math.log10(p_min)) / (math.log10(p_max) - math.log10(p_min))
        return x0 + t * (x1 - x0)

    def sy(mbps: float) -> float:
        t = (math.log10(mbps) - math.log10(r_min)) / (math.log10(r_max) - math.log10(r_min))
        return y1 - t * (y1 - y0)

    def policy_c(p_pct: float) -> float:
        p = p_pct / 100.0
        return (1.0 - p) * 0.016 + p * 5.65

    pol_a = 20.61
    pol_b = 7.81

    # Operating points from Table / Section 2 (exact stated rounded labels)
    points = [
        (0.5, 0.044, "0.044 Mbps", "−99.8% vs A", "above"),
        (2.0, 0.129, "0.129 Mbps", "−99.4% vs A", "above"),
        (10.0, 0.579, "0.579 Mbps", "−97.2% vs A", "above"),
        (50.0, 2.83, "2.83 Mbps", "−86.3% vs A", "below"),
    ]

    # Sample smooth analytical curve R(p) from 0.32% to 75%
    n_samples = 140
    curve_pts: list[tuple[float, float]] = []
    for i in range(n_samples + 1):
        lp = math.log10(0.32) + (math.log10(75.0) - math.log10(0.32)) * (i / n_samples)
        p_val = 10 ** lp
        curve_pts.append((sx(p_val), sy(policy_c(p_val))))

    curve_path = "M " + " L ".join(f"{px:.2f},{py:.2f}" for px, py in curve_pts)

    # Shaded savings polygon between Policy A and Policy C
    ya = sy(pol_a)
    area_pts = [(curve_pts[0][0], ya)] + curve_pts + [(curve_pts[-1][0], ya)]
    area_path = "M " + " L ".join(f"{px:.2f},{py:.2f}" for px, py in area_pts) + " Z"

    defs = f"""    <linearGradient id="saveGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="{C_BLUE}" stop-opacity="0.09"/>
      <stop offset="100%" stop-color="{C_BLUE}" stop-opacity="0.02"/>
    </linearGradient>"""

    parts = [_svg_open(w, h, defs)]

    # Header
    parts.append(
        f'  <text x="28" y="34" class="sans" font-size="17" font-weight="700" fill="{C_INK}">'
        f'Modelled Upstream Bandwidth vs. Anomaly Share</text>\n'
        f'  <text x="28" y="55" class="sans" font-size="11.5" fill="{C_INK_SEC}">'
        f'Reference cell: 4 × 1080p30 cameras + 4 × 48 kHz 24-bit mics · Full-evidence escalation (5.65 Mbps active, 0.016 Mbps heartbeat)</text>\n'
    )

    # Epistemic badge (top-right)
    parts.append(
        f'  <rect x="752" y="18" width="164" height="24" rx="12" fill="{C_BLUE_SOFT}" stroke="{C_BLUE_BORDER}" stroke-width="1"/>\n'
        f'  <text x="834" y="34" text-anchor="middle" class="mono" font-size="10" font-weight="700" fill="{C_BLUE_DARK}">'
        f'MODELLED · TASK 2</text>\n'
    )

    # Plot frame background
    parts.append(f'  <rect x="{x0}" y="{y0}" width="{x1-x0}" height="{y1-y0}" fill="{C_WHITE}" stroke="{C_BORDER_STRONG}" stroke-width="1"/>\n')

    # Minor Y gridlines (2,3..9 per decade)
    for dec in [-2, -1, 0, 1]:
        base = 10 ** dec
        for mult in [2, 3, 5]:
            val = base * mult
            if r_min < val < r_max:
                yy = sy(val)
                parts.append(f'  <line x1="{x0}" y1="{yy:.2f}" x2="{x1}" y2="{yy:.2f}" stroke="#F1F5F9" stroke-width="1"/>\n')

    # Major Y gridlines & labels
    y_ticks = [(0.01, "0.01"), (0.1, "0.1"), (1.0, "1"), (10.0, "10"), (100.0, "100")]
    for val, lbl in y_ticks:
        yy = sy(val)
        parts.append(
            f'  <line x1="{x0}" y1="{yy:.2f}" x2="{x1}" y2="{yy:.2f}" stroke="{C_BORDER}" stroke-width="1"/>\n'
            f'  <line x1="{x0-5}" y1="{yy:.2f}" x2="{x0}" y2="{yy:.2f}" stroke="{C_INK_MUTED}" stroke-width="1"/>\n'
            f'  <text x="{x0-10}" y="{yy+4:.2f}" text-anchor="end" class="mono" font-size="11" fill="{C_INK_SEC}">{lbl}</text>\n'
        )

    # Vertical guide lines at the 4 operating points + minor X ticks
    for p_minor in [0.5, 1, 2, 5, 10, 20, 50]:
        xx = sx(p_minor)
        is_major = p_minor in (0.5, 2, 10, 50)
        if is_major:
            parts.append(
                f'  <line x1="{xx:.2f}" y1="{y0}" x2="{xx:.2f}" y2="{y1}" stroke="{C_BORDER}" stroke-width="1" stroke-dasharray="3,4"/>\n'
                f'  <line x1="{xx:.2f}" y1="{y1}" x2="{xx:.2f}" y2="{y1+6}" stroke="{C_INK}" stroke-width="1.2"/>\n'
                f'  <text x="{xx:.2f}" y="{y1+22}" text-anchor="middle" class="mono" font-size="11.5" font-weight="600" fill="{C_INK}">{p_minor:g}%</text>\n'
            )
        else:
            parts.append(
                f'  <line x1="{xx:.2f}" y1="{y1}" x2="{xx:.2f}" y2="{y1+4}" stroke="{C_INK_MUTED}" stroke-width="1"/>\n'
                f'  <text x="{xx:.2f}" y="{y1+20}" text-anchor="middle" class="mono" font-size="10" fill="{C_INK_MUTED}">{p_minor:g}%</text>\n'
            )

    # Shaded savings region
    parts.append(f'  <path d="{area_path}" fill="url(#saveGrad)"/>\n')

    # Policy A horizontal line (20.61 Mbps)
    parts.append(
        f'  <line x1="{x0}" y1="{ya:.2f}" x2="{x1}" y2="{ya:.2f}" stroke="{C_INK}" stroke-width="2.2" stroke-dasharray="9,5"/>\n'
        f'  <rect x="{x0+10}" y="{ya-24:.2f}" width="246" height="20" rx="4" fill="{C_WHITE}" fill-opacity="0.94"/>\n'
        f'  <text x="{x0+15}" y="{ya-10:.2f}" class="sans" font-size="11.5" font-weight="700" fill="{C_INK}">'
        f'A · Continuous streaming (H.265 + PCM)</text>\n'
        f'  <rect x="{x1-92}" y="{ya-24:.2f}" width="84" height="20" rx="4" fill="{C_INK}"/>\n'
        f'  <text x="{x1-50}" y="{ya-10:.2f}" text-anchor="middle" class="mono" font-size="11" font-weight="700" fill="{C_WHITE}">20.61 Mbps</text>\n'
    )

    # Policy B horizontal line (7.81 Mbps)
    yb = sy(pol_b)
    parts.append(
        f'  <line x1="{x0}" y1="{yb:.2f}" x2="{x1}" y2="{yb:.2f}" stroke="{C_ORANGE}" stroke-width="2.2" stroke-dasharray="6,4"/>\n'
        f'  <rect x="{x0+10}" y="{yb-24:.2f}" width="246" height="20" rx="4" fill="{C_WHITE}" fill-opacity="0.94"/>\n'
        f'  <text x="{x0+15}" y="{yb-10:.2f}" class="sans" font-size="11.5" font-weight="700" fill="{C_ORANGE}">'
        f'B · Fixed sampling (1 FPS + PCM audio)</text>\n'
        f'  <rect x="{x1-86}" y="{yb-24:.2f}" width="78" height="20" rx="4" fill="{C_ORANGE}"/>\n'
        f'  <text x="{x1-47}" y="{yb-10:.2f}" text-anchor="middle" class="mono" font-size="11" font-weight="700" fill="{C_WHITE}">7.81 Mbps</text>\n'
    )

    # Idle heartbeat subtle baseline reference (0.016 Mbps)
    yh = sy(0.016)
    parts.append(
        f'  <line x1="{x0}" y1="{yh:.2f}" x2="{x1}" y2="{yh:.2f}" stroke="{C_INK_MUTED}" stroke-width="1" stroke-dasharray="2,4"/>\n'
        f'  <text x="{x1-10}" y="{yh-5:.2f}" text-anchor="end" class="mono" font-size="9.5" fill="{C_INK_MUTED}">'
        f'Idle JSON heartbeat floor: 0.016 Mbps (2 KB/s)</text>\n'
    )

    # Policy C smooth curve
    parts.append(
        f'  <path d="{curve_path}" fill="none" stroke="{C_BLUE}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>\n'
    )

    # Policy C inline legend box (bottom-right area, clean white card)
    parts.append(
        f'  <rect x="526" y="362" width="376" height="48" rx="6" fill="{C_WHITE}" stroke="{C_BLUE_BORDER}" stroke-width="1.2"/>\n'
        f'  <line x1="540" y1="379" x2="564" y2="379" stroke="{C_BLUE}" stroke-width="3" stroke-linecap="round"/>\n'
        f'  <circle cx="552" cy="379" r="4" fill="{C_WHITE}" stroke="{C_BLUE}" stroke-width="2.2"/>\n'
        f'  <text x="572" y="383" class="sans" font-size="11.5" font-weight="700" fill="{C_BLUE_DARK}">'
        f'C · Event-triggered (full-evidence profile)</text>\n'
        f'  <text x="540" y="400" class="mono" font-size="10.2" fill="{C_INK_SEC}">'
        f'R(p) = (1 − p) × 0.016 + p × 5.65 Mbps</text>\n'
    )

    # Data point markers + clean callout tags
    for p_pct, val, val_lbl, red_lbl, pos in points:
        px = sx(p_pct)
        py = sy(policy_c(p_pct))

        # Outer halo + crisp marker
        parts.append(
            f'  <circle cx="{px:.2f}" cy="{py:.2f}" r="8" fill="{C_BLUE}" fill-opacity="0.14"/>\n'
            f'  <circle cx="{px:.2f}" cy="{py:.2f}" r="5" fill="{C_WHITE}" stroke="{C_BLUE}" stroke-width="2.6"/>\n'
        )

        bw, bh = 104, 34
        if pos == "above":
            bx = px - bw / 2.0 - 12.0
            by = py - bh - 14.0
            # Keep inside plot bounds
            bx = max(x0 + 6, min(x1 - bw - 6, bx))
            parts.append(
                f'  <line x1="{px:.2f}" y1="{py-6:.2f}" x2="{bx+bw/2:.2f}" y2="{by+bh:.2f}" stroke="{C_BLUE_BORDER}" stroke-width="1.2"/>\n'
            )
        else:
            bx = px - bw / 2.0
            by = py + 15.0
            bx = max(x0 + 6, min(x1 - bw - 6, bx))
            parts.append(
                f'  <line x1="{px:.2f}" y1="{py+5:.2f}" x2="{bx+bw/2:.2f}" y2="{by:.2f}" stroke="{C_BLUE_BORDER}" stroke-width="1.2"/>\n'
            )

        parts.append(
            f'  <rect x="{bx:.2f}" y="{by:.2f}" width="{bw}" height="{bh}" rx="5" fill="{C_WHITE}" stroke="{C_BLUE}" stroke-width="1.2"/>\n'
            f'  <text x="{bx+bw/2:.2f}" y="{by+14.5:.2f}" text-anchor="middle" class="mono" font-size="11.5" font-weight="700" fill="{C_INK}">{val_lbl}</text>\n'
            f'  <text x="{bx+bw/2:.2f}" y="{by+27.5:.2f}" text-anchor="middle" class="sans" font-size="9.5" font-weight="600" fill="{C_GREEN_DARK}">{red_lbl}</text>\n'
        )

    # Axis titles
    parts.append(
        f'  <text x="{(x0+x1)/2:.1f}" y="488" text-anchor="middle" class="sans" font-size="12.5" font-weight="700" fill="{C_INK}">'
        f'Anomaly share p (%, log scale)</text>\n'
        f'  <text x="28" y="{(y0+y1)/2:.1f}" text-anchor="middle" class="sans" font-size="12.5" font-weight="700" fill="{C_INK}" '
        f'transform="rotate(-90 28 {(y0+y1)/2:.1f})">Upstream bandwidth (Mbps, log scale)</text>\n'
    )

    # Bottom epistemic separation footnote
    parts.append(
        f'  <text x="28" y="522" class="sans" font-size="10.2" fill="{C_INK_MUTED}">'
        f'Note: Policy C shows the modelled full-evidence escalation profile (4 ROI crops @ 5 FPS + scalar audio descriptors). '
        f'Phase-0 light-profile runs are kept separate (see Fig. 4).</text>\n'
    )

    parts.append("</svg>\n")
    return "".join(parts)


# ---------------------------------------------------------------------------
# Figure 5: Edge-to-server architecture diagram (Modern Icon-Tile Style)
# ---------------------------------------------------------------------------

def build_fig5() -> str:
    w, h = 1220, 520

    # Clean palette tuned to modern icon-tile architecture diagrams
    c_frame = "#475569"
    c_line = "#334155"
    c_sub = "#64748B"

    defs = f"""    <filter id="tileShadow" x="-15%" y="-15%" width="130%" height="140%">
      <feDropShadow dx="0" dy="3" stdDeviation="3.5" flood-color="#0F172A" flood-opacity="0.12"/>
    </filter>
    <filter id="softShadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#0F172A" flood-opacity="0.06"/>
    </filter>
    <linearGradient id="gAmber" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#F59E0B"/>
      <stop offset="100%" stop-color="#D97706"/>
    </linearGradient>
    <linearGradient id="gOrange" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#F97316"/>
      <stop offset="100%" stop-color="#EA580C"/>
    </linearGradient>
    <linearGradient id="gSky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#0284C7"/>
    </linearGradient>
    <linearGradient id="gBlue" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="100%" stop-color="#2563EB"/>
    </linearGradient>
    <linearGradient id="gIndigo" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4F46E5"/>
      <stop offset="100%" stop-color="#3730A3"/>
    </linearGradient>
    <linearGradient id="gTeal" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#14B8A6"/>
      <stop offset="100%" stop-color="#0F766E"/>
    </linearGradient>
    <linearGradient id="gGreen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#22C55E"/>
      <stop offset="100%" stop-color="#15803D"/>
    </linearGradient>
    <linearGradient id="gNavy" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#334155"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
    <linearGradient id="gSlate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#94A3B8"/>
      <stop offset="100%" stop-color="#64748B"/>
    </linearGradient>
    <marker id="arrDark" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="{c_line}"/>
    </marker>"""

    def icon_tile(
        cx: float,
        cy: float,
        grad_id: str,
        icon_svg: str,
        title: str,
        subtitle: str = "",
        title2: str = "",
        size: float = 54.0,
    ) -> str:
        x = cx - size / 2.0
        y = cy - size / 2.0
        out = [
            f'  <rect x="{x:.1f}" y="{y:.1f}" width="{size:.1f}" height="{size:.1f}" rx="12" fill="url(#{grad_id})" filter="url(#tileShadow)"/>\n',
            f'  <g transform="translate({cx:.1f},{cy:.1f})">{icon_svg}</g>\n',
            f'  <text x="{cx:.1f}" y="{y + size + 18:.1f}" text-anchor="middle" class="sans" font-size="12" font-weight="600" fill="{C_INK}">{escape(title)}</text>\n',
        ]
        next_y = y + size + 33.5
        if title2:
            out.append(
                f'  <text x="{cx:.1f}" y="{next_y:.1f}" text-anchor="middle" class="sans" font-size="12" font-weight="600" fill="{C_INK}">{escape(title2)}</text>\n'
            )
            next_y += 15.0
        if subtitle:
            out.append(
                f'  <text x="{cx:.1f}" y="{next_y:.1f}" text-anchor="middle" class="sans" font-size="10.5" fill="{c_sub}">{escape(subtitle)}</text>\n'
            )
        return "".join(out)

    # Crisp white stroke icons centered around (0, 0)
    ico_cam = (
        '<rect x="-14" y="-8" width="19" height="16" rx="3" fill="none" stroke="#fff" stroke-width="2.1"/>'
        '<polygon points="5,-4 14,-9 14,9 5,4" fill="none" stroke="#fff" stroke-width="2.1" stroke-linejoin="round"/>'
    )
    ico_mic = (
        '<rect x="-5" y="-14" width="10" height="16" rx="5" fill="none" stroke="#fff" stroke-width="2.1"/>'
        '<path d="M -10 -1 A 10 10 0 0 0 10 -1 M 0 9 L 0 14 M -6 14 L 6 14" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/>'
    )
    ico_sync = (
        '<circle cx="0" cy="0" r="12" fill="none" stroke="#fff" stroke-width="2.1"/>'
        '<path d="M 0 -7 L 0 0 L 5 3" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    ico_wave = (
        '<path d="M -13 0 L -9 0 L -6 -10 L -2 11 L 3 -12 L 7 8 L 10 0 L 13 0" '
        'fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    ico_trust = (
        '<path d="M 0 -13 L 11 -8 L 11 1 C 11 8 5 12 0 14 C -5 12 -11 8 -11 1 L -11 -8 Z" '
        'fill="none" stroke="#fff" stroke-width="2.1" stroke-linejoin="round"/>'
        '<path d="M -4.5 1 L -1 4.5 L 5.5 -3" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    ico_gate = (
        '<rect x="-12" y="-11" width="24" height="7" rx="2" fill="none" stroke="#fff" stroke-width="2"/>'
        '<rect x="-12" y="-1" width="16" height="6" rx="2" fill="none" stroke="#fff" stroke-width="2"/>'
        '<path d="M -12 10 L 6 10 M 7 7 L 12 10 L 7 13" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    ico_json = (
        '<path d="M -6 -12 L 5 -12 L 11 -6 L 11 12 L -11 12 L -11 -12 Z" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>'
        '<path d="M 5 -12 L 5 -6 L 11 -6" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>'
        '<line x1="-6" y1="0" x2="6" y2="0" stroke="#fff" stroke-width="2" stroke-linecap="round"/>'
        '<line x1="-6" y1="5" x2="3" y2="5" stroke="#fff" stroke-width="2" stroke-linecap="round"/>'
    )
    ico_blur = (
        '<rect x="-13" y="-10" width="26" height="20" rx="3" fill="none" stroke="#fff" stroke-width="2"/>'
        '<circle cx="-5" cy="-3" r="3" fill="none" stroke="#fff" stroke-width="1.9"/>'
        '<path d="M -12 8 L -3 1 L 2 5 L 7 0 L 12 8" fill="none" stroke="#fff" stroke-width="1.9" stroke-linejoin="round"/>'
        '<line x1="-8" y1="-13" x2="8" y2="13" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/>'
    )
    ico_server = (
        '<rect x="-13" y="-11" width="26" height="9" rx="2.5" fill="none" stroke="#fff" stroke-width="2"/>'
        '<rect x="-13" y="2" width="26" height="9" rx="2.5" fill="none" stroke="#fff" stroke-width="2"/>'
        '<circle cx="-8" cy="-6.5" r="1.4" fill="#fff"/>'
        '<circle cx="-8" cy="6.5" r="1.4" fill="#fff"/>'
        '<line x1="-3" y1="-6.5" x2="8" y2="-6.5" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>'
        '<line x1="-3" y1="6.5" x2="8" y2="6.5" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>'
    )
    ico_plc = (
        '<rect x="-12" y="-12" width="24" height="24" rx="4" fill="none" stroke="#fff" stroke-width="2"/>'
        '<circle cx="0" cy="0" r="4.5" fill="none" stroke="#fff" stroke-width="2"/>'
        '<path d="M 0 -9 L 0 -5 M 0 5 L 0 9 M -9 0 L -5 0 M 5 0 L 9 0" stroke="#fff" stroke-width="2" stroke-linecap="round"/>'
    )

    parts = [_svg_open(w, h, defs)]

    # =========================================================================
    # 1. PASSIVE SENSORS (Left dashed container: x=26..176, y=38..348)
    # =========================================================================
    parts.append(
        f'  <rect x="26" y="38" width="150" height="310" rx="10" fill="{C_WHITE}" stroke="#EA580C" stroke-width="1.3" stroke-dasharray="5,4"/>\n'
        # Layer header pill
        f'  <rect x="38" y="27" width="114" height="22" rx="6" fill="#FFF7ED" stroke="#FDBA74" stroke-width="1"/>\n'
        f'  <text x="95" y="42" text-anchor="middle" class="sans" font-size="11.5" font-weight="600" fill="#C2410C">Passive Sensors</text>\n'
    )
    parts.append(icon_tile(101, 114, "gOrange", ico_cam, "PTP Cameras", "1080p RTSP"))
    parts.append(icon_tile(101, 250, "gAmber", ico_mic, "I2S Microphones", "48 kHz PCM"))

    # =========================================================================
    # 2. NVIDIA JETSON EDGE NODE (Center solid outer container: x=216..776, y=24..364)
    # =========================================================================
    parts.append(
        f'  <rect x="216" y="24" width="560" height="340" rx="12" fill="{C_WHITE}" stroke="{c_frame}" stroke-width="1.3" filter="url(#softShadow)"/>\n'
        f'  <text x="236" y="54" class="sans" font-size="16" font-weight="700" fill="{C_INK}">NVIDIA Jetson</text>\n'
        f'  <text x="358" y="54" class="sans" font-size="11.5" font-weight="500" fill="{c_sub}">Edge Node · ROS 2</text>\n'
    )

    # Mandatory Boundary #1: Dashed blue box inside Jetson "Raw media stays in RAM"
    parts.append(
        f'  <rect x="234" y="76" width="524" height="236" rx="10" fill="#F8FBFF" stroke="{C_BLUE}" stroke-width="1.4" stroke-dasharray="5,4"/>\n'
        # Clean top-left header chip on the dashed RAM boundary
        f'  <rect x="248" y="65" width="182" height="23" rx="6" fill="{C_BLUE_SOFT}" stroke="{C_BLUE_BORDER}" stroke-width="1"/>\n'
        # Minimal lock icon
        f'  <rect x="258" y="74.5" width="9" height="7" rx="1.5" fill="none" stroke="{C_BLUE_DARK}" stroke-width="1.5"/>\n'
        f'  <path d="M 260 74.5 L 260 72.5 A 2.5 2.5 0 0 1 265 72.5 L 265 74.5" fill="none" stroke="{C_BLUE_DARK}" stroke-width="1.5"/>\n'
        f'  <text x="274" y="80.5" class="sans" font-size="11.5" font-weight="600" fill="{C_BLUE_DARK}">Raw media stays in RAM</text>\n'
        # Subtle bottom caption inside Jetson
        f'  <text x="496" y="344" text-anchor="middle" class="sans" font-size="11" fill="{c_sub}">'
        f'No raw video or PCM audio leaves volatile memory</text>\n'
    )

    # Four Jetson Stages (Icon Tiles flowing Left -> Right)
    stage_xs = [300, 430, 560, 690]
    stage_y = 178

    parts.append(icon_tile(stage_xs[0], stage_y, "gSky", ico_sync, "Time Sync", "PTP & I2S"))
    parts.append(icon_tile(stage_xs[1], stage_y, "gBlue", ico_wave, "Acoustic Wake-Up", "DSP · 3 FPS"))
    parts.append(icon_tile(stage_xs[2], stage_y, "gIndigo", ico_trust, "Rate Control", "15 FPS", title2="& Sensor Trust"))
    parts.append(icon_tile(stage_xs[3], stage_y, "gTeal", ico_gate, "Ring Buffer", "Pre-fault · Blur", title2="& Gate"))

    # Horizontal arrows between the 4 stages
    for i in range(3):
        x_start = stage_xs[i] + 31
        x_end = stage_xs[i + 1] - 32
        parts.append(
            f'  <line x1="{x_start}" y1="{stage_y}" x2="{x_end}" y2="{stage_y}" stroke="{c_line}" stroke-width="1.5" marker-end="url(#arrDark)"/>\n'
        )

    # Clean orthogonal arrows from Passive Sensors -> Stage 1 (Time Sync)
    parts.append(
        f'  <path d="M 128 114 L 196 114 L 196 168 L 268 168" fill="none" stroke="{c_line}" stroke-width="1.4" marker-end="url(#arrDark)"/>\n'
        f'  <path d="M 128 250 L 196 250 L 196 188 L 268 188" fill="none" stroke="{c_line}" stroke-width="1.4" marker-end="url(#arrDark)"/>\n'
    )

    # =========================================================================
    # 3. GATED OUTPUTS (Dashed emerald container: x=818..986, y=38..348)
    # =========================================================================
    parts.append(
        f'  <rect x="818" y="38" width="168" height="310" rx="10" fill="{C_WHITE}" stroke="{C_GREEN}" stroke-width="1.3" stroke-dasharray="5,4"/>\n'
        f'  <rect x="830" y="27" width="102" height="22" rx="6" fill="{C_GREEN_SOFT}" stroke="{C_GREEN_BORDER}" stroke-width="1"/>\n'
        f'  <text x="881" y="42" text-anchor="middle" class="sans" font-size="11.5" font-weight="600" fill="{C_GREEN_DARK}">Gated Output</text>\n'
    )
    parts.append(icon_tile(902, 114, "gGreen", ico_json, "JSON Advisory", "Read-only (~600 B)"))
    parts.append(icon_tile(902, 250, "gBlue", ico_blur, "Blurred Keyframes", "Person-redacted"))

    # Arrows from Stage 4 (Ring Buffer & Gate) -> Gated Outputs
    parts.append(
        f'  <path d="M 717 168 L 796 168 L 796 114 L 870 114" fill="none" stroke="{c_line}" stroke-width="1.4" marker-end="url(#arrDark)"/>\n'
        f'  <path d="M 717 188 L 796 188 L 796 250 L 870 250" fill="none" stroke="{c_line}" stroke-width="1.4" marker-end="url(#arrDark)"/>\n'
    )

    # =========================================================================
    # 4. CENTRAL AI SERVER (Right solid container: x=1028..1194, y=24..364)
    # =========================================================================
    parts.append(
        f'  <rect x="1028" y="24" width="166" height="340" rx="12" fill="{C_WHITE}" stroke="{c_frame}" stroke-width="1.3" filter="url(#softShadow)"/>\n'
        f'  <text x="1111" y="54" text-anchor="middle" class="sans" font-size="15.5" font-weight="700" fill="{C_INK}">AI Server</text>\n'
        f'  <text x="1111" y="72" text-anchor="middle" class="sans" font-size="11" fill="{c_sub}">Central Offload</text>\n'
        # Inner dashed zone like reference Dashboard card
        f'  <rect x="1044" y="92" width="134" height="202" rx="10" fill="#F8FAFC" stroke="{C_BORDER_STRONG}" stroke-width="1.2" stroke-dasharray="4,3"/>\n'
    )
    parts.append(icon_tile(1111, 174, "gNavy", ico_server, "Situation Analysis", "Logs & planning"))

    # Clean bottom summary pill inside AI Server
    parts.append(
        f'  <rect x="1044" y="310" width="134" height="34" rx="7" fill="{C_GREEN_SOFT}" stroke="{C_GREEN_BORDER}" stroke-width="1"/>\n'
        f'  <text x="1111" y="331" text-anchor="middle" class="sans" font-size="11" font-weight="600" fill="{C_GREEN_DARK}">Gated traffic only</text>\n'
    )

    # Arrows from Gated Outputs -> Central AI Server
    parts.append(
        f'  <path d="M 929 114 L 1007 114 L 1007 164 L 1079 164" fill="none" stroke="{c_line}" stroke-width="1.4" marker-end="url(#arrDark)"/>\n'
        f'  <path d="M 929 250 L 1007 250 L 1007 184 L 1079 184" fill="none" stroke="{c_line}" stroke-width="1.4" marker-end="url(#arrDark)"/>\n'
    )

    # =========================================================================
    # 5. MANDATORY BOUNDARY #2: NO WRITE TO PLC / CONTROLLER (Bottom)
    # =========================================================================
    # Crisp red dashed isolation line spanning under edge node
    parts.append(
        f'  <line x1="216" y1="406" x2="776" y2="406" stroke="{C_RED}" stroke-width="1.5" stroke-dasharray="6,4"/>\n'
        # Blocked vertical stub from Jetson down to barrier
        f'  <line x1="496" y1="364" x2="496" y2="390" stroke="{C_RED}" stroke-width="1.4" stroke-dasharray="3,3"/>\n'
        # Clean pill centered on the red barrier
        f'  <rect x="358" y="391" width="276" height="30" rx="15" fill="{C_RED_SOFT}" stroke="{C_RED}" stroke-width="1.3"/>\n'
        f'  <circle cx="378" cy="406" r="7.5" fill="none" stroke="{C_RED}" stroke-width="1.8"/>\n'
        f'  <line x1="373" y1="401" x2="383" y2="411" stroke="{C_RED}" stroke-width="1.8"/>\n'
        f'  <text x="506" y="410.5" text-anchor="middle" class="sans" font-size="12" font-weight="600" fill="{C_RED}">No write to PLC / controller</text>\n'
    )

    # Untouched Robot Controller / Safety PLC card below barrier
    parts.append(
        f'  <rect x="310" y="436" width="372" height="68" rx="10" fill="#F8FAFC" stroke="{C_BORDER_STRONG}" stroke-width="1.2" stroke-dasharray="4,3"/>\n'
        f'  <rect x="328" y="447" width="46" height="46" rx="10" fill="url(#gSlate)" filter="url(#tileShadow)"/>\n'
        f'  <g transform="translate(351,470) scale(0.85)">{ico_plc}</g>\n'
        f'  <text x="390" y="466" class="sans" font-size="13" font-weight="600" fill="{C_INK}">Robot Controller &amp; Safety PLC</text>\n'
        f'  <text x="390" y="485" class="sans" font-size="11" fill="{c_sub}">Existing machine untouched · Read-only retrofit</text>\n'
    )

    parts.append("</svg>\n")
    return "".join(parts)


# ---------------------------------------------------------------------------
# Figure 6: Roadmap Gantt Chart (4-week sprint + Leipzig trials)
# ---------------------------------------------------------------------------

def build_fig6() -> str:
    w, h = 1180, 520

    # Layout coordinates
    left_x0 = 24.0
    label_w = 278.0

    # Stage 1 panel: Mar 8 (day 0) to Apr 7 inclusive (day 31)
    s1_x0 = 312.0
    s1_x1 = 870.0   # width = 558 px -> 18.0 px/day!
    s1_days = 31.0

    # Break zone: 870 .. 922 (52 px)
    # Stage 2 panel: Sep 20 (day 0) to Oct 1 inclusive (day 12)
    s2_x0 = 922.0
    s2_x1 = 1138.0  # width = 216 px -> 18.0 px/day (EXACT SAME SCALE!)
    s2_days = 12.0

    def x_s1(day: float) -> float:
        return s1_x0 + (day / s1_days) * (s1_x1 - s1_x0)

    def x_s2(day: float) -> float:
        return s2_x0 + (day / s2_days) * (s2_x1 - s2_x0)

    grid_top = 136.0
    row_h = 64.0
    n_rows = 5
    grid_bot = grid_top + n_rows * row_h  # 456.0

    defs = f"""    <pattern id="hatchEid" width="8" height="8" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
      <rect width="8" height="8" fill="{C_AMBER_SOFT}"/>
      <line x1="0" y1="0" x2="0" y2="8" stroke="{C_AMBER}" stroke-opacity="0.28" stroke-width="2"/>
    </pattern>
    <pattern id="hatchMid" width="8" height="8" patternTransform="rotate(-45 0 0)" patternUnits="userSpaceOnUse">
      <rect width="8" height="8" fill="{C_RED_SOFT}"/>
      <line x1="0" y1="0" x2="0" y2="8" stroke="{C_RED}" stroke-opacity="0.24" stroke-width="2"/>
    </pattern>"""

    parts = [_svg_open(w, h, defs)]

    # Header
    parts.append(
        f'  <text x="24" y="34" class="sans" font-size="17" font-weight="700" fill="{C_INK}">'
        f'Project Roadmap: Four-Week Concept Sprint &amp; Leipzig Hardware Trials (2027)</text>\n'
        f'  <text x="24" y="54" class="sans" font-size="11.5" fill="{C_INK_SEC}">'
        f'Container-identical ROS 2 simulation sprint (Mar 8 – Apr 7) followed by Jetson + desk robot arm validation in Leipzig (Sep 20 – Oct 1)</text>\n'
    )

    # Legend (top-right)
    parts.append(
        f'  <rect x="854" y="18" width="14" height="12" rx="2" fill="url(#hatchEid)" stroke="{C_AMBER}" stroke-width="1"/>\n'
        f'  <text x="873" y="28" class="sans" font-size="10" fill="{C_INK_SEC}">Eid break</text>\n'
        f'  <rect x="932" y="18" width="14" height="12" rx="2" fill="url(#hatchMid)" stroke="{C_RED}" stroke-width="1"/>\n'
        f'  <text x="951" y="28" class="sans" font-size="10" fill="{C_INK_SEC}">Midterms</text>\n'
        f'  <polygon points="1018,17 1025,24 1018,31 1011,24" fill="{C_ORANGE}" stroke="{C_WHITE}" stroke-width="1.2"/>\n'
        f'  <text x="1031" y="28" class="sans" font-size="10" font-weight="600" fill="{C_INK}">Milestone / Deliverable</text>\n'
    )

    # Stage headers
    parts.append(
        f'  <rect x="{s1_x0}" y="72" width="{s1_x1-s1_x0}" height="28" rx="6" fill="{C_BLUE_SOFT}" stroke="{C_BLUE_BORDER}" stroke-width="1"/>\n'
        f'  <text x="{(s1_x0+s1_x1)/2:.1f}" y="90" text-anchor="middle" class="sans" font-size="11.5" font-weight="700" fill="{C_BLUE_DARK}">'
        f'Stage 1 · Concept Sprint (Mar 8 – Apr 7, 2027 · ROS 2 / Gazebo Simulation)</text>\n'
        f'  <rect x="{s2_x0}" y="72" width="{s2_x1-s2_x0}" height="28" rx="6" fill="{C_GREEN_SOFT}" stroke="{C_GREEN_BORDER}" stroke-width="1"/>\n'
        f'  <text x="{(s2_x0+s2_x1)/2:.1f}" y="90" text-anchor="middle" class="sans" font-size="11.5" font-weight="700" fill="{C_GREEN_DARK}">'
        f'Stage 2 · Leipzig Trials</text>\n'
        f'  <text x="24" y="124" class="sans" font-size="11" font-weight="700" fill="{C_INK_SEC}">WORKSTREAM / ACTIVITY</text>\n'
    )

    # Timeline frames
    parts.append(
        f'  <rect x="{s1_x0}" y="{grid_top}" width="{s1_x1-s1_x0}" height="{grid_bot-grid_top}" fill="{C_WHITE}" stroke="{C_BORDER_STRONG}" stroke-width="1"/>\n'
        f'  <rect x="{s2_x0}" y="{grid_top}" width="{s2_x1-s2_x0}" height="{grid_bot-grid_top}" fill="{C_WHITE}" stroke="{C_BORDER_STRONG}" stroke-width="1"/>\n'
    )

    # Alternating subtle row fills
    for r in range(n_rows):
        ry = grid_top + r * row_h
        if r % 2 == 1:
            parts.append(
                f'  <rect x="{left_x0}" y="{ry}" width="{label_w}" height="{row_h}" fill="{C_BG_SUBTLE}"/>\n'
                f'  <rect x="{s1_x0+1}" y="{ry}" width="{s1_x1-s1_x0-2}" height="{row_h}" fill="{C_BG_SUBTLE}" fill-opacity="0.7"/>\n'
                f'  <rect x="{s2_x0+1}" y="{ry}" width="{s2_x1-s2_x0-2}" height="{row_h}" fill="{C_BG_SUBTLE}" fill-opacity="0.7"/>\n'
            )
        if r > 0:
            parts.append(
                f'  <line x1="{left_x0}" y1="{ry}" x2="{s1_x1}" y2="{ry}" stroke="{C_BORDER}" stroke-width="1"/>\n'
                f'  <line x1="{s2_x0}" y1="{ry}" x2="{s2_x1}" y2="{ry}" stroke="{C_BORDER}" stroke-width="1"/>\n'
            )

    # Shaded academic calendar windows in Stage 1:
    # Eid break: Mar 10 (day 2) to Mar 16 inclusive (day 9)
    eid_x0, eid_x1 = x_s1(2), x_s1(9)
    parts.append(
        f'  <rect x="{eid_x0:.1f}" y="{grid_top}" width="{eid_x1-eid_x0:.1f}" height="{grid_bot-grid_top}" fill="url(#hatchEid)" stroke="{C_AMBER}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3,3"/>\n'
        f'  <rect x="{(eid_x0+eid_x1)/2-64:.1f}" y="106" width="128" height="20" rx="4" fill="{C_AMBER_SOFT}" stroke="{C_AMBER}" stroke-width="0.9"/>\n'
        f'  <text x="{(eid_x0+eid_x1)/2:.1f}" y="119.5" text-anchor="middle" class="sans" font-size="9.5" font-weight="700" fill="{C_AMBER}">Eid break (10–16 Mar)</text>\n'
    )

    # Midterms: Mar 29 (day 21) to Apr 2 inclusive (day 26)
    mid_x0, mid_x1 = x_s1(21), x_s1(26)
    parts.append(
        f'  <rect x="{mid_x0:.1f}" y="{grid_top}" width="{mid_x1-mid_x0:.1f}" height="{grid_bot-grid_top}" fill="url(#hatchMid)" stroke="{C_RED}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3,3"/>\n'
        f'  <rect x="{(mid_x0+mid_x1)/2-70:.1f}" y="106" width="140" height="20" rx="4" fill="{C_RED_SOFT}" stroke="{C_RED}" stroke-width="0.9"/>\n'
        f'  <text x="{(mid_x0+mid_x1)/2:.1f}" y="119.5" text-anchor="middle" class="sans" font-size="9.5" font-weight="700" fill="{C_RED}">Midterms (29 Mar–2 Apr)</text>\n'
    )

    # Vertical date gridlines + bottom date ticks (Stage 1)
    s1_ticks = [
        (0, "Mar 8"),
        (8, "Mar 16"),
        (15, "Mar 23"),
        (22, "Mar 30"),
        (31, "Apr 7"),
    ]
    for d, lbl in s1_ticks:
        xx = x_s1(d)
        parts.append(
            f'  <line x1="{xx:.1f}" y1="{grid_top}" x2="{xx:.1f}" y2="{grid_bot}" stroke="{C_BORDER}" stroke-width="1"/>\n'
            f'  <line x1="{xx:.1f}" y1="{grid_bot}" x2="{xx:.1f}" y2="{grid_bot+5}" stroke="{C_INK_SEC}" stroke-width="1.2"/>\n'
            f'  <text x="{xx:.1f}" y="{grid_bot+19}" text-anchor="middle" class="mono" font-size="10.5" font-weight="600" fill="{C_INK}">{lbl}</text>\n'
        )

    # Vertical date gridlines + bottom date ticks (Stage 2)
    s2_ticks = [
        (0, "Sep 20"),
        (6, "Sep 26"),
        (12, "Oct 1"),
    ]
    for d, lbl in s2_ticks:
        xx = x_s2(d)
        parts.append(
            f'  <line x1="{xx:.1f}" y1="{grid_top}" x2="{xx:.1f}" y2="{grid_bot}" stroke="{C_BORDER}" stroke-width="1"/>\n'
            f'  <line x1="{xx:.1f}" y1="{grid_bot}" x2="{xx:.1f}" y2="{grid_bot+5}" stroke="{C_INK_SEC}" stroke-width="1.2"/>\n'
            f'  <text x="{xx:.1f}" y="{grid_bot+19}" text-anchor="middle" class="mono" font-size="10.5" font-weight="600" fill="{C_INK}">{lbl}</text>\n'
        )

    # Axis break graphic between Stage 1 and Stage 2
    bx_mid = (s1_x1 + s2_x0) / 2.0
    by_mid = (grid_top + grid_bot) / 2.0
    parts.append(
        f'  <line x1="{bx_mid-5:.1f}" y1="{grid_top+8}" x2="{bx_mid-5:.1f}" y2="{grid_bot-8}" stroke="{C_BORDER_STRONG}" stroke-width="1.4" stroke-dasharray="4,4"/>\n'
        f'  <line x1="{bx_mid+5:.1f}" y1="{grid_top+8}" x2="{bx_mid+5:.1f}" y2="{grid_bot-8}" stroke="{C_BORDER_STRONG}" stroke-width="1.4" stroke-dasharray="4,4"/>\n'
        f'  <rect x="{bx_mid-22:.1f}" y="{by_mid-16:.1f}" width="44" height="32" rx="5" fill="{C_WHITE}" stroke="{C_BORDER_STRONG}" stroke-width="1"/>\n'
        f'  <text x="{bx_mid:.1f}" y="{by_mid-2:.1f}" text-anchor="middle" class="mono" font-size="11" font-weight="700" fill="{C_INK_SEC}">//</text>\n'
        f'  <text x="{bx_mid:.1f}" y="{by_mid+11:.1f}" text-anchor="middle" class="sans" font-size="8.5" fill="{C_INK_MUTED}">5.5 mo</text>\n'
    )

    # Rows data: (title, date_sub, activity, stage, d_start, d_end, bar_color, milestone_text, pill_w, label_side)
    rows = [
        (
            "Week 1", "Mar 8 – 15",
            "Lock partner goals, fault rate & BoM; rerun solver",
            1, 0, 8, C_BLUE,
            "Task 1 capacity sheet", 132, "right",
        ),
        (
            "Week 2", "Mar 16 – 22",
            "ROS 2 fusion, in-RAM PII blur & escalation gate",
            1, 8, 15, C_BLUE,
            "Containerised pipeline", 136, "right",
        ),
        (
            "Week 3", "Mar 23 – 29",
            "Simulated fault tests & Policy A–C sweep",
            1, 15, 22, C_BLUE,
            "Data-reduction report", 136, "right",
        ),
        (
            "Week 4", "Mar 30 – Apr 7",
            "Freeze design, Leipzig checklist & final pitch",
            1, 22, 31, "#3B82F6",
            "Final doc & pitch (Apr 7)", 152, "left_below",
        ),
        (
            "Leipzig Trials", "Sep 20 – Oct 1",
            "Jetson + desk robot arm 30-min hardware trials",
            2, 0, 12, C_GREEN,
            "Hardware trial results (Oct 1)", 174, "left_below",
        ),
    ]

    for r_idx, (title, dsub, act, stage, ds, de, color, m_text, pill_w, lside) in enumerate(rows):
        ry = grid_top + r_idx * row_h
        cy = ry + row_h / 2.0

        # Left track label
        badge_fill = C_GREEN_SOFT if stage == 2 else C_BLUE_SOFT
        badge_txt = C_GREEN_DARK if stage == 2 else C_BLUE_DARK
        parts.append(
            f'  <text x="32" y="{ry+25}" class="sans" font-size="12.5" font-weight="700" fill="{C_INK}">{escape(title)}</text>\n'
            f'  <rect x="136" y="{ry+12}" width="92" height="17" rx="4" fill="{badge_fill}"/>\n'
            f'  <text x="182" y="{ry+24}" text-anchor="middle" class="mono" font-size="9" font-weight="600" fill="{badge_txt}">{escape(dsub)}</text>\n'
            f'  <text x="32" y="{ry+45}" class="sans" font-size="10.2" fill="{C_INK_SEC}">{escape(act)}</text>\n'
        )

        # Bar coordinates
        bx0 = x_s1(ds) if stage == 1 else x_s2(ds)
        bx1 = x_s1(de) if stage == 1 else x_s2(de)
        bar_h = 22.0
        bar_y = cy - bar_h / 2.0 - (6.0 if lside == "left_below" else 0.0)

        parts.append(
            f'  <rect x="{bx0+2:.1f}" y="{bar_y:.1f}" width="{(bx1-bx0)-4:.1f}" height="{bar_h:.1f}" rx="5" fill="{color}" fill-opacity="0.88"/>\n'
        )

        # Milestone diamond at bar end (bx1)
        dm_x = bx1 - 2.0
        dm_y = bar_y + bar_h / 2.0
        r_dm = 7.5
        parts.append(
            f'  <polygon points="{dm_x:.1f},{dm_y-r_dm:.1f} {dm_x+r_dm:.1f},{dm_y:.1f} {dm_x:.1f},{dm_y+r_dm:.1f} {dm_x-r_dm:.1f},{dm_y:.1f}" '
            f'fill="{C_ORANGE}" stroke="{C_WHITE}" stroke-width="1.8"/>\n'
        )

        # Milestone label
        if lside == "right":
            px = dm_x + 11.0
            parts.append(
                f'  <rect x="{px:.1f}" y="{dm_y-10:.1f}" width="{pill_w:.1f}" height="20" rx="4" fill="{C_WHITE}" fill-opacity="0.94" stroke="{C_ORANGE_BORDER}" stroke-width="1"/>\n'
                f'  <text x="{px+pill_w/2:.1f}" y="{dm_y+3.8:.1f}" text-anchor="middle" class="sans" font-size="10.5" font-weight="700" fill="{C_INK}">{escape(m_text)}</text>\n'
            )
        else:
            # Placed cleanly right-aligned directly below the bar & diamond
            px = dm_x - pill_w + 4.0
            py = bar_y + bar_h + 5.0
            parts.append(
                f'  <rect x="{px:.1f}" y="{py:.1f}" width="{pill_w:.1f}" height="20" rx="4" fill="{C_WHITE}" fill-opacity="0.96" stroke="{C_ORANGE_BORDER}" stroke-width="1"/>\n'
                f'  <text x="{px+pill_w/2:.1f}" y="{py+13.5:.1f}" text-anchor="middle" class="sans" font-size="10.2" font-weight="700" fill="{C_INK}">{escape(m_text)}</text>\n'
            )

    # Footnote
    parts.append(
        f'  <text x="24" y="502" class="sans" font-size="10.2" fill="{C_INK_MUTED}">'
        f'Note: Weeks 1–2 leverage ITB lecture-free Eid break (10–16 Mar); Week 4 scope is kept light during midterms (29 Mar–2 Apr). '
        f'Both timeline panels share an identical 18 px/day horizontal scale.</text>\n'
    )

    parts.append("</svg>\n")
    return "".join(parts)


# ---------------------------------------------------------------------------
# High-DPI PNG rendering via headless Chrome
# ---------------------------------------------------------------------------

def render_svg_to_png(svg_path: Path, png_path: Path, width: int, height: int, scale: int = 3) -> None:
    chrome = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
    if not chrome.exists():
        chrome = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    if not chrome.exists():
        raise FileNotFoundError("Neither Chrome nor Edge found for headless PNG export.")

    html_path = svg_path.with_suffix(".render.html")
    svg_text = svg_path.read_text(encoding="utf-8")
    font_file = Path.home() / "AppData/Local/Microsoft/Windows/Fonts/GoogleSansFlex-VariableFont_GRAD,ROND,opsz,slnt,wdth,wght.ttf"
    font_css = ""
    if font_file.exists():
        font_uri = font_file.resolve().as_uri()
        font_css = (
            f"@font-face{{font-family:'Google Sans Flex';src:url('{font_uri}') format('truetype');"
            f"font-weight:100 900;font-style:normal;}}"
        )
    html = (
        "<!doctype html><html><head><meta charset='utf-8'>"
        f"<style>{font_css}html,body{{margin:0;padding:0;background:#fff;overflow:hidden;}}"
        f"svg{{display:block;width:{width}px;height:{height}px;}}</style>"
        f"</head><body>{svg_text}</body></html>"
    )
    html_path.write_text(html, encoding="utf-8")

    try:
        cmd = [
            str(chrome),
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            f"--force-device-scale-factor={scale}",
            f"--window-size={width},{height}",
            f"--screenshot={png_path}",
            html_path.resolve().as_uri(),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0 or not png_path.exists():
            raise RuntimeError(f"Headless render failed ({res.returncode}): {res.stderr}")

        # Verify exact target pixel dimensions
        with Image.open(png_path) as im:
            expected = (width * scale, height * scale)
            if im.size != expected:
                im = im.crop((0, 0, min(im.width, expected[0]), min(im.height, expected[1])))
                im.save(png_path)
    finally:
        html_path.unlink(missing_ok=True)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        ("fig2_bandwidth_curve", build_fig2, 960, 540),
        ("fig5_architecture", build_fig5, 1220, 520),
        ("fig6_roadmap_gantt", build_fig6, 1180, 520),
    ]
    for stem, builder, w, h in specs:
        svg_path = OUT_DIR / f"{stem}.svg"
        png_path = OUT_DIR / f"{stem}.png"
        svg_path.write_text(builder(), encoding="utf-8")
        render_svg_to_png(svg_path, png_path, w, h, scale=3)
        with Image.open(png_path) as im:
            print(f"Generated {svg_path.name} + {png_path.name} ({im.size[0]}x{im.size[1]} px)")


if __name__ == "__main__":
    main()
