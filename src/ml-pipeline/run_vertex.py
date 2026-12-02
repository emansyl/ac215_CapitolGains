"""Submit trade-matcher work to Vertex AI. Runs from GitHub Actions (keyless, Workload Identity Federation) or from
a laptop after `gcloud auth application-default login`.

    python run_vertex.py pipeline --tag <image tag> [--epochs 2] [--wait]     # the full Vertex AI pipeline
    python run_vertex.py train    --tag <image tag> [--config ...] [--wait]   # just a serverless training job

Both run as the runtime service account and write to gs://<project>-models/trade-matcher/. The training job is a
Vertex AI custom job running the same container as the pipeline's train step (`cli.py train`), on CPU by default
(n1-standard-8: a 0.5B LoRA finishes in ~30 min, ~$0.20). --gpu switches to one NVIDIA L4 (g2-standard-8) when the
project has GPU quota.
"""

import argparse
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from google.cloud import aiplatform

from pipeline import compile_pipeline

PROJECT = os.environ.get("PROJECT_ID", "capitolgains-512204")
REGION = os.environ.get("REGION", "us-central1")
DATA_BUCKET = os.environ.get("DATA_BUCKET", f"{PROJECT}-data")
MODEL_BUCKET = os.environ.get("MODEL_BUCKET", f"{PROJECT}-models")
RUNTIME_SA = os.environ.get("RUNTIME_SA", f"capitolgains-runtime@{PROJECT}.iam.gserviceaccount.com")
WANDB_SECRET = f"projects/{PROJECT}/secrets/wandb-api-key/versions/latest"


def image(name: str, tag: str) -> str:
    return f"{REGION}-docker.pkg.dev/{PROJECT}/capitolgains/{name}:{tag}"


def layout(run_id: str) -> dict[str, str]:
    """Where everything for one run lives. The only place the bucket layout is defined."""
    root = f"gs://{MODEL_BUCKET}/trade-matcher"
    return {
        "corpus_uri": f"gs://{DATA_BUCKET}/raw/house/ptr-corpus",
        "corpus_fuse_dir": f"/gcs/{DATA_BUCKET}/raw/house/ptr-corpus",
        "run_dir": f"{root}/pipeline/{run_id}",
        "model_uri": f"{root}/runs/{run_id}",
        "pointer_uri": f"{root}/production.json",
        "latest_uri": f"{root}/predictions/latest.txt",
    }


def new_run_id(prefix: str) -> str:
    return f"{prefix}-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}"


def submit_pipeline(tag: str, epochs: int, years: str, wait: bool) -> str:
    run_id = new_run_id("tm")
    spec = Path(tempfile.mkdtemp()) / "pipeline.yaml"
    compile_pipeline(str(spec), image("trade-matcher", tag), image("data-collector", tag))
    aiplatform.init(project=PROJECT, location=REGION, staging_bucket=f"gs://{MODEL_BUCKET}/staging")
    job = aiplatform.PipelineJob(
        display_name=f"trade-matcher-{run_id}",
        template_path=str(spec),
        pipeline_root=f"gs://{MODEL_BUCKET}/pipeline-root",
        parameter_values={
            **layout(run_id),
            "run_name": run_id,
            "epochs": epochs,
            "years": years,
            "wandb_secret": WANDB_SECRET,
        },
        labels={"app": "capitolgains", "image_tag": tag},
        enable_caching=True,
    )
    job.submit(service_account=RUNTIME_SA)
    print(f"pipeline {job.resource_name}\nconsole  {job._dashboard_uri()}\nrun_id   {run_id}")
    if wait:
        job.wait()
        print(f"state    {getattr(job.state, 'name', job.state)}")
    return run_id


def submit_training(tag: str, config: str, data_dir: str | None, gpu: bool, wait: bool) -> str:
    run_id = new_run_id("train")
    paths = layout(run_id)
    aiplatform.init(project=PROJECT, location=REGION, staging_bucket=f"gs://{MODEL_BUCKET}/staging")
    machine = (
        {"machine_type": "g2-standard-8", "accelerator_type": "NVIDIA_L4", "accelerator_count": 1}
        if gpu
        else {"machine_type": "n1-standard-8"}
    )
    data_dir = data_dir or latest_dataset()
    job = aiplatform.CustomJob(
        display_name=f"trade-matcher-{run_id}",
        worker_pool_specs=[
            {
                "machine_spec": machine,
                "replica_count": 1,
                "container_spec": {
                    "image_uri": image("trade-matcher", tag),
                    "args": [
                        "--wandb-secret",
                        WANDB_SECRET,
                        "train",
                        "--config",
                        config,
                        "--set",
                        f"data_dir={data_dir}",
                        "--set",
                        f"output_uri={paths['model_uri']}",
                        "--set",
                        f"run_name={run_id}",
                    ],
                    "env": [
                        {"name": "IMAGE_TAG", "value": tag},
                        {"name": "GIT_SHA", "value": os.environ.get("GITHUB_SHA", tag)},
                    ],
                },
            }
        ],
        labels={"app": "capitolgains", "image_tag": tag},
    )
    job.submit(service_account=RUNTIME_SA)
    print(f"custom job {job.resource_name}\nrun_id     {run_id}\noutput     {paths['model_uri']}")
    if wait:
        job.wait()
        print(f"state      {getattr(job.state, 'name', job.state)}")
    return run_id


def latest_dataset() -> str:
    """The most recent pipeline run's dataset folder (so a standalone training job trains on known data)."""
    from google.cloud import storage  # type: ignore[attr-defined]

    blobs = storage.Client().list_blobs(
        MODEL_BUCKET, prefix="trade-matcher/pipeline/", match_glob="**/dataset/summary.json"
    )
    newest = max(blobs, key=lambda b: b.updated, default=None)
    if newest is None:
        raise SystemExit("no dataset in the bucket yet: run the pipeline once, or pass --data-dir gs://...")
    return f"gs://{MODEL_BUCKET}/{newest.name.removesuffix('/summary.json')}"


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("pipeline")
    s.add_argument("--tag", required=True)
    s.add_argument("--epochs", type=int, default=2)
    s.add_argument("--years", default="2025,2026")
    s.add_argument("--wait", action="store_true")
    s = sub.add_parser("train")
    s.add_argument("--tag", required=True)
    s.add_argument("--config", default="configs/qwen05b_lora.yaml")
    s.add_argument("--data-dir")
    s.add_argument("--gpu", action="store_true")
    s.add_argument("--wait", action="store_true")
    a = p.parse_args()
    if a.cmd == "pipeline":
        submit_pipeline(a.tag, a.epochs, a.years, a.wait)
    else:
        submit_training(a.tag, a.config, a.data_dir, a.gpu, a.wait)


if __name__ == "__main__":
    main()
