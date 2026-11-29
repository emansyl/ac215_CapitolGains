from unittest.mock import Mock

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import MODEL_NAME, app, create_app


class FakeEmbedder:
    def __init__(self):
        self.calls = []

    def embed(self, texts):
        self.calls.append(("document", texts))
        return (np.full(384, len(text), dtype=np.float32) for text in texts)

    def query_embed(self, texts):
        self.calls.append(("query", texts))
        return (np.full(384, -len(text), dtype=np.float32) for text in texts)


def test_health():
    with TestClient(create_app(FakeEmbedder())) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"model": "BAAI/bge-small-en-v1.5"}


@pytest.mark.parametrize(("flag", "route", "sign"), [({}, "document", 1), ({"is_query": True}, "query", -1)])
def test_embed_returns_one_384_dimension_vector_per_text(flag, route, sign):
    model = FakeEmbedder()
    texts = ["trade", "congress"]
    with TestClient(create_app(model)) as client:
        response = client.post("/embed", json={"texts": texts, **flag})

    assert response.status_code == 200
    assert response.json() == {"vectors": [[float(sign * len(text))] * 384 for text in texts]}
    assert model.calls == [(route, texts)]


@pytest.mark.parametrize(
    ("body", "location"),
    [
        ({}, ["body", "texts"]),
        ({"texts": "one"}, ["body", "texts"]),
        ({"texts": [1]}, ["body", "texts", 0]),
        ({"texts": ["one"], "is_query": "invalid"}, ["body", "is_query"]),
    ],
)
def test_invalid_embed_request_does_not_call_model(body, location):
    model = FakeEmbedder()
    with TestClient(create_app(model)) as client:
        response = client.post("/embed", json=body)

    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == location
    assert model.calls == []


def test_embed_model_error_returns_500(monkeypatch):
    model = FakeEmbedder()
    monkeypatch.setattr(model, "embed", Mock(side_effect=RuntimeError("model unavailable")))
    with TestClient(create_app(model), raise_server_exceptions=False) as client:
        response = client.post("/embed", json={"texts": ["trade"]})

    assert response.status_code == 500


def test_serving_app_initializes_model_and_logging_at_startup(monkeypatch, tmp_path):
    load_model = Mock(return_value=FakeEmbedder())
    monkeypatch.setattr("app.TextEmbedding", load_model)
    monkeypatch.delenv("MODEL_DIR", raising=False)
    monkeypatch.delenv("LOG_DIR", raising=False)
    monkeypatch.chdir(tmp_path)
    log_path = tmp_path / "logs" / "model-deploy.log"

    with TestClient(app) as client:
        load_model.assert_called_once_with(MODEL_NAME, cache_dir="/models")
        response = client.post("/embed", json={"texts": ["trade"], "is_query": False})

    assert response.status_code == 200
    assert "embedded 1 passage text(s)" in log_path.read_text()
