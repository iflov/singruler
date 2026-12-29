from __future__ import annotations

import json
import re
from typing import Protocol

from .config import WorkerConfig
from .embedding import post_ollama
from .models import Chunk, GenerationResult, PermanentJobError, WeaknessFlag

_JSON_FENCE_PREFIX = re.compile(r"^```[a-zA-Z0-9]*\n?")
_JSON_FENCE_SUFFIX = re.compile(r"\n?```$")
_RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "body": {"type": "string"},
        "cited_chunk_ids": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["body", "cited_chunk_ids"],
}


class GenerationPort(Protocol):
    def generate(
        self,
        *,
        system_prompt: str,
        context: list[Chunk],
        flags: list[WeaknessFlag],
    ) -> GenerationResult:
        """Generate grounded feedback and cite retrieved chunk ids."""


class FakeGeneration:
    def __init__(self, cited_chunk_ids: list[str] | None = None, body: str | None = None) -> None:
        self.cited_chunk_ids = cited_chunk_ids
        self.body = body
        self.calls = 0

    def generate(
        self,
        *,
        system_prompt: str,
        context: list[Chunk],
        flags: list[WeaknessFlag],
    ) -> GenerationResult:
        del system_prompt, flags
        self.calls += 1
        cited = self.cited_chunk_ids
        if cited is None:
            cited = [context[0].id] if context else []
        return GenerationResult(
            body=self.body or "검색된 근거를 바탕으로 호흡과 피치 안정성을 먼저 점검하세요.",
            cited_chunk_ids=list(cited),
        )


class OllamaGeneration:
    def __init__(self, *, base_url: str, model: str, timeout_s: float) -> None:
        self.base_url = base_url
        self.model = model
        self.timeout_s = timeout_s

    def generate(
        self,
        *,
        system_prompt: str,
        context: list[Chunk],
        flags: list[WeaknessFlag],
    ) -> GenerationResult:
        response = post_ollama(
            self.base_url,
            "/api/chat",
            {
                "format": _RESPONSE_SCHEMA,
                "messages": [
                    {"role": "user", "content": _build_prompt(system_prompt, context, flags)}
                ],
                "model": self.model,
                "options": {"num_ctx": 8192, "num_predict": 1500, "seed": 1, "temperature": 0},
                "stream": False,
                "think": False,
            },
            timeout_s=self.timeout_s,
        )
        message = response.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        text = content if isinstance(content, str) else ""
        try:
            return parse_generation_payload(text)
        except PermanentJobError as error:
            # Tells an answer cut at num_predict (length) from a finished but bad one.
            raise PermanentJobError(
                f"{error} (done_reason={response.get('done_reason')}, {len(text)} chars)",
                reason=error.reason,
            ) from error


class VertexGemini:
    def __init__(
        self,
        *,
        project: str | None,
        location: str | None,
        model: str,
    ) -> None:
        if project is None:
            raise ValueError("VERTEX_PROJECT or GOOGLE_CLOUD_PROJECT is required")

        from google import genai
        from google.genai import types

        self.client = genai.Client(vertexai=True, project=project, location=location)
        self.model = model
        # Force raw JSON output so the response is machine-parseable instead of
        # relying on the model to avoid ```json prose fences.
        self._response_config = types.GenerateContentConfig(
            response_mime_type="application/json",
        )

    def generate(
        self,
        *,
        system_prompt: str,
        context: list[Chunk],
        flags: list[WeaknessFlag],
    ) -> GenerationResult:
        response = self.client.models.generate_content(
            config=self._response_config,
            contents=_build_prompt(system_prompt, context, flags),
            model=self.model,
        )
        return parse_generation_payload(getattr(response, "text", "") or "")


def parse_generation_payload(text: str) -> GenerationResult:
    """Parse a model response into a GenerationResult.

    Tolerates ```json code fences even though both providers are asked for raw
    JSON, so a response that wraps its output does not fail the whole feedback job.
    """
    cleaned = _strip_json_fence(text)
    try:
        payload = json.loads(cleaned)
    except (ValueError, RecursionError) as error:  # bad JSON, too long an integer or too deep
        raise PermanentJobError(
            f"Generation response was not valid JSON: {error}", reason="invalid_response"
        ) from error
    if not isinstance(payload, dict):
        raise PermanentJobError(
            "Generation response must be a JSON object", reason="invalid_response"
        )
    body = payload.get("body")
    cited_chunk_ids = payload.get("cited_chunk_ids")
    if not isinstance(body, str) or not isinstance(cited_chunk_ids, list):
        raise PermanentJobError(
            "Generation response must contain body and cited_chunk_ids", reason="invalid_response"
        )
    return GenerationResult(
        body=body,
        cited_chunk_ids=[str(chunk_id) for chunk_id in cited_chunk_ids],
    )


def _strip_json_fence(text: str) -> str:
    stripped = text.strip()
    if not stripped.startswith("```"):
        return stripped
    stripped = _JSON_FENCE_PREFIX.sub("", stripped)
    return _JSON_FENCE_SUFFIX.sub("", stripped).strip()


def build_generation_port(config: WorkerConfig) -> GenerationPort:
    if config.fake_providers or config.generation_provider == "fake":
        return FakeGeneration()
    if config.generation_provider == "ollama":
        return OllamaGeneration(
            base_url=config.ollama_url,
            model=config.generation_model,
            timeout_s=config.ollama_timeout_s,
        )
    return VertexGemini(
        location=config.vertex_location,
        model=config.generation_model,
        project=config.vertex_project,
    )


def _build_prompt(system_prompt: str, context: list[Chunk], flags: list[WeaknessFlag]) -> str:
    context_json = [
        {
            "chunk_id": chunk.id,
            "content": chunk.content,
            "source_path": chunk.source_path,
            "title": chunk.doc_title,
        }
        for chunk in context
    ]
    flags_json = [
        {"evidence": flag.evidence, "severity": flag.severity, "tag": flag.tag}
        for flag in flags
    ]
    return "\n\n".join(
        [
            system_prompt,
            "Return strict JSON: {\"body\": string, \"cited_chunk_ids\": string[]}.",
            "Only cite chunk_id values from the retrieved context.",
            f"weakness_flags={json.dumps(flags_json, ensure_ascii=False, sort_keys=True)}",
            f"context={json.dumps(context_json, ensure_ascii=False, sort_keys=True)}",
        ]
    )

