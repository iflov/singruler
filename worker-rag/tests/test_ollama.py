"""Ollama providers against a local HTTP stub: request shape, response checks, failures."""
from __future__ import annotations

from http.client import IncompleteRead
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
import time
from urllib.error import HTTPError, URLError

import pytest

from worker_rag.config import EMBEDDING_MODEL, GENERATION_MODEL, load_config
from worker_rag.embedding import FakeEmbedding, OllamaEmbedding, build_embedding_port
from worker_rag.generation import FakeGeneration, OllamaGeneration, build_generation_port
from worker_rag.models import Chunk, PermanentJobError, WeaknessFlag

CHUNK = Chunk(chunk_index=0, content="내용", doc_id="d", doc_title="t", id="chunk-a", source_path="a.md")
FLAG = WeaknessFlag(evidence={"observed": 70.0}, severity="warning", tag="unstable_pitch")


@pytest.fixture()
def server():
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers["Content-Length"])
            stub.requests.append((self.path, json.loads(self.rfile.read(length))))
            time.sleep(stub.delay_s)
            # Bytes are sent as they are, to answer with something json.dumps cannot make.
            body = stub.reply if isinstance(stub.reply, bytes) else json.dumps(stub.reply).encode()
            self.send_response(stub.status)
            if stub.send_length:
                self.send_header("Content-Length", str(len(body) + stub.missing_bytes))
            self.end_headers()
            try:
                self.wfile.write(body)
            except BrokenPipeError:
                pass

        def log_message(self, *args: object) -> None:
            pass

    stub = HTTPServer(("127.0.0.1", 0), Handler)
    stub.requests, stub.reply, stub.delay_s, stub.status = [], {}, 0.0, 200
    stub.missing_bytes, stub.send_length = 0, True
    stub.url = f"http://127.0.0.1:{stub.server_port}"
    Thread(target=stub.serve_forever, daemon=True).start()
    yield stub
    stub.shutdown()
    stub.server_close()


def test_generation_requests_schema_without_thinking_and_parses_the_answer(server) -> None:
    server.reply = {"message": {"content": '{"body": "본문", "cited_chunk_ids": ["chunk-a"]}'}}

    result = OllamaGeneration(base_url=server.url, model="m", timeout_s=5).generate(
        context=[CHUNK], flags=[FLAG], system_prompt="system"
    )

    path, request = server.requests[0]
    assert (result.body, result.cited_chunk_ids) == ("본문", ["chunk-a"])
    assert path == "/api/chat"
    assert request["model"] == "m"
    assert request["think"] is False and request["stream"] is False
    assert request["format"]["required"] == ["body", "cited_chunk_ids"]
    assert request["options"]["temperature"] == 0
    assert "chunk-a" in request["messages"][0]["content"]


def test_truncated_generation_is_an_error_not_feedback(server) -> None:
    server.reply = {"message": {"content": '{"body": "잘린'}, "done_reason": "length"}

    with pytest.raises(PermanentJobError, match="valid JSON") as caught:
        OllamaGeneration(base_url=server.url, model="m", timeout_s=5).generate(
            context=[CHUNK], flags=[FLAG], system_prompt="system"
        )
    assert caught.value.reason == "invalid_response"
    assert "done_reason=length" in str(caught.value)


def test_missing_model_is_permanent_but_a_server_error_is_retried(server) -> None:
    port = OllamaEmbedding(base_url=server.url, expected_dim=2, model="m", timeout_s=5)
    server.status, server.reply = 404, {"error": 'model "m" not found, try pulling it first'}
    with pytest.raises(PermanentJobError, match="try pulling it first") as caught:
        port.embed(["a"])
    assert caught.value.reason == "model_not_found"

    server.status, server.reply = 500, {"error": "llama runner process has terminated"}
    with pytest.raises(HTTPError):
        port.embed(["a"])


def test_embedding_rejects_wrong_dimension_and_missing_vectors(server) -> None:
    port = OllamaEmbedding(base_url=server.url, expected_dim=2, model="m", timeout_s=5)
    server.reply = {"embeddings": [[0.6, 0.8]]}
    assert port.embed(["a"]) == [[0.6, 0.8]]
    assert server.requests[0] == ("/api/embed", {"input": ["a"], "model": "m", "truncate": False})

    with pytest.raises(PermanentJobError, match="one embedding per input"):
        port.embed(["a", "b"])
    server.reply = {"embeddings": [[0.6, 0.8, 0.0]]}
    with pytest.raises(PermanentJobError, match="dimension 3"):
        port.embed(["a"])


