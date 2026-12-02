"""Load a causal LM (+ LoRA), build training batches, and decode answers with a confidence score.

Kept independent of where the weights come from: Hugging Face Hub, a local folder, a gs:// folder (copied
down first, see storage.py), or "tiny", a randomly initialized 2-layer model with a character tokenizer used
by tests and smoke runs, so they run offline and in seconds (Lecture 13: test that it *runs* on a garbage
model before paying for a GPU to see if it *works*).
"""

import math
import string
from typing import Any

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, PreTrainedTokenizerFast

from trade_matcher.prompt import build_prompt, target

TINY = "tiny"


def pick_device(preferred: str = "auto") -> str:
    """By capability, not CPU architecture (Docker on a Mac and AWS Graviton both look like aarch64)."""
    if preferred != "auto":
        return preferred
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def tiny_tokenizer() -> PreTrainedTokenizerFast:
    """Character-level tokenizer over printable ASCII, built in memory (no download)."""
    from tokenizers import Tokenizer, decoders, models, pre_tokenizers

    vocab = {"<pad>": 0, "<eos>": 1, "<unk>": 2}
    for ch in string.printable:
        vocab.setdefault(ch, len(vocab))
    tok = Tokenizer(models.WordLevel(vocab=vocab, unk_token="<unk>"))
    tok.pre_tokenizer = pre_tokenizers.Split(pattern="", behavior="isolated")
    tok.decoder = decoders.Fuse()  # join characters back without spaces
    return PreTrainedTokenizerFast(tokenizer_object=tok, pad_token="<pad>", eos_token="<eos>", unk_token="<unk>")


def tiny_model(vocab_size: int, seed: int = 0):
    from transformers import Qwen2Config, Qwen2ForCausalLM

    torch.manual_seed(seed)
    config = Qwen2Config(
        vocab_size=vocab_size,
        hidden_size=32,
        intermediate_size=64,
        num_hidden_layers=2,
        num_attention_heads=2,
        num_key_value_heads=1,
        max_position_embeddings=512,
    )
    return Qwen2ForCausalLM(config)


def load_base(base_model: str, device: str = "cpu", revision: str | None = None):
    tok: Any
    if base_model == TINY:
        tok = tiny_tokenizer()
        return tiny_model(len(tok)).to(device), tok
    tok = AutoTokenizer.from_pretrained(base_model, revision=revision)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    dtype = torch.bfloat16 if device == "cuda" else torch.float32
    model: Any = AutoModelForCausalLM.from_pretrained(base_model, revision=revision, dtype=dtype)
    return model.to(device), tok


def add_lora(model, r: int, alpha: int, dropout: float, target_modules: list[str]):
    from peft import LoraConfig, get_peft_model

    config = LoraConfig(
        r=r, lora_alpha=alpha, lora_dropout=dropout, target_modules=target_modules, task_type="CAUSAL_LM"
    )
    return get_peft_model(model, config)


def load_finetuned(
    adapter_dir: str, base_model: str, device: str = "cpu", revision: str | None = None, quantize: str | None = None
):
    """Base model + saved LoRA adapter, merged for faster CPU inference; quantize="int8" compresses it for serving."""
    from peft import PeftModel

    model, tok = load_base(base_model, device, revision)
    model = PeftModel.from_pretrained(model, adapter_dir).merge_and_unload()
    if quantize == "int8":
        model = quantize_int8(model)
    elif quantize:
        raise ValueError(f"unknown quantize option {quantize!r} (use 'int8' or none)")
    model.eval()
    return model, tok


def quantize_int8(model):
    """Weight-only int8 for the Linear layers inside the transformer blocks: weights are stored as int8 with one
    scale per output channel, and the math still runs in float. The tied embedding / output layer stays float.

    Measured on the rag-v1 test split (330 rows, CPU): 1,976 MB -> 904 MB, test F1 0.840 -> 0.842, wrong-ticker rate
    10.0% -> 9.7%, ~13% slower. Full int8 (activations too, torch dynamic quantization) was rejected: F1 fell to
    ~0.25, because small Qwen models have large activation outliers that 8-bit activations can't represent.
    """
    import torch
    from torchao.quantization import Int8WeightOnlyConfig, quantize_

    def in_blocks(module, name):
        return isinstance(module, torch.nn.Linear) and ".layers." in f".{name}"

    quantize_(model, Int8WeightOnlyConfig(), filter_fn=in_blocks)
    return model


