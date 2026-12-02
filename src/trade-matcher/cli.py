"""One CLI for every step of the trade-matcher, so each step runs the same way on a laptop, in Docker, as a
Vertex AI custom job, or as a Vertex AI pipeline component. Paths may be local or gs://.

    python cli.py extract  --corpus data/raw/house/ptr-corpus --out data/processed/trade-matcher/trades.jsonl
    python cli.py dataset  --trades data/processed/trade-matcher/trades.jsonl --out-dir data/processed/trade-matcher
    python cli.py baseline --data-dir data/processed/trade-matcher          # rule baseline, logged to W&B
    python cli.py train    --config configs/qwen05b_lora.yaml [--set epochs=1 --set output_uri=gs://...]
    python cli.py promote  --candidate gs://.../runs/<id> --pointer gs://.../production.json
    python cli.py predict  --model-uri <folder or pointer> --trades ... --out .../trade_matches.jsonl
    python cli.py serve    [--port 8080]
"""

import argparse
import json
import logging
import os
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from trade_matcher import storage

log = logging.getLogger("trade-matcher")


def _extract_one(job):
    from trade_matcher.extract import extract_trades

    return extract_trades(*job)


def cmd_extract(args):
    corpus = storage.download_dir(args.corpus, Path(tempfile.mkdtemp(prefix="corpus-")))
    manifest_file = corpus / "corpus_manifest.json"
    metas, snapshot = {}, None
    if manifest_file.exists():
        # With a manifest, read exactly the PDFs it lists, so the corpus snapshot ID describes this data. Without
        # one (a hand-made folder), read every PDF.
        manifest = json.loads(manifest_file.read_text())
        snapshot = manifest["snapshot_id"]
        metas = {Path(f["path"]).name: f for f in manifest["files"]}
        pdfs = sorted(corpus / f["path"] for f in manifest["files"] if (corpus / f["path"]).exists())
    else:
        pdfs = sorted(corpus.rglob("*.pdf"))
    rows, empty, ocr_pdfs = [], 0, 0
    # OCR of scanned PTRs is the slow part (~10 s a page), so PDFs are read in parallel, one process per CPU, with
    # Tesseract held to one thread each.
    os.environ.setdefault("OMP_THREAD_LIMIT", "1")
    jobs = [(pdf, metas.get(pdf.name, {"doc_id": pdf.stem})) for pdf in pdfs]
    with ProcessPoolExecutor(max_workers=os.cpu_count()) as pool:
        results = list(pool.map(_extract_one, jobs, chunksize=4))
    for trades in results:
        empty += not trades
        ocr_pdfs += any(t.ocr for t in trades)
        rows += [{**t.to_dict(), "corpus_snapshot": snapshot} for t in trades]
    text = "".join(json.dumps(r) + "\n" for r in rows)
    storage.write_text(args.out, text)
    log.info(
        f"extracted {len(rows)} trades from {len(pdfs)} PTRs ({sum(r['ocr'] for r in rows)} rows by OCR from "
        f"{ocr_pdfs} scanned PTRs, {empty} PTRs with no rows), "
        f"corpus snapshot {snapshot} -> {args.out}"
    )


def cmd_dataset(args):
    from trade_matcher.dataset import build
    from trade_matcher.rules import RuleMatcher

    trades = [json.loads(line) for line in storage.read_text(args.trades).splitlines() if line.strip()]
    local = Path(tempfile.mkdtemp(prefix="dataset-")) if storage.is_gcs(args.out_dir) else Path(args.out_dir)
    summary = build(trades, local, seed=args.seed, matcher=None if args.no_candidates else RuleMatcher())
    storage.upload_dir(local, args.out_dir)
    log.info(f"dataset {summary['dataset_version']}: {json.dumps(summary)}")


