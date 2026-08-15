FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY worker-rag/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY worker-rag/worker_rag/ ./worker_rag/
COPY kb/ ./kb/

CMD ["python", "-m", "worker_rag"]
