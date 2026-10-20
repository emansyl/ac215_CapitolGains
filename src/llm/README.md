# llm: Gemma 3 1B (Ollama, CPU)

Serves `gemma3:1b` (4-bit, ~800 MB) with [Ollama](https://github.com/ollama/ollama) on CPU. No fine-tuning yet; this is the base model behind an HTTP API. In the MS2 pipeline, frontend-app's `/api/ask` calls it (`POST /api/chat`, temperature 0) to write a short answer citing the retrieved chunks. In `docker compose` it's the `llm` service at `http://llm:8080`. Gemma is subject to the [Gemma Terms of Use](https://ai.google.dev/gemma/terms).

| Setting | Value | Why |
| --- | --- | --- |
| Cloud Run service | `llm`, `us-central1`, project `capitolgains-512204` (deployed 2026-10-20 by `src/deployment/3_deploy.sh`) | |
| CPU / memory | 4 vCPU / 4 GiB | Model uses ~1.4 GiB |
| Threads | `NUM_THREAD=4` baked into the model (Dockerfile) | Must match `--cpu`; otherwise ~20x slower |
| Concurrency | 4 requests per instance, max 2 instances | `OLLAMA_NUM_PARALLEL=4` |
| Scaling | Min 0 instances (no cost when idle) | First request after idle waits for a cold start |
| Access | Private (`--no-allow-unauthenticated`) | Callers need an identity token (below) |

Speed measured locally on 4 CPUs: ~44 tokens/s, ~3 s for a 120-token answer, plus ~5 s to load the model on the first request after a cold start.

## API

Ollama's API, served on the Cloud Run URL (or `http://localhost:8091` locally). The model name is always `gemma3:1b`.

| Endpoint | Use |
| --- | --- |
| `POST /api/chat` | Ollama chat: `{"model", "messages": [{"role", "content"}], "stream": false, "format"?: "json"}` → `{"message": {"content"}, "eval_count", ...}` |
| `POST /api/generate` | Single prompt: `{"model", "prompt", "stream": false}` → `{"response", ...}` |
| `POST /v1/chat/completions` | OpenAI-compatible, so the `openai` Python client works with `base_url=<URL>/v1` |
| `GET /api/tags` | Lists the loaded model (handy health check) |

Set `"stream": false` to get one JSON response; the default streams one JSON line per token.

### Example (local)

```bash
docker build -t capitolgains-llm:local src/llm
docker run --rm --cpus 4 -p 8091:8080 capitolgains-llm:local
```

```bash
curl -s localhost:8091/api/chat -d '{"model": "gemma3:1b", "stream": false, "messages": [{"role": "user", "content": "Return only the stock ticker for: SP Apple Inc. - Common Stock"}]}'
```

### Example (Cloud Run)

The service is private. From your own machine, either open a local tunnel that adds your credentials:

```bash
gcloud run services proxy llm --region us-central1 --port 8091
```

and use the local `curl` above, or send an identity token directly:

```bash
URL=$(gcloud run services describe llm --region us-central1 --format 'value(status.url)')
curl -s "$URL/api/chat" -H "Authorization: Bearer $(gcloud auth print-identity-token)" -d '{"model": "gemma3:1b", "stream": false, "messages": [{"role": "user", "content": "Hello"}]}'
```

Other services in the project (e.g. the future FastAPI on Cloud Run) call it the same way, using their service account, which needs the `roles/run.invoker` role on this service.

## Deploy / redeploy

Deployed together with the other services by `src/deployment/` (`2_build_images.sh`, then `3_deploy.sh`), which runs it as a private Cloud Run service with 4 vCPU / 4 GiB. To change the model or CPU count, edit `MODEL` / `NUM_THREAD` in the Dockerfile and `--cpu` in `3_deploy.sh` together (and `cpus` in `docker-compose.yml`).

## Logs

```bash
gcloud run services logs read llm --region us-central1 --limit 50
```

Each request appears as a `[GIN]` line with status and latency. Console: Cloud Run → `llm` → Logs / Metrics.
