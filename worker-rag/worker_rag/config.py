from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
import math
import os

EMBEDDING_MODEL = "bge-m3"
EMBEDDING_DIM = 1024
GENERATION_MODEL = "gemma4:26b-a4b-it-qat"
# Fake output is stored under its own name so it is never mistaken for, or
# reused as, the output of a real model.
FAKE_EMBEDDING_MODEL = "fake-hash"
FAKE_GENERATION_MODEL = "fake"
DEFAULT_EMBEDDING_MODELS = {
    "fake": FAKE_EMBEDDING_MODEL,
    "ollama": EMBEDDING_MODEL,
    "openai": "text-embedding-3-large",
}
# Vertex has no default: its model names retire, so the operator must name one.
DEFAULT_GENERATION_MODELS = {
    "fake": FAKE_GENERATION_MODEL,
    "ollama": GENERATION_MODEL,
    "vertex": None,
}
# Cosine ranges differ per model, so the no-evidence gate does too. bge-m3 on the
# current KB: weakness-flag queries score >= 0.576, off-topic questions <= 0.479.
# Measure again when the embedding model or the KB changes.
DEFAULT_SIMILARITY_THRESHOLDS = {"fake": 0.30, "ollama": 0.53, "openai": 0.30}
RETRIEVE_K = 6
TOP_K = 4
RRF_K = 60
NO_EVIDENCE_BODY = (
    "현재 근거가 될 KB 항목을 찾지 못했습니다. "
    "관련 보컬 기법 노트를 보강한 뒤 다시 피드백을 생성해 주세요."
)


@dataclass(frozen=True)
class WorkerConfig:
    redis_url: str
    pg_dsn: str
    stream: str
    group: str
    consumer: str
    worker_once: bool
    block_ms: int
    kb_dir: str
    fake_providers: bool
    openai_api_key: str | None
    vertex_project: str | None
    vertex_location: str | None
    embedding_model: str
    embedding_dim: int
    generation_model: str
    similarity_threshold: float
    retrieve_k: int
    top_k: int
    rrf_k: int
    xautoclaim_min_idle_ms: int = 5 * 60 * 1000
    max_retries: int = 3
    dlq_stream: str = "feedback:dlq"
    reclaim_count: int = 10
    embedding_provider: str = "ollama"
    generation_provider: str = "ollama"
    ollama_url: str = "http://localhost:11434"
    # load_config checks that the calls of one job finish before it is reclaimed.
    ollama_timeout_s: float = 120.0


def _optional_env(name: str) -> str | None:
    value = os.getenv(name)
    if value is None or value.strip() == "":
        return None
    return value.strip()


def _bool_env(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.lower() in {"1", "true", "yes", "on"}


def _provider(name: str, fake: bool, defaults: dict[str, str | None]) -> str:
    provider = "fake" if fake else (_optional_env(name) or "ollama")
    if provider not in defaults:
        raise ValueError(f"{name} must be one of {sorted(defaults)}, got {provider!r}")
    return provider


def _model(name: str, provider: str, defaults: dict[str, str | None]) -> str:
    if provider == "fake":
        return str(defaults["fake"])
    model = _optional_env(name) or defaults[provider]
    if model is None:
        raise ValueError(f"{name} is required for provider {provider!r}")
    return model


def _check_config(config: WorkerConfig) -> WorkerConfig:
    if config.embedding_dim != EMBEDDING_DIM:
        raise ValueError(
            f"EMBEDDING_DIM must be {EMBEDDING_DIM}, the size of kb_chunks.embedding, "
            f"got {config.embedding_dim}"
        )
    # One feedback job makes one embedding and one generation call.
    calls = [config.embedding_provider, config.generation_provider].count("ollama")
    if not calls:
        return config
    if not (math.isfinite(config.ollama_timeout_s) and config.ollama_timeout_s > 0):
        raise ValueError(
            f"OLLAMA_TIMEOUT_S must be a positive number, got {config.ollama_timeout_s:g}"
        )
    # Decimal, because 1.001 * 1000 is just below 1001 in binary floating point.
    if calls * Decimal(str(config.ollama_timeout_s)) * 1000 >= config.xautoclaim_min_idle_ms:
        raise ValueError(
            f"OLLAMA_TIMEOUT_S={config.ollama_timeout_s} for {calls} call(s) must stay below "
            f"XAUTOCLAIM_MIN_IDLE_MS={config.xautoclaim_min_idle_ms}, or a slow job runs twice"
        )
    return config


def load_config() -> WorkerConfig:
    fake_providers = _bool_env("WORKER_RAG_FAKE_PROVIDERS")
    embedding_provider = _provider("EMBEDDING_PROVIDER", fake_providers, DEFAULT_EMBEDDING_MODELS)
    generation_provider = _provider("GENERATION_PROVIDER", fake_providers, DEFAULT_GENERATION_MODELS)
    config = WorkerConfig(
        redis_url=os.getenv("REDIS_URL", "redis://localhost:6379/0"),
        pg_dsn=os.getenv("PG_DSN", "postgresql://app:app@localhost:5432/app"),
        stream=os.getenv("FEEDBACK_STREAM", "feedback:jobs"),
        group=os.getenv("FEEDBACK_GROUP", "rag-workers"),
        consumer=os.getenv("FEEDBACK_CONSUMER", f"rag-worker-{os.getpid()}"),
        worker_once=_bool_env("WORKER_ONCE"),
        block_ms=int(os.getenv("WORKER_BLOCK_MS", "5000")),
        kb_dir=os.getenv("KB_DIR", "kb"),
        fake_providers=fake_providers,
        openai_api_key=_optional_env("OPENAI_API_KEY"),
        vertex_project=_optional_env("VERTEX_PROJECT") or _optional_env("GOOGLE_CLOUD_PROJECT"),
        vertex_location=_optional_env("VERTEX_LOCATION")
        or _optional_env("GOOGLE_CLOUD_LOCATION")
        or "us-central1",
        embedding_model=_model("EMBEDDING_MODEL", embedding_provider, DEFAULT_EMBEDDING_MODELS),
        embedding_dim=int(os.getenv("EMBEDDING_DIM", str(EMBEDDING_DIM))),
        generation_model=_model("GENERATION_MODEL", generation_provider, DEFAULT_GENERATION_MODELS),
        similarity_threshold=float(
            _optional_env("SIMILARITY_THRESHOLD")
            or DEFAULT_SIMILARITY_THRESHOLDS[embedding_provider]
        ),
        retrieve_k=int(os.getenv("RETRIEVE_K", str(RETRIEVE_K))),
        top_k=int(os.getenv("TOP_K", str(TOP_K))),
        rrf_k=int(os.getenv("RRF_K", str(RRF_K))),
        xautoclaim_min_idle_ms=int(os.getenv("XAUTOCLAIM_MIN_IDLE_MS", str(5 * 60 * 1000))),
        max_retries=int(os.getenv("FEEDBACK_MAX_RETRIES", "3")),
        dlq_stream=os.getenv("FEEDBACK_DLQ_STREAM", "feedback:dlq"),
        reclaim_count=int(os.getenv("XAUTOCLAIM_COUNT", "10")),
        embedding_provider=embedding_provider,
        generation_provider=generation_provider,
        ollama_url=_optional_env("OLLAMA_URL") or "http://localhost:11434",
        ollama_timeout_s=float(os.getenv("OLLAMA_TIMEOUT_S", "120")),
    )
    return _check_config(config)