@pytest.mark.parametrize(
    "reply",
    [
        b'{"embeddings":[',
        b"\xff\xfe",
        b"",
        b"[]",
        b'{"embeddings": [null]}',
        b'{"embeddings": ["ab"]}',
        b'{"embeddings": [[0.6, null]]}',
        b'{"embeddings": [[0.6, NaN]]}',
        b'{"embeddings": [[0.6, 1' + b"0" * 400 + b"]]}",
        b"[" * 200_000,
        b'{"embeddings": [[0, 0.0]]}',
        '{"embeddings": [[0.6, 0.8]]}'.encode("utf-16"),
        '{"embeddings": [[0.6, 0.8]]}'.encode("utf-16-le"),
    ],
    ids=["cut", "not-utf8", "empty", "array", "null-vector", "text-vector", "null-number", "nan", "huge-integer", "deep", "zero-vector", "utf16", "utf16-no-bom"],
)
def test_unusable_reply_received_in_full_is_permanent(server, reply: bytes) -> None:
    server.reply = reply
    with pytest.raises(PermanentJobError) as caught:
        OllamaEmbedding(base_url=server.url, expected_dim=2, model="m", timeout_s=5).embed(["a"])
    assert caught.value.reason == "invalid_response"


def test_connection_lost_during_the_reply_is_retried(server) -> None:
    server.reply, server.missing_bytes = b'{"embeddings":[', 10
    with pytest.raises(IncompleteRead):
        OllamaEmbedding(base_url=server.url, expected_dim=2, model="m", timeout_s=5).embed(["a"])


def test_cut_reply_without_a_length_may_be_a_lost_connection_so_it_is_retried(server) -> None:
    server.reply, server.send_length = b'{"embeddings":[', False
    port = OllamaEmbedding(base_url=server.url, expected_dim=2, model="m", timeout_s=5)
    with pytest.raises(ConnectionError):
        port.embed(["a"])
    server.reply = {"embeddings": [[0.6, 0.8]]}
    assert port.embed(["a"]) == [[0.6, 0.8]]


def test_stopped_or_slow_server_raises_so_the_job_stays_pending(server) -> None:
    server.reply, server.delay_s = {"embeddings": [[1.0]]}, 0.5
    with pytest.raises(TimeoutError):
        OllamaEmbedding(base_url=server.url, expected_dim=1, model="m", timeout_s=0.1).embed(["a"])
    with pytest.raises(URLError):
        OllamaEmbedding(base_url="http://127.0.0.1:1", expected_dim=1, model="m", timeout_s=1).embed(["a"])


@pytest.fixture()
def clean_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for name in ("WORKER_RAG_FAKE_PROVIDERS", "EMBEDDING_PROVIDER", "EMBEDDING_MODEL", "GENERATION_PROVIDER", "GENERATION_MODEL", "SIMILARITY_THRESHOLD", "EMBEDDING_DIM", "OLLAMA_TIMEOUT_S", "XAUTOCLAIM_MIN_IDLE_MS"):
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


def test_default_providers_are_local_models(clean_env: pytest.MonkeyPatch) -> None:
    config = load_config()

    assert (config.embedding_model, config.generation_model) == (EMBEDDING_MODEL, GENERATION_MODEL)
    assert config.similarity_threshold == 0.53
    assert isinstance(build_embedding_port(config), OllamaEmbedding)
    assert isinstance(build_generation_port(config), OllamaGeneration)
    # One embedding and one generation call must finish before the job is reclaimed.
    assert 2 * config.ollama_timeout_s * 1000 < config.xautoclaim_min_idle_ms


def test_fake_output_is_labelled_fake_even_when_a_model_is_named(clean_env: pytest.MonkeyPatch) -> None:
    clean_env.setenv("WORKER_RAG_FAKE_PROVIDERS", "true")
    clean_env.setenv("EMBEDDING_MODEL", "bge-m3")
    clean_env.setenv("GENERATION_MODEL", "gemma4:26b-a4b-it-qat")
    config = load_config()

    assert (config.embedding_model, config.generation_model) == ("fake-hash", "fake")
    assert config.similarity_threshold == 0.30
    assert isinstance(build_embedding_port(config), FakeEmbedding)
    assert isinstance(build_generation_port(config), FakeGeneration)