def cmd_baseline(args):
    import wandb

    from trade_matcher.dataset import read_jsonl
    from trade_matcher.evaluate import evaluate
    from trade_matcher.rules import RuleMatcher

    data_dir = storage.download_dir(args.data_dir, Path(tempfile.mkdtemp(prefix="data-")))
    rows = read_jsonl(data_dir / "test.jsonl")
    rules = RuleMatcher()

    def predict(ex):
        m = rules.match(ex["input"], ex.get("asset_type_code"), use_explicit=False)
        return m.ticker, m.unsure

    metrics, results = evaluate(predict, rows)
    summary = json.loads((data_dir / "summary.json").read_text())
    run = wandb.init(
        project=args.wandb_project,
        job_type="baseline",
        name="rules-baseline",
        config={"dataset": summary, "method": "rules (SEC fuzzy name match)"},
    )
    wandb.log({f"test/{k}": v for k, v in metrics.items() if v is not None})
    table = wandb.Table(columns=["input", "type", "gold", "pred", "correct"])
    for r in results[:500]:
        table.add_data(r["input"], r.get("asset_type_code"), r["label"], r["pred"], r["correct"])
    wandb.log({"test/predictions": table})
    run.finish()
    print(json.dumps(metrics, indent=2))


def cmd_train(args):
    from trade_matcher.train import load_config, train

    overrides = {}
    for item in args.set or []:
        key, _, value = item.partition("=")
        overrides[key] = yaml_value(value)
    config = load_config(args.config, overrides)
    if storage.is_gcs(config["data_dir"]):
        config["data_dir"] = str(storage.download_dir(config["data_dir"], Path(tempfile.mkdtemp(prefix="data-"))))
    results = train(config)
    print(json.dumps(results, indent=2))


def yaml_value(text: str):
    import yaml

    return yaml.safe_load(text)


def read_metrics(model_uri: str) -> dict:
    return json.loads(storage.read_text(f"{model_uri.rstrip('/')}/metrics.json"))


def should_promote(candidate: dict, current: dict | None, min_f1: float = 0.0) -> tuple[bool, str]:
    """MS1 "safe retraining": a new model replaces the served one only if it is at least as good on test F1
    and doesn't output more wrong tickers (the worst error for users)."""
    new = candidate["test"]
    if new["f1"] < min_f1:
        return False, f"f1 {new['f1']} below the floor {min_f1}"
    if current is None:
        return True, "no production model yet"
    old = current["test"]
    if new["f1"] < old["f1"]:
        return False, f"f1 {new['f1']} < current {old['f1']}"
    if "wrong_ticker_rate" in old and new["wrong_ticker_rate"] > old["wrong_ticker_rate"] + 0.01:
        return False, f"wrong-ticker rate {new['wrong_ticker_rate']} > current {old['wrong_ticker_rate']}"
    return True, f"f1 {new['f1']} >= current {old['f1']}"


def served_metrics(pointer_uri: str) -> dict | None:
    """Metrics of the model production.json points at; None only when there is no pointer at all.

    Fails closed: a pointer that exists but cannot be read (bad JSON, storage error) raises, so the pipeline step
    fails instead of treating the served model as absent and promoting a weaker candidate. If the served model's
    own metrics.json is gone, the test metrics recorded in the pointer at promotion time are used instead."""
    if not storage.exists(pointer_uri):
        log.info(f"no production pointer at {pointer_uri}: first model")
        return None
    pointer = json.loads(storage.read_text(pointer_uri))
    if storage.exists(f"{pointer['model_uri'].rstrip('/')}/metrics.json"):
        return read_metrics(pointer["model_uri"])
    else:
        if "f1" not in pointer.get("test", {}):
            raise RuntimeError(f"served model {pointer['model_uri']} has no metrics and the pointer records none")
        log.warning(f"served model {pointer['model_uri']} has no metrics.json; using the pointer's recorded metrics")
        return {"test": pointer["test"]}


def cmd_promote(args):
    candidate = read_metrics(args.candidate)
    current = served_metrics(args.pointer)
    ok, reason = should_promote(candidate, current, args.min_f1)
    if ok:
        storage.write_text(args.pointer, json.dumps({"model_uri": args.candidate, "test": candidate["test"]}, indent=2))
    log.info(f"{'promoted' if ok else 'kept current model'}: {reason}")
    if args.decision_out:  # KFP output parameter file
        Path(args.decision_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.decision_out).write_text("true" if ok else "false")


