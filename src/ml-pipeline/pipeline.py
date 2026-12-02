"""Vertex AI pipeline (KFP v2): House PTR PDFs -> trades -> dataset -> LoRA training -> promote -> batch predictions.

    pull-ptr-corpus   data-collector image   new PTR PDFs since the last run -> gs://<data bucket>/raw/house/ptr-corpus
    extract-trades    trade-matcher image    PDFs -> trades.jsonl (every row of every PTR; scanned ones by OCR)
    build-dataset     trade-matcher image    trades -> labeled, company-split train/val/test (+ dataset version)
    train             trade-matcher image    LoRA fine-tune on an 8 vCPU / 32 GB worker, tracked in W&B
    promote           trade-matcher image    moves production.json only if test F1 >= the served model's
    batch-predict     trade-matcher image    the production model labels every trade -> trade_matches.jsonl

Each step is a container that runs one `cli.py` subcommand, and steps hand data to each other only through Cloud
Storage paths (Lecture 15), so any step can be rerun on its own. Caching is off for the steps that must see new
filings or make a new model (pull, extract, train, batch-predict); every run writes to its own run folder.
Images are fixed when the pipeline is compiled (the CI passes the commit's tag), so a compiled pipeline.yaml is a
complete record of which code ran.
"""

from kfp import compiler, dsl


def build_pipeline(trade_matcher_image: str, collector_image: str):
    def cat(*parts):
        return dsl.ConcatPlaceholder(list(parts))

    @dsl.container_component
    def pull_ptr_corpus(corpus_fuse_dir: str, years: str):
        return dsl.ContainerSpec(
            image=collector_image,
            command=["sh", "-c"],
            # The bucket is mounted at /gcs/<bucket> on Vertex (Cloud Storage FUSE), so the collector writes to
            # it like a local folder, same as the Cloud Run job's volume mount.
            args=['CORPUS_DIR="$0" PTR_YEARS="$1" python pull_ptr_corpus.py', corpus_fuse_dir, years],
        )

    @dsl.container_component
    def extract_trades(corpus_uri: str, run_dir: str):
        return dsl.ContainerSpec(
            image=trade_matcher_image, args=["extract", "--corpus", corpus_uri, "--out", cat(run_dir, "/trades.jsonl")]
        )

    @dsl.container_component
    def build_dataset(run_dir: str):
        return dsl.ContainerSpec(
            image=trade_matcher_image,
            args=["dataset", "--trades", cat(run_dir, "/trades.jsonl"), "--out-dir", cat(run_dir, "/dataset")],
        )

    @dsl.container_component
    def train(run_dir: str, model_uri: str, config: str, epochs: int, run_name: str, wandb_secret: str):
        return dsl.ContainerSpec(
            image=trade_matcher_image,
            args=[
                "--wandb-secret", wandb_secret, "train", "--config", config,
                "--set", cat("data_dir=", run_dir, "/dataset"),
                "--set", cat("output_uri=", model_uri),
                "--set", cat("epochs=", epochs),
                "--set", cat("run_name=", run_name),
            ],
        )  # fmt: skip

    @dsl.container_component
    def promote(model_uri: str, pointer_uri: str, min_f1: float, decision: dsl.OutputPath(str)):  # type: ignore[valid-type]
        return dsl.ContainerSpec(
            image=trade_matcher_image,
            args=[
                "promote",
                "--candidate",
                model_uri,
                "--pointer",
                pointer_uri,
                "--min-f1",
                min_f1,
                "--decision-out",
                decision,
            ],
        )

    @dsl.container_component
    def batch_predict(pointer_uri: str, run_dir: str, latest_uri: str):
        return dsl.ContainerSpec(
            image=trade_matcher_image,
            args=[
                "predict", "--model-uri", pointer_uri, "--trades", cat(run_dir, "/trades.jsonl"),
                "--out", cat(run_dir, "/trade_matches.jsonl"), "--latest-pointer", latest_uri,
            ],
        )  # fmt: skip

    @dsl.pipeline(name="trade-matcher", description="PTR PDFs -> trade-to-ticker model -> batch predictions")
    def trade_matcher_pipeline(
        corpus_uri: str,
        corpus_fuse_dir: str,
        run_dir: str,
        model_uri: str,
        pointer_uri: str,
        latest_uri: str,
        run_name: str,
        years: str = "2025,2026",
        config: str = "configs/qwen05b_lora.yaml",
        epochs: int = 2,
        min_f1: float = 0.5,
        wandb_secret: str = "",
    ):
        """All paths are passed in by run_pipeline.py (one place decides the bucket layout)."""
        # Always runs: it re-downloads only the yearly index and PDFs not already in the bucket (~1 min).
        pull = pull_ptr_corpus(corpus_fuse_dir=corpus_fuse_dir, years=years).set_display_name("pull-ptr-corpus")
        pull.set_caching_options(False)

        extract = extract_trades(corpus_uri=corpus_uri, run_dir=run_dir).set_display_name("extract-trades")
        extract.after(pull)
        extract.set_caching_options(False)
        extract.set_cpu_limit("8").set_memory_limit("16G")  # OCR runs one process per CPU

        dataset = build_dataset(run_dir=run_dir).set_display_name("build-dataset").after(extract)

        trained = train(
            run_dir=run_dir,
            model_uri=model_uri,
            config=config,
            epochs=epochs,
            run_name=run_name,
            wandb_secret=wandb_secret,
        )
        trained.set_display_name("train").after(dataset)
        trained.set_cpu_limit("8").set_memory_limit("32G")
        trained.set_caching_options(False)
        # Images are tagged with the commit's short SHA (ml.yml, 2_build_images.sh), so the tag identifies the code.
        tag = trade_matcher_image.rsplit(":", 1)[-1]
        trained.set_env_variable("GIT_SHA", tag).set_env_variable("IMAGE_TAG", tag)

        decided = promote(model_uri=model_uri, pointer_uri=pointer_uri, min_f1=min_f1)
        decided.set_display_name("promote").after(trained)

        predicted = batch_predict(pointer_uri=pointer_uri, run_dir=run_dir, latest_uri=latest_uri)
        predicted.set_display_name("batch-predict").after(decided)
        predicted.set_cpu_limit("4").set_memory_limit("16G")
        predicted.set_caching_options(False)

    return trade_matcher_pipeline


STEPS = ["pull-ptr-corpus", "extract-trades", "build-dataset", "train", "promote", "batch-predict"]


def compile_pipeline(path: str, trade_matcher_image: str, collector_image: str) -> str:
    compiler.Compiler().compile(build_pipeline(trade_matcher_image, collector_image), package_path=path)
    return path


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--trade-matcher-image", default="trade-matcher:local")
    p.add_argument("--collector-image", default="data-collector:local")
    p.add_argument("--out", default="pipeline.yaml")
    a = p.parse_args()
    print(compile_pipeline(a.out, a.trade_matcher_image, a.collector_image))
