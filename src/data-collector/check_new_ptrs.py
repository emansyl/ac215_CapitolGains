"""Decide whether new House trade filings justify retraining the trade-matcher (MS5 retrain-on-new-data trigger).

Compares the Clerk's current PTR index with the corpus manifest of the last pipeline run (the file list
pull_ptr_corpus.py wrote to the data bucket). It downloads only the yearly index zips, no PDFs, so it is cheap to
run on a schedule.

    python check_new_ptrs.py --manifest corpus_manifest.json [--years 2025,2026] [--min-new 25]

Prints a JSON summary. Exit code 0 either way; in GitHub Actions the decision is written to $GITHUB_OUTPUT as
retrain=true|false and new=<count>.

Why a threshold: a few new filings add a handful of labelled rows to a ~8,000-row training set and cannot move test
F1, but each pipeline run costs ~2 h of Vertex CPU. 25 new PTRs (~250 trade rows, about a week of filings in an
active month) is the smallest batch worth a run. The promotion gate still decides whether the new model ships.
"""

import argparse
import json
import os
from datetime import date
from pathlib import Path

from pull_ptr_corpus import ptr_index

DEFAULT_MIN_NEW = 25


def known_doc_ids(manifest: dict) -> set[str]:
    return {f["doc_id"] for f in manifest.get("files", [])}


def decide(index_rows: list[dict], known: set[str], min_new: int) -> dict:
    new = sorted({r["doc_id"] for r in index_rows} - known)
    return {
        "indexed": len({r["doc_id"] for r in index_rows}),
        "in_last_corpus": len(known),
        "new": len(new),
        "min_new": min_new,
        "retrain": len(new) >= min_new,
        "new_doc_ids_sample": new[:10],
    }


def main(argv: list[str] | None = None) -> dict:
    today = date.today()
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--manifest", required=True, help="corpus_manifest.json from the last pipeline run")
    p.add_argument("--years", default=f"{today.year - 1},{today.year}")
    p.add_argument("--min-new", type=int, default=DEFAULT_MIN_NEW)
    args = p.parse_args(argv)

    path = Path(args.manifest)
    # No manifest means the pipeline has never run here: everything is new.
    manifest = json.loads(path.read_text()) if path.exists() else {}
    rows = [r for year in args.years.split(",") for r in ptr_index(int(year))]
    result = decide(rows, known_doc_ids(manifest), args.min_new)
    result["last_snapshot"] = manifest.get("snapshot_id")
    print(json.dumps(result, indent=2))
    if out := os.environ.get("GITHUB_OUTPUT"):
        with open(out, "a") as f:
            f.write(f"retrain={str(result['retrain']).lower()}\nnew={result['new']}\n")
    return result


if __name__ == "__main__":
    main()