resolve_model_uri = storage.resolve_model_uri


def cmd_predict(args):
    from trade_matcher.predict import TradeMatcher, batch_predict

    matcher = TradeMatcher()
    if args.model_uri:
        matcher.load_model(resolve_model_uri(args.model_uri))
    trades = [json.loads(line) for line in storage.read_text(args.trades).splitlines() if line.strip()]
    rows = batch_predict(matcher, trades)
    storage.write_text(args.out, "".join(json.dumps(r) + "\n" for r in rows))
    if args.latest_pointer:
        storage.write_text(args.latest_pointer, args.out)
    by_method: dict[str, int] = {}
    for r in rows:
        by_method[r["method"]] = by_method.get(r["method"], 0) + 1
    unsure = sum(r["unsure"] for r in rows)
    log.info(f"predicted {len(rows)} trades {by_method}, {unsure} unsure -> {args.out}")


def cmd_serve(args):
    import uvicorn

    uvicorn.run("trade_matcher.api:app", host="0.0.0.0", port=args.port, log_config=None)


def load_secret_env():
    """On Vertex AI, WANDB_API_KEY isn't injected as an env var; WANDB_SECRET names the Secret Manager secret
    (projects/<p>/secrets/wandb-api-key/versions/latest) and the job's service account reads it at startup."""
    secret = os.environ.get("WANDB_SECRET")  # or --wandb-secret, which main() copies here
    if secret and not os.environ.get("WANDB_API_KEY"):
        from google.cloud import secretmanager

        payload = secretmanager.SecretManagerServiceClient().access_secret_version(name=secret).payload
        os.environ["WANDB_API_KEY"] = payload.data.decode().strip()


def main(argv=None):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s trade-matcher %(message)s")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--wandb-secret", default="", help="Secret Manager version holding the W&B API key")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("extract", help="PTR PDFs -> trades.jsonl")
    s.add_argument("--corpus", required=True)
    s.add_argument("--out", required=True)
    s.set_defaults(fn=cmd_extract)

    s = sub.add_parser("dataset", help="trades.jsonl -> labeled train/val/test splits")
    s.add_argument("--trades", required=True)
    s.add_argument("--out-dir", required=True)
    s.add_argument("--seed", type=int, default=215)
    s.add_argument("--no-candidates", action="store_true", help="plain prompts (no SEC shortlist), for the ablation")
    s.set_defaults(fn=cmd_dataset)

    s = sub.add_parser("baseline", help="score the rule baseline on the test split (W&B)")
    s.add_argument("--data-dir", required=True)
    s.add_argument("--wandb-project", default="capitolgains-trade-matcher")
    s.set_defaults(fn=cmd_baseline)

    s = sub.add_parser("train", help="LoRA fine-tune (W&B)")
    s.add_argument("--config")
    s.add_argument("--set", action="append", help="override a config key, e.g. --set epochs=1")
    s.set_defaults(fn=cmd_train)

    s = sub.add_parser("promote", help="move the production pointer if the candidate is at least as good")
    s.add_argument("--candidate", required=True)
    s.add_argument("--pointer", required=True)
    s.add_argument("--min-f1", type=float, default=0.0)
    s.add_argument("--decision-out")
    s.set_defaults(fn=cmd_promote)

    s = sub.add_parser("predict", help="batch-predict every trade row")
    s.add_argument("--model-uri")
    s.add_argument("--trades", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--latest-pointer")
    s.set_defaults(fn=cmd_predict)

    s = sub.add_parser("serve", help="run the FastAPI service")
    s.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    s.set_defaults(fn=cmd_serve)

    args = p.parse_args(argv)
    if args.wandb_secret:
        os.environ["WANDB_SECRET"] = args.wandb_secret
    load_secret_env()
    args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
