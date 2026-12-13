# Milestone 5: Kubernetes, CI/CD, ML workflow, showcase

MS5 builds on MS4 (React frontend, CI, test suites) and MS3 (trade-matcher model, Vertex pipeline). Nothing from either was removed. Cloud Run still serves the site, and the same images now also run on a GKE cluster.

| Requirement | What we built | Where |
| --- | --- | --- |
| **Kubernetes deployment** | GKE Standard cluster (`capitolgains-gke`, us-central1-a, 2-3 spot e2-standard-4 nodes). 4 Deployments: `frontend-app` (2 replicas, public LoadBalancer), `model-deploy`, `llm`, `trade-matcher` (internal Services). Cloud SQL through the Auth Proxy sidecar, and keyless GCP access through Workload Identity. Startup, readiness and liveness probes and resource requests on every container | [`src/deployment/k8s/`](../../src/deployment/k8s), [`8_setup_gke.sh`](../../src/deployment/8_setup_gke.sh), [`9_deploy_gke.sh`](../../src/deployment/9_deploy_gke.sh) |
| **Manual scaling, with commands and logs** | `kubectl scale deployment/frontend-app --replicas 5`, then back to 2. Each response carries an `X-Served-By` header with the pod name, so the log shows requests spreading across the new pods and then collapsing back | [`k8s_scale_demo.sh`](../../src/deployment/k8s_scale_demo.sh), [`evidence/scaling.log`](evidence/scaling.log) |
| **CI: unit tests in every container** | `ci.yml` unit-tests the application code in all five Python services and Express/React. The third-party Ollama image gets a real build/start/inference check; its caller has unit tests. See the explicit third-party testing scope in the testing guide | [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml), [`docs/TESTING.md`](../TESTING.md) |
| **CI: integration tests on the exposed API on every PR** | FastAPI TestClient against the trade-matcher API; the containerized Express API against a seeded pgvector database; contract tests against `openapi.yaml` | `-m integration`, `src/frontend-app/tests/integration/`, `tests/contract.test.js` |
| **Real data-service integration** | Actual BGE CPU embeddings and labeled retrieval; the processor loads synthetic XBRL/10-K/PTR inputs into disposable pgvector, then frontend report/search, repeat processing and failed-refresh rollback are checked. Runs in the existing Docker build CI job without GCP credentials | [`scripts/run_data_tests.sh`](../../scripts/run_data_tests.sh); `real-data-integration` CI artifact (JUnit, JSON, logs) |
| **CD: deploy to the cluster on merge to main** | `deploy.yml`: CI -> Cloud Build images tagged with the commit SHA -> Cloud Run -> **GKE** (`deploy-gke` job: apply, wait for every rollout, live smoke test, `kubectl rollout undo` on failure) | [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) |
| **Coverage >= 70%, and what is untested** | Gate of 70% on every Python service. Measured: data-collector 98%, data-processor 100%, trade-matcher 92%, ml-pipeline 99%, model-deploy 100%, Express 97.8%, React 97.2%. The uncovered modules, and why, are listed by line | [`docs/TESTING.md#what-is-not-tested`](../TESTING.md#what-is-not-tested) |
| **ML workflow: preprocessing, training, evaluation in the pipeline** | Vertex AI pipeline (KFP), 6 steps: pull PTRs -> extract trades (text + OCR) -> build dataset -> train (LoRA Qwen2.5-0.5B) -> promote (evaluate + gate) -> batch-predict | [`src/ml-pipeline/pipeline.py`](../../src/ml-pipeline/pipeline.py), [`docs/ms3/`](../ms3) |
| **Retraining triggered by new data or code changes** | `retrain.yml`. **New data:** every Monday `check_new_ptrs.py` diffs the House Clerk's PTR index against the last corpus manifest, and 25+ new filings start a run. **Code:** a merge to main that touches the training code, model config or pipeline starts a run. After the run, the API is restarted on Cloud Run and GKE so it loads the promoted model | [`.github/workflows/retrain.yml`](../../.github/workflows/retrain.yml), [`src/data-collector/check_new_ptrs.py`](../../src/data-collector/check_new_ptrs.py) |
| **Only models that meet the thresholds are deployed** | See the table below | `should_promote` in [`src/trade-matcher/cli.py`](../../src/trade-matcher/cli.py) |

## Promotion thresholds

The `promote` step compares the candidate's metrics on the held-out test split (company-level split, so no company appears in both train and test) with the served model's. It moves `production.json`, the pointer the API reads, only if all three checks pass:

| Check | Threshold | Why |
| --- | --- | --- |
| Test F1 floor | >= 0.50 | Catches a broken run (bad data, failed training) before it reaches the comparison. A plain model without the shortlist scored ~0.28. |
| Test F1 vs. the served model | >= current (now 0.840) | Retraining must never make the app worse. Ties pass, so a rerun on new data can ship. |
| Wrong-ticker rate vs. the served model | <= current + 1 point (now 9.7%) | A wrong ticker is the worst error for a user, because the trade shows under the wrong company. An unsure answer shows "(?)" and is safe. |

If a check fails, the pipeline still finishes, batch predictions come from the model that is still served, the promote step logs "kept current model: <reason>", and the Retrain run summary shows which model is still served. If the pointer can't be read, the step fails rather than promoting (fail-closed; `test_unreadable_pointer_fails_closed_instead_of_promoting` in `src/trade-matcher/tests/test_quality.py`).

Retrain threshold (new data): **25 new PTRs**. A few filings add a handful of rows to a ~8,000-row training set and can't move test F1. 25 PTRs is about 250 trade rows, roughly a week of filings in an active month. The December 8 full pipeline took about 4h34m, including batch prediction; the workflow now allows up to six hours including builds and serving reloads.

## Retraining recovery and remaining submission checks

The scheduled run detected 38 new filings and submitted Vertex pipeline `trade-matcher-20261208030020`. Vertex completed all six steps successfully. Candidate F1 was **0.8252**, below the served model's **0.8396**, so the gate correctly kept the old model. New batch predictions were produced using that served model. The original GitHub job timed out at four hours before recording the decision or reloading either API.

**Recovery is complete.** On December 13, [Retrain run 49170912354](https://github.com/emansyl/ac215_CapitolGains/actions/runs/49170912354) ran successfully from `milestone5` using the existing pipeline ID. It verified Vertex success, recorded the production model pointer, reloaded the Cloud Run API and passed its smoke test, then restarted the GKE trade-matcher and waited for a successful rollout. It skipped new-data checks, image builds and pipeline submission, so no additional training job was started. The recovery steps and original Vertex results are recorded in [`evidence/retrain-status.json`](evidence/retrain-status.json). No further recovery run is needed for this pipeline.

This evidence covers the scheduled Vertex run followed by a successful manual recovery, rather than one uninterrupted automatic workflow. The workflow now allows six hours for future runs. The existing-run resume path remains available for interruptions: failed/canceled pipelines stop before reload, and short pipeline IDs resolve only inside the configured GCP project and region. A pipeline taking longer than six hours still needs recovery; the resume input avoids duplicate training but is not an asynchronous completion controller.

Factual trade questions now use the computed answer with `[F]`; general filing questions continue to use Gemma and the streaming controls. This also bypasses previously cached hallucinated trade answers.

The repository includes the video, blog, scaling evidence and QR code. Each team member must still complete the self/peer forms and confirm course-portal submission. The stock Ollama/Postgres/proxy images have container checks rather than unit tests of third-party internals; confirm that testing scope with the TF if needed.

## Showcase (Dec 14)

- Public URL: https://frontend-app-64dmk7w5la-uc.a.run.app (Cloud Run, HTTPS). GKE serves the same build at http://136.64.231.132 (the LoadBalancer IP `9_deploy_gke.sh` prints).
- QR code: [`showcase_qr.png`](showcase_qr.png)
- Demo question: "Who in Congress sold Microsoft stock?"

## Other deliverables

| Deliverable | Where |
| --- | --- |
| Blog post (**739 words**, general audience, with a diagram and screenshots) | [`BLOG.md`](BLOG.md), [`architecture.png`](architecture.png) |
| Final video (5:41, 1080p MP4) | [`CapitolGains_video.mp4`](CapitolGains_video.mp4) |
| 6-minute video: voiceover script (5 speakers x 1:12), slide and demo cues | [`VIDEO_SCRIPT.md`](VIDEO_SCRIPT.md) |
| Self and peer review forms | Each team member submits their own |

## Cost and teardown

The cluster fee is covered by GKE's free tier for one zonal cluster. Two spot e2-standard-4 nodes cost about $2-3 a day. For the showcase, `ON_DEMAND=1 ./8_setup_gke.sh` adds a regular node pool so spot reclaims can't interrupt the demo. After grading, `./teardown_gke.sh` deletes the cluster; Cloud Run keeps serving the site.
