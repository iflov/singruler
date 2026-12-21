"""Standalone SVG vowel chart for the recording-level formant estimate."""
from __future__ import annotations

import math
import xml.etree.ElementTree as ET

from .formant_analysis import FormantEstimate


# Approximate reference coordinates from the local synthetic-vowel probe.
# They are illustrations, not normative measured human vowel values.
REFERENCE_VOWELS_HZ = {
    "아": (750, 1200),
    "이": (300, 2300),
    "우": (330, 800),
    "에": (500, 1900),
    "오": (450, 850),
}


def render_formant_svg(result: FormantEstimate) -> str:
    root = ET.Element(
        "svg", xmlns="http://www.w3.org/2000/svg", width="800", height="530",
        viewBox="0 0 800 530", role="img", **{"aria-labelledby": "chart-title chart-description"},
    )
    ET.SubElement(root, "title", id="chart-title").text = "모음 공명 추정"
    ET.SubElement(root, "desc", id="chart-description").text = (
        "F2는 왼쪽으로, F1은 아래로 증가합니다. " + result.status
    )
    ET.SubElement(root, "rect", width="800", height="530", fill="#ffffff")
    group = ET.SubElement(root, "g", attrib={
        "font-family": "Apple SD Gothic Neo, Noto Sans KR, sans-serif",
        "font-size": "15", "fill": "#243247",
    })

    def label(x: float, y: float, value: str, **attributes: str) -> None:
        ET.SubElement(group, "text", x=f"{x:.2f}", y=f"{y:.2f}", attrib=attributes).text = value

    label(40, 42, "모음 공명 추정", **{"font-size": "27", "font-weight": "bold"})
    label(40, 73, "기준 모음 (대략 참고값)", fill="#53657a")

    f1_min, f1_max, f2_min, f2_max = 200, 1000, 500, 3000
    measured = result.status == "추정" and result.f1_hz is not None and result.f2_hz is not None
    if measured:
        # Expand only when an estimate would otherwise be outside the chart.
        assert result.f1_hz is not None and result.f2_hz is not None
        f1_min = min(f1_min, math.floor(result.f1_hz / 200) * 200)
        f1_max = max(f1_max, math.ceil(result.f1_hz / 200) * 200)
        f2_min = min(f2_min, math.floor(result.f2_hz / 500) * 500)
        f2_max = max(f2_max, math.ceil(result.f2_hz / 500) * 500)

    left, right, top, bottom = 115, 730, 110, 390

    def x_at(f2_hz: float) -> float:
        return left + (f2_max - f2_hz) / (f2_max - f2_min) * (right - left)

    def y_at(f1_hz: float) -> float:
        return top + (f1_hz - f1_min) / (f1_max - f1_min) * (bottom - top)

    for f2 in range(f2_min, f2_max + 1, 500):
        x = x_at(f2)
        ET.SubElement(group, "line", x1=f"{x:.2f}", y1=str(top), x2=f"{x:.2f}", y2=str(bottom), stroke="#dbe3ec")
        label(x, bottom + 22, str(f2), **{"text-anchor": "middle"})
    for f1 in range(f1_min, f1_max + 1, 200):
        y = y_at(f1)
        ET.SubElement(group, "line", x1=str(left), y1=f"{y:.2f}", x2=str(right), y2=f"{y:.2f}", stroke="#dbe3ec")
        label(left - 12, y + 5, str(f1), **{"text-anchor": "end"})
    ET.SubElement(group, "rect", x=str(left), y=str(top), width=str(right - left), height=str(bottom - top), fill="none", stroke="#53657a")
    label((left + right) / 2, bottom + 48, "F2 (Hz)", **{"text-anchor": "middle", "font-weight": "bold"})
    label(38, (top + bottom) / 2, "F1 (Hz)", transform=f"rotate(-90 38 {(top + bottom) / 2})", **{"text-anchor": "middle", "font-weight": "bold"})

    for vowel, (f1, f2) in REFERENCE_VOWELS_HZ.items():
        x, y = x_at(f2), y_at(f1)
        reference = ET.SubElement(group, "circle", cx=f"{x:.2f}", cy=f"{y:.2f}", r="5", fill="#53657a")
        ET.SubElement(reference, "title").text = f"{vowel} — F1 {f1} Hz, F2 {f2} Hz (대략 참고값)"
        label(x + 10, y - 8, vowel, **{"font-weight": "bold"})

    if measured:
        assert result.f1_hz is not None and result.f2_hz is not None
        point = ET.SubElement(group, "circle", id="measured-point", cx=f"{x_at(result.f2_hz):.2f}",
                              cy=f"{y_at(result.f1_hz):.2f}", r="9", fill="#be4b18", stroke="white", **{"stroke-width": "2"})
        ET.SubElement(point, "title").text = f"추정 F1 {result.f1_hz:.1f} Hz, F2 {result.f2_hz:.1f} Hz"
        ET.SubElement(group, "circle", cx="46", cy="472", r="7", fill="#be4b18")
        label(62, 477, f"추정 F1 {result.f1_hz:.1f} Hz · F2 {result.f2_hz:.1f} Hz", **{"font-weight": "bold"})
        if result.f0_hz is not None:
            label(62, 503, f"F0 {result.f0_hz:.1f} Hz · 유효 구간 {result.valid_duration_s:.2f}초", fill="#53657a")
    else:
        label(40, 477, "측정 불가", fill="#be4b18", **{"font-weight": "bold"})
        if result.reason:
            label(40, 503, result.reason, fill="#53657a")

    return ET.tostring(root, encoding="unicode")
