"""LoRA fine-tune of a small LLM on the trade -> ticker examples, tracked in Weights & Biases.

What every run logs to W&B (so it can be reproduced and compared, Lecture 13):
- config: the YAML file (also saved as an artifact), seed, git SHA, image tag, dataset version, library versions
- metrics: train loss / lr every `log_every` steps, val accuracy every `eval_every` steps, final test metrics for
  the fine-tuned model *and* the rule baseline on the same rows (so the comparison is in one place)
- a table of test predictions (input, gold, prediction, confidence) for error analysis
- the LoRA adapter as a W&B artifact (`trade-matcher-adapter`), plus a copy in Cloud Storage at `output_uri`
- a checkpoint per epoch; `resume_from` restarts from one after a crash or a preempted Vertex job
"""

import json
import logging
import os

# HF tokenizers thread pool deadlocks if the process forks after using it (W&B starts helper processes).
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
import platform
import random
import tempfile
import time
from pathlib import Path
from typing import Any

import torch
import yaml

from trade_matcher import storage
from trade_matcher.dataset import NONE, read_jsonl
from trade_matcher.evaluate import evaluate
from trade_matcher.model import add_lora, collate, encode_example, generate, load_base, pick_device
from trade_matcher.prompt import parse_output

log = logging.getLogger(__name__)

DEFAULTS = {
    "base_model": "Qwen/Qwen2.5-0.5B-Instruct",
    "base_revision": None,
    "lora_r": 16,
    "lora_alpha": 32,
    "lora_dropout": 0.05,
    "target_modules": ["q_proj", "k_proj", "v_proj", "o_proj"],
    "lr": 2e-4,
    "epochs": 2,
    "batch_size": 16,
    "grad_accum": 1,
    "max_seq_len": 256,
    "max_steps": 0,  # >0 stops early (smoke runs)
    "warmup_ratio": 0.05,
    "log_every": 10,
    "eval_every": 100,
    "eval_samples": 200,
    "confidence_threshold": 0.6,
    "seed": 215,
    "device": "auto",
    "data_dir": "data/processed/trade-matcher",
    "output_uri": "outputs/trade-matcher",
    "max_train_examples": 0,
    "max_test_examples": 0,
    "wandb_project": "capitolgains-trade-matcher",
    "run_name": None,
    "resume_from": None,
    "compare_baseline": True,
}


def load_config(path: str | None, overrides: dict | None = None) -> dict:
    config = dict(DEFAULTS)
    if path:
        config.update(yaml.safe_load(Path(path).read_text()) or {})
    config.update({k: v for k, v in (overrides or {}).items() if v is not None})
    return config


def set_seed(seed: int):
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def init_wandb(config: dict, dataset_summary: dict):
    import peft
    import transformers
    import wandb

    run = wandb.init(
        project=config["wandb_project"],
        entity=os.environ.get("WANDB_ENTITY") or None,
        name=config["run_name"],
        job_type="train",
        config={
            **config,
            "dataset": dataset_summary,
            "git_sha": os.environ.get("GIT_SHA", "local"),
            "image_tag": os.environ.get("IMAGE_TAG", "local"),
            "vertex_job": os.environ.get("CLOUD_ML_JOB_ID"),
            "versions": {
                "torch": torch.__version__,
                "transformers": transformers.__version__,
                "peft": peft.__version__,
                "python": platform.python_version(),
            },
        },
        tags=[config["base_model"].split("/")[-1], "lora"],
    )
    return wandb, run


def model_predictor(model, tok, device, threshold, known_tickers: set[str] | None = None):
    """predict(example) for evaluate(), but batched: call .warm(examples) first to decode all at once."""
    cache: dict[str, tuple[str | None, bool, float, str]] = {}

    def key(ex):
        return f"{ex['input']}|{ex.get('asset_type_code')}"

    def warm(examples):
        todo = [e for e in examples if key(e) not in cache]
        for ex, (raw, conf) in zip(todo, generate(model, tok, todo, device)):
            ticker = parse_output(raw)
            unknown = ticker is not None and known_tickers is not None and ticker not in known_tickers
            cache[key(ex)] = (ticker, conf < threshold or unknown, conf, raw)

    def predict(ex):
        if key(ex) not in cache:
            warm([ex])
        ticker, unsure, _, _ = cache[key(ex)]
        return ticker, unsure

    predict.warm = warm  # type: ignore[attr-defined]
    predict.cache = cache  # type: ignore[attr-defined]
    predict.key = key  # type: ignore[attr-defined]
    return predict


