"""Tiny-model tests (Lecture 13 pattern): random 2-layer Qwen2 + char tokenizer. They prove the training and
decoding code *runs* and keeps its contracts; whether the model is *good* is what the W&B runs measure."""

import json

import pytest

from tests.conftest import make_examples
from trade_matcher.dataset import write_jsonl
from trade_matcher.model import collate, encode_example, generate
from trade_matcher.prompt import build_prompt

pytestmark = pytest.mark.smoke  # every test here runs the tiny random-weight model: does it *run*?


@pytest.mark.unit
def test_prompt_tokens_are_masked_out_of_the_loss(tiny):
    _, tok = tiny
    enc = encode_example(tok, {"input": "Apple Inc.", "asset_type_code": "ST", "label": "AAPL"}, max_len=256)
    n_prompt = len(tok(build_prompt("Apple Inc.", "ST"), add_special_tokens=False)["input_ids"])
    assert all(label == -100 for label in enc["labels"][:n_prompt])
    assert all(label != -100 for label in enc["labels"][n_prompt:])
    assert tok.decode(enc["input_ids"][n_prompt:], skip_special_tokens=True) == " AAPL\n"


@pytest.mark.unit
def test_long_prompts_are_truncated_but_keep_the_answer(tiny):
    _, tok = tiny
    enc = encode_example(tok, {"input": "x" * 1000, "label": "AAPL"}, max_len=64)
    assert len(enc["input_ids"]) == 64 and enc["labels"][-1] == tok.eos_token_id


@pytest.mark.unit
def test_collate_pads_right(tiny):
    _, tok = tiny
    a = encode_example(tok, {"input": "A", "label": "A"}, 128)
    b = encode_example(tok, {"input": "Longer name", "label": "B"}, 128)
    batch = collate([a, b], tok.pad_token_id)
    assert batch["input_ids"].shape == batch["labels"].shape == batch["attention_mask"].shape
    assert batch["attention_mask"][0].sum() == len(a["input_ids"])
    assert batch["labels"][0, len(a["input_ids"]) :].eq(-100).all()


@pytest.mark.unit
def test_generate_returns_text_and_a_probability(tiny):
    model, tok = tiny
    out = generate(
        model, tok, [{"input": "Apple Inc.", "asset_type_code": "ST"}, {"input": "Bitcoin"}], "cpu", max_new_tokens=4
    )
    assert len(out) == 2
    for text, conf in out:
        assert isinstance(text, str) and 0.0 <= conf <= 1.0


@pytest.fixture
def data_dir(tmp_path):
    examples = make_examples(n_companies=30)
    for name, rows in {"train": examples[:60], "val": examples[60:75], "test": examples[75:]}.items():
        write_jsonl(tmp_path / f"{name}.jsonl", rows)
    (tmp_path / "summary.json").write_text(json.dumps({"dataset_version": "test"}))
    return tmp_path


@pytest.mark.slow
@pytest.mark.integration
def test_smoke_train_writes_adapter_metrics_and_resumes(data_dir, tmp_path, monkeypatch):
    """Smoke test: a few gradient steps end to end, W&B offline. Then resume from the epoch checkpoint."""
    monkeypatch.setenv("WANDB_MODE", "offline")
    monkeypatch.setenv("WANDB_DIR", str(tmp_path))
    from trade_matcher.train import load_config, train

    out = tmp_path / "run"
    config = load_config(
        None,
        {
            "base_model": "tiny",
            "data_dir": str(data_dir),
            "output_uri": str(out),
            "epochs": 1,
            "batch_size": 8,
            "max_steps": 3,
            "eval_every": 2,
            "eval_samples": 4,
            "device": "cpu",
            "compare_baseline": False,
            "target_modules": ["q_proj", "v_proj"],
            "log_every": 1,
        },
    )
    results = train(config)
    assert results["steps"] == 3
    assert (out / "adapter" / "adapter_config.json").exists()
    assert (out / "checkpoint-epoch0" / "trainer_state.pt").exists()
    saved = json.loads((out / "metrics.json").read_text())
    assert set(saved["test"]) >= {"f1", "precision", "recall", "accuracy", "unsure_rate"}
    serving = json.loads((out / "serving.json").read_text())
    assert serving["base_model"] == "tiny" and serving["dataset_version"] == "test"

    resumed = train(
        {
            **config,
            "epochs": 2,
            "max_steps": 5,
            "resume_from": str(out / "checkpoint-epoch0"),
            "output_uri": str(tmp_path / "run2"),
        }
    )
    assert resumed["steps"] == 5


@pytest.mark.slow
@pytest.mark.integration
def test_finetuned_matcher_loads_the_saved_model(data_dir, tmp_path, monkeypatch, rules):
    monkeypatch.setenv("WANDB_MODE", "offline")
    monkeypatch.setenv("WANDB_DIR", str(tmp_path))
    from trade_matcher.predict import TradeMatcher
    from trade_matcher.train import load_config, train

    out = tmp_path / "run"
    train(
        load_config(
            None,
            {
                "base_model": "tiny",
                "data_dir": str(data_dir),
                "output_uri": str(out),
                "epochs": 1,
                "max_steps": 1,
                "device": "cpu",
                "compare_baseline": False,
                "target_modules": ["q_proj"],
            },
        )
    )
    matcher = TradeMatcher(rules)
    matcher.load_model(str(out))
    assert matcher.backend == "finetuned" and matcher.model_version == "run"
    explicit, tbill, hard = matcher.match_many(
        [
            {"asset_text": "Apple Inc. (AAPL)", "asset_type_code": "ST"},
            {"asset_text": "US Treasury Bill", "asset_type_code": "GS"},
            {"asset_text": "Apple Inc. - Common Stock", "asset_type_code": "ST"},
        ]
    )
    assert explicit.method == "explicit" and explicit.ticker == "AAPL"
    assert tbill.ticker is None and tbill.method == "rules"
    assert hard.method == "model" and "confidence" in hard.extra
    assert hard.unsure  # a random model is never confident enough, so its answer is flagged


@pytest.mark.unit
def test_int8_quantization_compresses_the_blocks_and_still_generates():
    import torch

    from trade_matcher.model import generate, quantize_int8, tiny_model, tiny_tokenizer

    tok = tiny_tokenizer()
    model = tiny_model(len(tok))
    q = quantize_int8(model)
    block_weight = q.model.layers[0].self_attn.q_proj.weight
    assert type(block_weight) is not torch.nn.Parameter or block_weight.dtype != torch.float32  # int8-backed
    assert q.lm_head.weight.dtype == torch.float32  # tied output layer left alone
    out = generate(q, tok, [{"input": "Apple Inc", "asset_type_code": "ST"}], "cpu", max_new_tokens=3)
    assert len(out) == 1 and 0.0 <= out[0][1] <= 1.0
