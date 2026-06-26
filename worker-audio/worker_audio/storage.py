from __future__ import annotations

from urllib.parse import quote
from urllib.request import urlopen

from google.cloud import storage

from .config import WorkerConfig


def download_object(config: WorkerConfig, object_key: str) -> bytes:
    endpoint = config.storage_endpoint or config.storage_public_endpoint

    if endpoint is not None:
        url = (
            f"{endpoint}/storage/v1/b/{quote(config.bucket)}/o/"
            f"{quote(object_key, safe='')}?alt=media"
        )
        with urlopen(url, timeout=30) as response:
            return response.read()

    client = storage.Client(project=config.project_id)
    bucket = client.bucket(config.bucket)
    blob = bucket.blob(object_key)
    return blob.download_as_bytes()
