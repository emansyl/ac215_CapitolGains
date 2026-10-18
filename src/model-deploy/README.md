# model-deploy (embedder)

A small FastAPI service that turns text into 384-number vectors with `BAAI/bge-small-en-v1.5` (via `fastembed`, ONNX on CPU, no API key). The model is downloaded at build time, so the container starts offline.

Both data-processor (documents) and frontend-app (questions) call it, so documents and questions always use the same model. That matters: vectors from different models can't be compared.

| Endpoint | Body | Returns |
| --- | --- | --- |
| `GET /health` | | `{"model": "BAAI/bge-small-en-v1.5"}` |
| `POST /embed` | `{"texts": [...], "is_query": false}` | `{"vectors": [[384 floats], ...]}` |

`is_query: true` adds bge's query instruction, which improves question-to-passage matching.

Logs: `logs/model-deploy.log`. Port 8000 locally; `$PORT` on Cloud Run.

## Run alone

```bash
docker compose up --build model-deploy
docker compose exec model-deploy python -c "import urllib.request,json; print(json.load(urllib.request.urlopen(urllib.request.Request('http://localhost:8000/embed', json.dumps({'texts':['hello']}).encode(), {'Content-Type':'application/json'})))['vectors'][0][:5])"
```
