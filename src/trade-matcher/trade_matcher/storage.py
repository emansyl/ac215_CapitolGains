"""Copy folders and files between local disk and gs:// (training outputs, the served model, predictions)."""

import logging
import shutil
from pathlib import Path

log = logging.getLogger(__name__)


def is_gcs(uri: str) -> bool:
    return str(uri).startswith("gs://")


def _split(uri: str) -> tuple[str, str]:
    bucket, _, prefix = uri.removeprefix("gs://").partition("/")
    return bucket, prefix.rstrip("/")


def upload_dir(local: Path, uri: str):
    """Mirror a local folder to gs://bucket/prefix, or copy it to a local path."""
    local = Path(local)
    if not is_gcs(uri):
        if Path(uri).resolve() != local.resolve():
            shutil.copytree(local, uri, dirs_exist_ok=True)
        return
    from google.cloud import storage

    bucket_name, prefix = _split(uri)
    bucket = storage.Client().bucket(bucket_name)
    for path in local.rglob("*"):
        if path.is_file():
            bucket.blob(f"{prefix}/{path.relative_to(local)}").upload_from_filename(path)
    log.info(f"uploaded {local} -> {uri}")


def download_dir(uri: str, local: Path) -> Path:
    """gs://bucket/prefix -> local folder (returns the local path). Local paths are returned as-is."""
    if not is_gcs(uri):
        return Path(uri)
    from google.cloud import storage

    bucket_name, prefix = _split(uri)
    local = Path(local)
    for blob in storage.Client().list_blobs(bucket_name, prefix=prefix + "/"):
        if blob.name.endswith("/"):
            continue
        dest = local / blob.name[len(prefix) + 1 :]
        dest.parent.mkdir(parents=True, exist_ok=True)
        blob.download_to_filename(dest)
    log.info(f"downloaded {uri} -> {local}")
    return local


def exists(uri: str) -> bool:
    """True if the file is there. Errors other than "not found" (auth, network) propagate to the caller."""
    if not is_gcs(uri):
        return Path(uri).exists()
    from google.cloud import storage

    bucket_name, name = _split(uri)
    return storage.Client().bucket(bucket_name).blob(name).exists()


def read_text(uri: str) -> str:
    if not is_gcs(uri):
        return Path(uri).read_text()
    from google.cloud import storage

    bucket_name, name = _split(uri)
    return storage.Client().bucket(bucket_name).blob(name).download_as_text()


def write_text(uri: str, text: str):
    if not is_gcs(uri):
        Path(uri).parent.mkdir(parents=True, exist_ok=True)
        Path(uri).write_text(text)
        return
    from google.cloud import storage

    bucket_name, name = _split(uri)
    storage.Client().bucket(bucket_name).blob(name).upload_from_string(text)


def resolve_model_uri(uri: str) -> str:
    """A production.json pointer -> the model folder it points at; a folder -> itself."""
    import json

    if uri.endswith(".json"):
        return json.loads(read_text(uri))["model_uri"]
    return uri
