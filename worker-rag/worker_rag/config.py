from __future__ import annotations

from dataclasses import dataclass
import os

EMBEDDING_MODEL = "text-embedding-3-large"
EMBEDDING_DIM = 3072
GENERATION_MODEL = "gemini-2.5-flash"
SIMILARITY_THRESHOLD = 0.30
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


def load_config() -> WorkerConfig:
    return WorkerConfig(
        redis_url=os.getenv("REDIS_URL", "redis://localhost:6379/0"),
        pg_dsn=os.getenv("PG_DSN", "postgresql://app:app@localhost:5432/app"),
        stream=os.getenv("FEEDBACK_STREAM", "feedback:jobs"),
        group=os.getenv("FEEDBACK_GROUP", "rag-workers"),
        consumer=os.getenv("FEEDBACK_CONSUMER", f"rag-worker-{os.getpid()}"),
        worker_once=_bool_env("WORKER_ONCE"),
        block_ms=int(os.getenv("WORKER_BLOCK_MS", "5000")),
        kb_dir=os.getenv("KB_DIR", "kb"),
        fake_providers=_bool_env("WORKER_RAG_FAKE_PROVIDERS"),
        openai_api_key=_optional_env("OPENAI_API_KEY"),
        vertex_project=_optional_env("VERTEX_PROJECT") or _optional_env("GOOGLE_CLOUD_PROJECT"),
        vertex_location=_optional_env("VERTEX_LOCATION")
        or _optional_env("GOOGLE_CLOUD_LOCATION")
        or "us-central1",
        embedding_model=os.getenv("EMBEDDING_MODEL", EMBEDDING_MODEL),
        embedding_dim=int(os.getenv("EMBEDDING_DIM", str(EMBEDDING_DIM))),
        generation_model=os.getenv("GENERATION_MODEL", GENERATION_MODEL),
        similarity_threshold=float(os.getenv("SIMILARITY_THRESHOLD", str(SIMILARITY_THRESHOLD))),
        retrieve_k=int(os.getenv("RETRIEVE_K", str(RETRIEVE_K))),
        top_k=int(os.getenv("TOP_K", str(TOP_K))),
        rrf_k=int(os.getenv("RRF_K", str(RRF_K))),
        xautoclaim_min_idle_ms=int(os.getenv("XAUTOCLAIM_MIN_IDLE_MS", str(5 * 60 * 1000))),
        max_retries=int(os.getenv("FEEDBACK_MAX_RETRIES", "3")),
        dlq_stream=os.getenv("FEEDBACK_DLQ_STREAM", "feedback:dlq"),
        reclaim_count=int(os.getenv("XAUTOCLAIM_COUNT", "10")),
    )

