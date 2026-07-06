# worker-rag

Redis Streams worker for grounded feedback generation.

```bash
python3 -m venv .venv-worker-rag
. .venv-worker-rag/bin/activate
pip install -r worker-rag/requirements.txt
PYTHONPATH=worker-rag WORKER_RAG_FAKE_PROVIDERS=1 WORKER_ONCE=true python -m worker_rag
```

The local fake providers keep tests and one-shot smoke runs free of OpenAI/Vertex credentials. Production runs should provide `OPENAI_API_KEY`, `VERTEX_PROJECT` or `GOOGLE_CLOUD_PROJECT`, and `VERTEX_LOCATION` or `GOOGLE_CLOUD_LOCATION`.
