from __future__ import annotations

import pytest

from worker_rag.generation import parse_generation_payload
from worker_rag.models import PermanentJobError


def test_parses_plain_json_object() -> None:
    result = parse_generation_payload('{"body": "호흡을 점검하세요", "cited_chunk_ids": ["a", "b"]}')

    assert result.body == "호흡을 점검하세요"
    assert result.cited_chunk_ids == ["a", "b"]


def test_strips_json_code_fence_from_gemini_response() -> None:
    fenced = '```json\n{"body": "피치 안정성", "cited_chunk_ids": ["x"]}\n```'

    result = parse_generation_payload(fenced)

    assert result.body == "피치 안정성"
    assert result.cited_chunk_ids == ["x"]


def test_strips_bare_fence_without_language_tag() -> None:
    fenced = '```\n{"body": "b", "cited_chunk_ids": []}\n```'

    result = parse_generation_payload(fenced)

    assert result.body == "b"
    assert result.cited_chunk_ids == []


def test_coerces_non_string_chunk_ids_to_strings() -> None:
    result = parse_generation_payload('{"body": "b", "cited_chunk_ids": [1, 2]}')

    assert result.cited_chunk_ids == ["1", "2"]


def test_rejects_invalid_json() -> None:
    with pytest.raises(ValueError, match="valid JSON"):
        parse_generation_payload("not json at all")


@pytest.mark.parametrize("text", ["[" * 200_000, "1" * 5000], ids=["deep", "long-integer"])
def test_json_that_python_cannot_load_is_an_invalid_response(text: str) -> None:
    with pytest.raises(PermanentJobError, match="valid JSON") as caught:
        parse_generation_payload(text)
    assert caught.value.reason == "invalid_response"


def test_rejects_missing_fields() -> None:
    with pytest.raises(ValueError, match="body and cited_chunk_ids"):
        parse_generation_payload('{"body": "only body"}')


def test_rejects_non_object_payload() -> None:
    with pytest.raises(ValueError, match="JSON object"):
        parse_generation_payload('["not", "an", "object"]')
