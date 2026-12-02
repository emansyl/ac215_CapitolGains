"""Metrics shared by the baseline, every training run and the pipeline's promote step.

Per example, prediction and gold are a ticker or None (NONE).
- accuracy: prediction == gold, over all rows (None == None counts).
- precision: of the tickers we output, how many were right. A wrong ticker is the worst outcome (MS1).
- recall: of the rows that have a ticker, how many we got.
- f1: harmonic mean of precision and recall (None == None rows don't count toward either).
- none_accuracy: on rows with no ticker, how often we correctly said NONE.
- unsure_rate: share of answers flagged unsure (the drift signal we also monitor in production).
- sure_coverage / sure_accuracy: the product metric. Answers not flagged unsure are shown as fact (no "(?)"), so
  what matters is how many rows we can show as fact (coverage) and how often those are right (accuracy).

Failure isolation (when examples carry the SEC shortlist): the system has two parts, retrieval (the fuzzy match that
builds the top-5 shortlist) and selection (the model picking from it). These are scored separately, so an error can
be blamed on the right part before deciding what to change:
- shortlist_recall: rows with a ticker whose right answer is on the shortlist (retrieval only, no model involved).
- pick_accuracy_listed: of those rows, how often the final answer is right (selection, given retrieval worked).
- pick_accuracy_unlisted: rows whose right answer is NOT on the shortlist; the model can only win from memory.
- errors_from_retrieval / errors_from_selection: wrong answers on ticker rows, split by whether the right ticker
  was on the shortlist. Errors from retrieval mean fix the shortlist (more symbols, old names); errors from
  selection mean fix the model or prompt.
"""

import time
from collections.abc import Callable

NONE = "NONE"


def score(preds: list[str | None], golds: list[str | None], unsure: list[bool] | None = None) -> dict:
    assert len(preds) == len(golds), "one prediction per gold label"
    n = len(golds)
    tp = sum(p is not None and p == g for p, g in zip(preds, golds))
    pred_pos = sum(p is not None for p in preds)
    gold_pos = sum(g is not None for g in golds)
    precision = tp / pred_pos if pred_pos else 0.0
    recall = tp / gold_pos if gold_pos else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    gold_none = [p is None for p, g in zip(preds, golds) if g is None]
    return {
        "n": n,
        "accuracy": round(sum(p == g for p, g in zip(preds, golds)) / n, 4) if n else 0.0,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "none_accuracy": round(sum(gold_none) / len(gold_none), 4) if gold_none else None,
        "wrong_ticker_rate": round(sum(p is not None and p != g for p, g in zip(preds, golds)) / n, 4) if n else 0.0,
        "unsure_rate": round(sum(unsure) / n, 4) if unsure and n else 0.0,
        **_selective(preds, golds, unsure),
    }


def _selective(preds, golds, unsure) -> dict:
    flags = unsure or [False] * len(preds)
    sure = [(p, g) for p, g, u in zip(preds, golds, flags) if not u]
    return {
        "sure_coverage": round(len(sure) / len(preds), 4) if preds else 0.0,
        "sure_accuracy": round(sum(p == g for p, g in sure) / len(sure), 4) if sure else None,
    }


def evaluate(predict: Callable[[dict], tuple[str | None, bool]], examples: list[dict]) -> tuple[dict, list[dict]]:
    """predict(example) -> (ticker or None, unsure). Returns (metrics, per-row results for error analysis)."""
    preds, golds, unsure, rows, latencies = [], [], [], [], []
    for ex in examples:
        start = time.perf_counter()
        ticker, flag = predict(ex)
        latencies.append((time.perf_counter() - start) * 1000)
        gold = None if ex["label"] == NONE else ex["label"]
        preds.append(ticker)
        golds.append(gold)
        unsure.append(flag)
        rows.append({**ex, "pred": ticker or NONE, "unsure": flag, "correct": ticker == gold})
    metrics = score(preds, golds, unsure)
    metrics.update(failure_breakdown(examples, preds, golds))
    latencies.sort()
    metrics["latency_ms_p50"] = round(latencies[len(latencies) // 2], 2) if latencies else 0.0
    return metrics, rows


def failure_breakdown(examples: list[dict], preds: list[str | None], golds: list[str | None]) -> dict:
    """Retrieval vs selection, on rows with a ticker. Empty if the examples have no shortlist."""
    if not examples or not all("candidates" in ex for ex in examples):
        return {}
    listed: list[bool] = []
    unlisted: list[bool] = []
    for ex, p, g in zip(examples, preds, golds):
        if g is None:
            continue
        on_list = g in {c["ticker"] for c in ex["candidates"]}
        (listed if on_list else unlisted).append(p == g)
    total = len(listed) + len(unlisted)
    if not total:
        return {}
    errors_retrieval, errors_selection = unlisted.count(False), listed.count(False)
    errors = errors_retrieval + errors_selection
    return {
        "shortlist_recall": round(len(listed) / total, 4),
        "pick_accuracy_listed": round(sum(listed) / len(listed), 4) if listed else None,
        "pick_accuracy_unlisted": round(sum(unlisted) / len(unlisted), 4) if unlisted else None,
        "errors_from_retrieval": round(errors_retrieval / errors, 4) if errors else 0.0,
        "errors_from_selection": round(errors_selection / errors, 4) if errors else 0.0,
    }
