# gemma: Gemma 3 1B on Cloud Run

Serves `gemma3:1b` (4-bit, ~800 MB) with [Ollama](https://github.com/ollama/ollama) on CPU. No fine-tuning yet; this is the base model behind an HTTP API that the rest of the project can call. Gemma is subject to the [Gemma Terms of Use](https://ai.google.dev/gemma/terms).

| Setting | Value | Why |
| --- | --- | --- |
| Cloud Run service | `gemma`, `us-central1`, project `capitolgains-ac215` | |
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
docker build -t capitolgains-gemma:local services/gemma
docker run --rm --cpus 4 -p 8091:8080 capitolgains-gemma:local
```

```bash
curl -s localhost:8091/api/chat -d '{"model": "gemma3:1b", "stream": false, "messages": [{"role": "user", "content": "Return only the stock ticker for: SP Apple Inc. - Common Stock"}]}'
```

### Example (Cloud Run)

The service is private. From your own machine, either open a local tunnel that adds your credentials:

```bash
gcloud run services proxy gemma --region us-central1 --port 8091
```

and use the local `curl` above, or send an identity token directly:

```bash
URL=$(gcloud run services describe gemma --region us-central1 --format 'value(status.url)')
curl -s "$URL/api/chat" -H "Authorization: Bearer $(gcloud auth print-identity-token)" -d '{"model": "gemma3:1b", "stream": false, "messages": [{"role": "user", "content": "Hello"}]}'
```

Other services in the project (e.g. the future FastAPI on Cloud Run) call it the same way, using their service account, which needs the `roles/run.invoker` role on this service.

## Deploy / redeploy

```bash
scripts/deploy_gemma.sh
```

This enables the needed APIs, creates the `capitolgains` Artifact Registry repo if missing, builds the image with Cloud Build (linux/amd64), and deploys a new revision. Rerunning it redeploys. To change model or CPU count, edit `MODEL` / `NUM_THREAD` in the Dockerfile and `--cpu` in the script together.

## Logs

```bash
gcloud run services logs read gemma --region us-central1 --limit 50
```

Each request appears as a `[GIN]` line with status and latency. Console: Cloud Run → `gemma` → Logs / Metrics.
