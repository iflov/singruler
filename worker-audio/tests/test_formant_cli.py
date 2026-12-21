from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET

import numpy as np
import pytest
import soundfile as sf

from formant_fixtures import A_FORMANTS_HZ, SAMPLE_RATE, synthetic_a


SVG_NS = {"svg": "http://www.w3.org/2000/svg"}


@pytest.mark.parametrize("measurable", [True, False], ids=["estimated", "unavailable"])
def test_local_cli_exports_json_and_labelled_vowel_chart(tmp_path: Path, measurable: bool) -> None:
    input_path = tmp_path / "voice.wav"
    samples = synthetic_a(200, duration_s=5) if measurable else np.zeros(SAMPLE_RATE)
    sf.write(input_path, samples, SAMPLE_RATE)
    output_dir = tmp_path / "result"
    completed = subprocess.run(
        [sys.executable, "-m", "worker_audio.formant_cli", str(input_path), "--output-dir", str(output_dir)],
        capture_output=True,
        text=True,
        check=True,
    )
    result = json.loads((output_dir / "formant.json").read_text(encoding="utf-8"))
    assert json.loads(completed.stdout) == result
    root = ET.parse(output_dir / "formant.svg").getroot()
    labels = " ".join(node.text or "" for node in root.findall(".//svg:text", SVG_NS))
    for word in ("추정", "F1 (Hz)", "F2 (Hz)", "기준 모음", "아", "이", "우", "에", "오"):
        assert word in labels
    point = root.find(".//svg:circle[@id='measured-point']", SVG_NS)
    if measurable:
        assert result["status"] == "추정"
        assert result["f1_hz"] == pytest.approx(A_FORMANTS_HZ[0], rel=0.10)
        assert result["f2_hz"] == pytest.approx(A_FORMANTS_HZ[1], rel=0.10)
        assert point is not None
        assert float(point.attrib["cx"]) > 0 and float(point.attrib["cy"]) > 0
    else:
        assert result["status"] == "측정 불가"
        assert result["reason"] in labels
        assert point is None
