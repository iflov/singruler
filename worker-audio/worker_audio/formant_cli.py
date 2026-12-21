"""Run local formant estimation and export JSON and SVG without worker services."""
from __future__ import annotations

import argparse
from pathlib import Path

import soundfile as sf

from .formant_analysis import FormantAnalyzer
from .formant_svg import render_formant_svg


def main() -> None:
    parser = argparse.ArgumentParser(description="무반주 모음 녹음의 F0·F1·F2 추정")
    parser.add_argument("audio_file", type=Path, help="입력 오디오 파일 (예: WAV)")
    parser.add_argument("--output-dir", type=Path, required=True, help="JSON과 SVG를 저장할 폴더")
    args = parser.parse_args()

    try:
        samples, sample_rate = sf.read(args.audio_file, dtype="float32")
        estimate = FormantAnalyzer().analyze(samples, sample_rate)
        json_text = estimate.to_json()
        svg_text = render_formant_svg(estimate)
        args.output_dir.mkdir(parents=True, exist_ok=True)
        (args.output_dir / "formant.json").write_text(json_text + "\n", encoding="utf-8")
        (args.output_dir / "formant.svg").write_text(svg_text + "\n", encoding="utf-8")
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(2, f"오디오 추정/출력 실패: {error}\n")
    print(json_text)


if __name__ == "__main__":
    main()