def test_vertex_needs_a_model_name_and_unknown_providers_are_rejected(clean_env: pytest.MonkeyPatch) -> None:
    clean_env.setenv("GENERATION_PROVIDER", "vertex")
    with pytest.raises(ValueError, match="GENERATION_MODEL is required"):
        load_config()
    clean_env.setenv("GENERATION_PROVIDER", "gemini")
    with pytest.raises(ValueError, match="GENERATION_PROVIDER must be one of"):
        load_config()


@pytest.mark.parametrize(
    ("timeout_s", "generation_provider", "accepted"),
    [
        ("149.9", "ollama", True),
        ("150", "ollama", False),
        ("200", "ollama", False),
        # Only the embedding call goes to Ollama.
        ("200", "vertex", True),
        ("300", "vertex", False),
    ],
)
def test_ollama_calls_must_finish_before_the_job_is_reclaimed(
    clean_env: pytest.MonkeyPatch, timeout_s: str, generation_provider: str, accepted: bool
) -> None:
    clean_env.setenv("OLLAMA_TIMEOUT_S", timeout_s)
    clean_env.setenv("GENERATION_PROVIDER", generation_provider)
    clean_env.setenv("GENERATION_MODEL", "m")
    if accepted:
        assert load_config().ollama_timeout_s == float(timeout_s)
    else:
        with pytest.raises(ValueError, match="OLLAMA_TIMEOUT_S.*XAUTOCLAIM_MIN_IDLE_MS"):
            load_config()


@pytest.mark.parametrize(
    ("timeout_s", "generation_provider", "min_idle_ms", "accepted"),
    [
        # In binary floating point 1.001 * 1000 is 1000.9999999999999.
        ("1.001", "vertex", "1001", False),
        ("1.0009", "vertex", "1001", True),
        ("1.001", "ollama", "2002", False),
        ("1.0009", "ollama", "2002", True),
    ],
)
def test_equal_times_are_rejected_without_a_rounding_error(
    clean_env: pytest.MonkeyPatch, timeout_s: str, generation_provider: str, min_idle_ms: str, accepted: bool
) -> None:
    clean_env.setenv("OLLAMA_TIMEOUT_S", timeout_s)
    clean_env.setenv("GENERATION_PROVIDER", generation_provider)
    clean_env.setenv("GENERATION_MODEL", "m")
    clean_env.setenv("XAUTOCLAIM_MIN_IDLE_MS", min_idle_ms)
    if accepted:
        assert load_config().ollama_timeout_s == float(timeout_s)
    else:
        with pytest.raises(ValueError, match="OLLAMA_TIMEOUT_S.*XAUTOCLAIM_MIN_IDLE_MS"):
            load_config()


@pytest.mark.parametrize("timeout_s", ["0", "-1", "-inf", "inf", "nan"])
def test_ollama_timeout_must_be_a_positive_number(clean_env: pytest.MonkeyPatch, timeout_s: str) -> None:
    clean_env.setenv("OLLAMA_TIMEOUT_S", timeout_s)
    with pytest.raises(ValueError, match="OLLAMA_TIMEOUT_S"):
        load_config()


def test_fake_providers_ignore_the_ollama_timeout(clean_env: pytest.MonkeyPatch) -> None:
    clean_env.setenv("WORKER_RAG_FAKE_PROVIDERS", "true")
    clean_env.setenv("OLLAMA_TIMEOUT_S", "200")
    assert load_config().fake_providers


@pytest.mark.parametrize("fake", ["true", "false"])
def test_old_embedding_dimension_is_rejected_at_startup(clean_env: pytest.MonkeyPatch, fake: str) -> None:
    clean_env.setenv("WORKER_RAG_FAKE_PROVIDERS", fake)
    clean_env.setenv("EMBEDDING_DIM", "3072")
    with pytest.raises(ValueError, match=r"EMBEDDING_DIM.*1024.*3072"):
        load_config()