def train(config: dict) -> dict:
    """Runs one training job end to end. Returns the final metrics (also written to metrics.json)."""
    set_seed(config["seed"])
    device = pick_device(config["device"])
    data_dir = Path(config["data_dir"])
    train_rows = read_jsonl(data_dir / "train.jsonl")
    val_rows = read_jsonl(data_dir / "val.jsonl")
    test_rows = read_jsonl(data_dir / "test.jsonl")
    if config["max_train_examples"]:
        train_rows = train_rows[: config["max_train_examples"]]
    if config["max_test_examples"]:
        test_rows = test_rows[: config["max_test_examples"]]
    summary_file = data_dir / "summary.json"
    dataset_summary = json.loads(summary_file.read_text()) if summary_file.exists() else {}
    log.info(f"device={device} train={len(train_rows)} val={len(val_rows)} test={len(test_rows)}")

    wandb, run = init_wandb(config, dataset_summary)
    model, tok = load_base(config["base_model"], device, config["base_revision"])
    model = add_lora(model, config["lora_r"], config["lora_alpha"], config["lora_dropout"], config["target_modules"])
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    wandb.config.update({"trainable_params": trainable, "total_params": total, "resolved_device": device})
    log.info(f"trainable params {trainable:,} of {total:,}")

    encoded = [encode_example(tok, ex, config["max_seq_len"]) for ex in train_rows]
    steps_per_epoch = max(1, len(encoded) // (config["batch_size"] * config["grad_accum"]))
    total_steps = config["max_steps"] or steps_per_epoch * config["epochs"]
    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=config["lr"])
    warmup = max(1, int(total_steps * config["warmup_ratio"]))
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda s: min(1.0, (s + 1) / warmup) * max(0.0, 1 - s / max(total_steps, 1))
    )

    work = Path(tempfile.mkdtemp(prefix="trade-matcher-"))
    start_epoch, step = 0, 0
    if config["resume_from"]:
        ckpt_dir = storage.download_dir(config["resume_from"], work / "resume")
        state = torch.load(ckpt_dir / "trainer_state.pt", map_location=device)
        from peft import set_peft_model_state_dict

        set_peft_model_state_dict(model, torch.load(ckpt_dir / "adapter_state.pt", map_location=device))
        optimizer.load_state_dict(state["optimizer"])
        scheduler.load_state_dict(state["scheduler"])
        start_epoch, step = state["epoch"] + 1, state["step"]
        log.info(f"resumed from {config['resume_from']} at epoch {start_epoch}, step {step}")

    val_sample = val_rows[: config["eval_samples"]]
    started = time.time()
    done = False
    for epoch in range(start_epoch, config["epochs"]):
        random.Random(config["seed"] + epoch).shuffle(encoded)
        model.train()
        for i in range(0, len(encoded), config["batch_size"]):
            batch = collate(encoded[i : i + config["batch_size"]], tok.pad_token_id)
            batch = {k: v.to(device) for k, v in batch.items()}
            loss = model(**batch).loss / config["grad_accum"]
            loss.backward()
            if (i // config["batch_size"] + 1) % config["grad_accum"]:
                continue
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            optimizer.zero_grad()
            step += 1
            if step % config["log_every"] == 0 or step == 1:
                log.info(f"step {step}/{total_steps} loss {loss.item() * config['grad_accum']:.4f}")
                wandb.log(
                    {
                        "train/loss": loss.item() * config["grad_accum"],
                        "train/lr": scheduler.get_last_lr()[0],
                        "train/epoch": epoch + i / len(encoded),
                        "train/examples_per_s": step * config["batch_size"] / (time.time() - started),
                    },
                    step=step,
                )
            if val_sample and step % config["eval_every"] == 0:
                predict = model_predictor(model, tok, device, config["confidence_threshold"])
                predict.warm(val_sample)
                metrics, _ = evaluate(predict, val_sample)
                wandb.log({f"val/{k}": v for k, v in metrics.items() if v is not None}, step=step)
                log.info(f"step {step} val accuracy {metrics['accuracy']} f1 {metrics['f1']}")
                model.train()
            if step >= total_steps:
                done = True
                break
        save_checkpoint(model, optimizer, scheduler, epoch, step, work / f"checkpoint-epoch{epoch}")
        storage.upload_dir(work / f"checkpoint-epoch{epoch}", f"{config['output_uri']}/checkpoint-epoch{epoch}")
        if done:
            break

    # Final evaluation on the held-out test companies: fine-tuned model vs rule baseline, same rows.
    from trade_matcher.rules import RuleMatcher, sec_companies

    # Offline smoke runs/tests skip the SEC list (a download): no unknown-ticker flag and no baseline row.
    known = set(sec_companies().values()) if config["compare_baseline"] else None
    predict = model_predictor(model, tok, device, config["confidence_threshold"], known)
    predict.warm(test_rows)
    model_metrics, rows = evaluate(predict, test_rows)
    results: dict[str, Any] = {"test": model_metrics, "train_seconds": round(time.time() - started, 1), "steps": step}
    wandb.log({f"test/{k}": v for k, v in model_metrics.items() if v is not None}, step=step)
    if known is not None:
        rules = RuleMatcher()
        baseline, _ = evaluate(lambda ex: _rule_predict(rules, ex), test_rows)
        results["baseline_test"] = baseline
        wandb.log({f"baseline/{k}": v for k, v in baseline.items() if v is not None}, step=step)

    table = wandb.Table(columns=["input", "type", "gold", "pred", "confidence", "unsure", "correct"])
    for r in rows[:500]:
        conf = predict.cache[predict.key(r)][2]
        table.add_data(
            r["input"], r.get("asset_type_code"), r["label"], r["pred"], round(conf, 3), r["unsure"], r["correct"]
        )
    wandb.log({"test/predictions": table}, step=step)

    out = work / "final"
    model.save_pretrained(out / "adapter")
    tok.save_pretrained(out / "adapter")
    serving = {
        "base_model": config["base_model"],
        "base_revision": config["base_revision"],
        "confidence_threshold": config["confidence_threshold"],
        "wandb_run": run.path if run else None,
        "dataset_version": dataset_summary.get("dataset_version"),
        "candidates": dataset_summary.get("candidate_recall_at_5") is not None,
        "git_sha": os.environ.get("GIT_SHA", "local"),
    }
    (out / "serving.json").write_text(json.dumps(serving, indent=2))
    (out / "metrics.json").write_text(json.dumps(results, indent=2))
    (out / "config.yaml").write_text(yaml.safe_dump(config))
    storage.upload_dir(out, config["output_uri"])

    artifact = wandb.Artifact("trade-matcher-adapter", type="model", metadata={**serving, **results["test"]})
    artifact.add_dir(str(out))
    run.log_artifact(artifact)
    run.summary.update({"output_uri": config["output_uri"], **{f"final/{k}": v for k, v in model_metrics.items()}})
    run.finish()
    log.info(f"test metrics {model_metrics}; saved to {config['output_uri']}")
    return results


def _rule_predict(rules, ex):
    m = rules.match(ex["input"], ex.get("asset_type_code"), use_explicit=False)
    return m.ticker, m.unsure


def save_checkpoint(model, optimizer, scheduler, epoch, step, path: Path):
    from peft import get_peft_model_state_dict

    path.mkdir(parents=True, exist_ok=True)
    torch.save(get_peft_model_state_dict(model), path / "adapter_state.pt")
    torch.save(
        {"optimizer": optimizer.state_dict(), "scheduler": scheduler.state_dict(), "epoch": epoch, "step": step},
        path / "trainer_state.pt",
    )


__all__ = ["DEFAULTS", "NONE", "load_config", "train"]