def encode_example(tok, ex: dict, max_len: int) -> dict:
    """Prompt tokens are masked out of the loss (-100), so the model only learns to write the answer."""
    prompt = build_prompt(ex["input"], ex.get("asset_type_code"), ex.get("candidates"))
    prompt_ids = tok(prompt, add_special_tokens=False)["input_ids"]
    answer_ids = tok(target(ex["label"]), add_special_tokens=False)["input_ids"] + [tok.eos_token_id]
    prompt_ids = prompt_ids[-(max_len - len(answer_ids)) :]  # keep the end of a very long prompt
    return {"input_ids": prompt_ids + answer_ids, "labels": [-100] * len(prompt_ids) + answer_ids}


def collate(batch: list[dict], pad_id: int, multiple: int = 16) -> dict:
    # Pad to a multiple of 16 so the GPU sees a few repeated shapes, not a new one every batch (MPS slows down
    # badly as its allocator caches a buffer per shape).
    width = max(len(b["input_ids"]) for b in batch)
    width = -(-width // multiple) * multiple
    ids = torch.full((len(batch), width), pad_id)
    labels = torch.full((len(batch), width), -100)
    mask = torch.zeros((len(batch), width), dtype=torch.long)
    for i, b in enumerate(batch):  # right padding for training
        n = len(b["input_ids"])
        ids[i, :n] = torch.tensor(b["input_ids"])
        labels[i, :n] = torch.tensor(b["labels"])
        mask[i, :n] = 1
    return {"input_ids": ids, "labels": labels, "attention_mask": mask}


@torch.no_grad()
def generate(model, tok, examples: list[dict], device: str, batch_size: int = 32, max_new_tokens: int = 8):
    """Greedy answers for a list of examples -> [(raw text, confidence)], confidence = mean token probability."""
    tok.padding_side = "left"  # decoder-only models generate from the right edge
    model.eval()
    out = []
    for start in range(0, len(examples), batch_size):
        chunk = examples[start : start + batch_size]
        prompts = [build_prompt(e["input"], e.get("asset_type_code"), e.get("candidates")) for e in chunk]
        enc = tok(prompts, return_tensors="pt", padding=True, add_special_tokens=False).to(device)
        gen = model.generate(
            **enc,
            max_new_tokens=max_new_tokens,
            do_sample=False,
            pad_token_id=tok.pad_token_id,
            eos_token_id=tok.eos_token_id,
            output_scores=True,
            return_dict_in_generate=True,
        )
        new_tokens = gen.sequences[:, enc["input_ids"].shape[1] :]
        probs = torch.stack([s.float().softmax(-1) for s in gen.scores], dim=1)  # (batch, steps, vocab)
        for i in range(len(chunk)):
            ids = new_tokens[i].tolist()
            text = tok.decode(ids, skip_special_tokens=True)
            # Confidence over the answer tokens only: stop at the first newline / EOS / pad.
            logps = []
            for step, token_id in enumerate(ids):
                piece = tok.decode([token_id])
                if token_id in (tok.eos_token_id, tok.pad_token_id) or "\n" in piece:
                    break
                logps.append(math.log(max(probs[i, step, token_id].item(), 1e-12)))
            conf = math.exp(sum(logps) / len(logps)) if logps else 0.0
            out.append((text.split("\n")[0], conf))
    tok.padding_side = "right"
    free_device_memory(device)
    return out


def free_device_memory(device: str):
    import gc

    gc.collect()
    if device == "mps":
        torch.mps.empty_cache()
    elif device == "cuda":
        torch.cuda.empty_cache()
