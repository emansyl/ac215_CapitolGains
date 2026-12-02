"""Trade rows -> labeled examples and leak-free train/val/test splits.

Labels come for free: most stock rows print the ticker, "Apple Inc. - Common Stock (AAPL)". We hide it
("Apple Inc. - Common Stock") and ask the model to recover it, which is exactly the hard case we care about: rows
that name a company without its ticker. Rows whose asset type never has a ticker (Treasuries, bonds, crypto...)
are labeled NONE, so the model also learns to say "no ticker" instead of guessing. "OT" (other) rows without a
ticker are ambiguous ("QQQ ETF" is QQQ, "Apollo Debt Solutions BDC" has none) and are left out of training; they
are kept as `unlabeled` for batch prediction and hand review.

Splits are by company name, not by row: Apple appears hundreds of times, so a row-level split would put
"Apple Inc." in both train and test and inflate the score (plan Review Focus #2).
"""

import hashlib
import json
import random
from collections import Counter
from pathlib import Path
from typing import Any

from trade_matcher.rules import explicit_ticker, mask_ticker, normalize_name
from trade_matcher.schema import TICKERED_CODES

NONE = "NONE"


def label_rows(trades: list[dict]) -> tuple[list[dict], list[dict]]:
    """-> (labeled examples, unlabeled hard rows). One example per distinct (masked text, type code, label)."""
    labeled, unlabeled, seen = [], [], set()
    for t in trades:
        text, code = t["asset_text"], t.get("asset_type_code")
        if t.get("ocr"):  # OCR text is noisy: predict it, never learn from it
            unlabeled.append({"asset_text": text, "asset_type_code": code})
            continue
        ticker = explicit_ticker(text)
        if ticker:
            label = ticker
        elif code and code not in TICKERED_CODES and code != "OT":
            label = NONE
        else:
            unlabeled.append({"asset_text": text, "asset_type_code": code})
            continue
        masked = mask_ticker(text)
        if not masked:
            continue
        key = (masked.lower(), code, label)
        if key in seen:
            continue
        seen.add(key)
        labeled.append(
            {
                "input": masked,
                "asset_type_code": code,
                "label": label,
                "group": normalize_name(masked) or masked.lower(),
                "had_ticker": ticker is not None,
            }
        )
    return labeled, unlabeled


def _bucket(group: str, seed: int) -> float:
    """Stable pseudo-random number in [0, 1) per company name (same seed -> same split, on any machine)."""
    digest = hashlib.sha256(f"{seed}:{group}".encode()).hexdigest()
    return int(digest[:8], 16) / 0x100000000


def split(examples: list[dict], seed: int = 215, val: float = 0.1, test: float = 0.15) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {"train": [], "val": [], "test": []}
    for ex in examples:
        b = _bucket(ex["group"], seed)
        out["test" if b < test else "val" if b < test + val else "train"].append(ex)
    return out


def summarize(splits: dict[str, list[dict]]) -> dict:
    s: dict[str, Any] = {f"n_{k}": len(v) for k, v in splits.items()}
    for k, v in splits.items():
        s[f"none_rate_{k}"] = round(sum(e["label"] == NONE for e in v) / max(len(v), 1), 3)
    s["top_labels_train"] = Counter(e["label"] for e in splits["train"]).most_common(5)
    return s


def write_jsonl(path: Path, rows: list[dict]):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]


def add_candidates(examples: list[dict], matcher) -> float:
    """Attach the rule matcher's top-5 SEC candidates to each stock-like example (what the model sees at serving
    time too). Returns recall@5: how often the right ticker is on the list."""
    hits = total = 0
    for ex in examples:
        if ex["asset_type_code"] in TICKERED_CODES or ex["asset_type_code"] is None:
            ex["candidates"] = matcher.candidates(ex["input"])
        else:
            ex["candidates"] = []
        if ex["label"] != NONE:
            total += 1
            hits += ex["label"] in {c["ticker"] for c in ex["candidates"]}
    return round(hits / total, 4) if total else 0.0


def build(trades: list[dict], out_dir: Path, seed: int = 215, matcher=None) -> dict:
    labeled, unlabeled = label_rows(trades)
    recall = add_candidates(labeled, matcher) if matcher is not None else None
    random.Random(seed).shuffle(labeled)
    splits = split(labeled, seed)
    for name, rows in splits.items():
        write_jsonl(out_dir / f"{name}.jsonl", rows)
    write_jsonl(out_dir / "unlabeled.jsonl", unlabeled)
    snapshots = sorted({t["corpus_snapshot"] for t in trades if t.get("corpus_snapshot")})
    summary = {
        **summarize(splits),
        "n_unlabeled": len(unlabeled),
        "seed": seed,
        "candidate_recall_at_5": recall,
        # Which corpus snapshot the trades came from: logged to W&B with every run (config.dataset).
        "corpus_snapshot": snapshots[0] if len(snapshots) == 1 else snapshots or None,
    }
    # A short hash of the three split files: logged with every training run as the dataset version.
    digest = hashlib.sha256()
    for name in ("train", "val", "test"):
        digest.update((out_dir / f"{name}.jsonl").read_bytes())
    summary["dataset_version"] = digest.hexdigest()[:12]
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2))
    return summary
