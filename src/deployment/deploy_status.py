#!/usr/bin/env python3
"""Show what a deploy is doing, end to end: GitHub Actions jobs -> Cloud Build images -> Cloud Run revisions -> site.

    ./deploy_status.py                 # one snapshot of the latest deploy run
    ./deploy_status.py --watch         # live dashboard, refreshes until the run finishes and Cloud Run serves its tag
    ./deploy_status.py 40379418753     # a specific run (ID from `gh run list --workflow deploy.yml`)
    ./deploy_status.py --markdown      # same tables as Markdown (deploy.yml appends this to the run's summary page)

Needs `gh` (logged in, or GH_TOKEN) and `gcloud` (logged in, or the workflow's identity). No other dependencies.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from datetime import UTC, datetime

PROJECT_ID = os.environ.get("PROJECT_ID", "capitolgains-512204")  # same defaults as config.sh
REGION = os.environ.get("REGION", "us-central1")
SERVICES = ["model-deploy", "llm", "frontend-app"]
JOBS = ["data-collector", "data-processor"]
IMAGES = ["data-collector", "data-processor", "model-deploy", "llm", "frontend-app"]  # order of 2_build_images.sh

ICON = {"success": "✓", "SUCCESS": "✓", "failure": "✗", "FAILURE": "✗", "in_progress": "●", "WORKING": "●"}
COLOR = {"✓": "\033[32m", "✗": "\033[31m", "●": "\033[33m"}


def run(cmd, timeout=60):
    """stdout of a command, or None if it failed (an auth or network hiccup should not crash the dashboard)."""
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=True).stdout
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError):
        return None


def parse_time(s):
    if not s or s.startswith("0001"):
        return None
    s = re.sub(r"(\.\d{6})\d+", r"\1", s)  # Cloud Build gives nanoseconds; fromisoformat takes at most microseconds
    return datetime.fromisoformat(s)  # Python 3.11+ accepts the trailing Z


def duration(start, end):
    """'1m 42s' between two ISO timestamps; counts up from start when end is missing."""
    a, b = parse_time(start), parse_time(end) or datetime.now(UTC)
    if not a:
        return ""
    secs = int((b - a).total_seconds())
    return f"{secs // 60}m {secs % 60:02d}s" if secs >= 60 else f"{secs}s"


def icon(status, conclusion=None):
    return ICON.get(conclusion or status, "○")


# ---------- the three sources of truth ----------


def github_run(run_id):
    """The deploy run with its jobs and steps. Latest run of deploy.yml when run_id is None."""
    if not run_id:
        out = run(["gh", "run", "list", "--workflow", "deploy.yml", "--limit", "1", "--json", "databaseId"])
        runs = json.loads(out) if out else []
        if not runs:
            sys.exit("No deploy.yml runs found (is gh logged in, inside the repo?)")
        run_id = str(runs[0]["databaseId"])
    fields = "databaseId,status,conclusion,headSha,headBranch,displayTitle,createdAt,updatedAt,url,jobs"
    out = run(["gh", "run", "view", str(run_id), "--json", fields])
    if not out:
        sys.exit(f"Could not read run {run_id} with gh")
    return json.loads(out)


def cloud_builds(tag):
    """Cloud Build status per image for this commit's tag."""
    out = run(
        [
            "gcloud",
            "builds",
            "list",
            "--project",
            PROJECT_ID,
            "--limit",
            "20",
            "--format",
            "json",
            "--filter",
            f"images~{tag}",
        ],
        timeout=90,
    )
    builds = {}
    for b in json.loads(out) if out else []:
        for image in b.get("images", []):
            name = image.rsplit("/", 1)[-1].split(":")[0]
            builds[name] = b
    return builds


def cloud_run():
    """Every service and job with the image tag it currently runs."""
    common = ["--project", PROJECT_ID, "--region", REGION, "--format", "json"]
    services = {
        s["metadata"]["name"]: s for s in json.loads(run(["gcloud", "run", "services", "list", *common]) or "[]")
    }
    jobs = {j["metadata"]["name"]: j for j in json.loads(run(["gcloud", "run", "jobs", "list", *common]) or "[]")}
    return services, jobs


def image_tag(image):
    return image.rsplit(":", 1)[-1] if image and ":" in image else "?"


def site_health(url):
    try:
        with urllib.request.urlopen(f"{url}/health", timeout=10) as r:
            return f"{r.status} {json.load(r).get('status', '')}"
    except Exception as e:  # noqa: BLE001 - any failure is the answer here
        return f"down ({type(e).__name__})"


# ---------- rendering ----------


class Table:
    def __init__(self, *headers):
        self.headers, self.rows = headers, []

    def add(self, *row):
        self.rows.append([str(c) for c in row])

    def text(self, color):
        widths = [max(len(h), *(len(r[i]) for r in self.rows)) for i, h in enumerate(self.headers)] if self.rows else []
        lines = ["  ".join(h.ljust(w) for h, w in zip(self.headers, widths))]
        for r in self.rows:
            cells = [c.ljust(w) for c, w in zip(r, widths)]
            if color and cells and cells[0].strip() in COLOR:
                cells[0] = COLOR[cells[0].strip()] + cells[0] + "\033[0m"
            lines.append("  ".join(cells))
        return "\n".join(lines)

    def markdown(self):
        lines = ["| " + " | ".join(self.headers) + " |", "|" + "---|" * len(self.headers)]
        lines += ["| " + " | ".join(r) + " |" for r in self.rows]
        return "\n".join(lines)


def snapshot(run_id):
    """Collect everything once and return (sections, done). Each section is (title, Table or str)."""
    gh = github_run(run_id)
    tag = gh["headSha"][:7]
    sections = []

    # 1. GitHub Actions: one row per job, plus the deploy job's two long steps.
    t = Table(" ", "GitHub Actions job", "took")
    deploy_job = None
    for job in gh["jobs"]:
        t.add(icon(job["status"], job["conclusion"]), job["name"], duration(job["startedAt"], job["completedAt"]))
        if job["name"].startswith("Build and deploy"):
            deploy_job = job
    for step in (deploy_job or {}).get("steps", []):
        if step["name"].startswith(("Build images", "Deploy services", "Run the data pipeline")):
            if step["conclusion"] == "skipped":
                continue
            t.add(
                "  " + icon(step["status"], step["conclusion"]),
                "   " + step["name"],
                duration(step["startedAt"], step["completedAt"]),
            )
    head = (
        f"Run {gh['databaseId']}: {gh['displayTitle']}\n"
        f"commit {tag} on {gh['headBranch']}  ·  {gh['status']} {gh['conclusion'] or ''}  ·  "
        f"{'took' if gh['status'] == 'completed' else 'running for'} "
        f"{duration(gh['createdAt'], gh['updatedAt'] if gh['status'] == 'completed' else None)}\n{gh['url']}"
    )
    sections.append((head, t))

    # 2. Cloud Build: the five images for this tag, in parallel; the slowest one sets the deploy time.
    builds = cloud_builds(tag)
    t = Table(" ", "Cloud Build image", "status", "took")
    for name in IMAGES:
        b = builds.get(name)
        if b:
            t.add(icon(b["status"]), f"{name}:{tag}", b["status"], duration(b.get("startTime"), b.get("finishTime")))
        else:
            t.add("○", f"{name}:{tag}", "not submitted yet", "")
    sections.append((f"Cloud Build ({PROJECT_ID})", t))

    # 3. Cloud Run: which tag each service and job is serving right now, compared with the run's tag.
    services, jobs = cloud_run()
    t = Table(" ", "Cloud Run", "revision", "running tag", "ready")
    on_tag = True
    for name in SERVICES:
        s = services.get(name)
        if not s:
            t.add("○", name, "not deployed", "", "")
            on_tag = False
            continue
        running = image_tag(s["spec"]["template"]["spec"]["containers"][0]["image"])
        ready = next((c["status"] for c in s["status"].get("conditions", []) if c["type"] == "Ready"), "?")
        on_tag &= running == tag and ready == "True"
        t.add(
            "✓" if running == tag and ready == "True" else "●",
            name,
            s["status"].get("latestReadyRevisionName", "?"),
            running,
            ready,
        )
    for name in JOBS:
        j = jobs.get(name)
        running = (
            image_tag(j["spec"]["template"]["spec"]["template"]["spec"]["containers"][0]["image"])
            if j
            else "not deployed"
        )
        on_tag &= running == tag
        t.add("✓" if running == tag else "●", f"{name} (job)", "", running, "")
    sections.append((f"Cloud Run ({REGION})", t))

    # 4. The site itself.
    url = services.get("frontend-app", {}).get("status", {}).get("url")
    sections.append(("Site", f"{url or 'no public URL yet'}  ·  /health: {site_health(url) if url else 'n/a'}"))

    done = gh["status"] == "completed" and (gh["conclusion"] != "success" or on_tag)
    return sections, done


def render(sections, markdown, color):
    out = []
    for title, body in sections:
        if markdown:
            first, _, rest = title.partition("\n")
            out.append(
                f"### {first}\n"
                + (rest + "\n\n" if rest else "")
                + (body.markdown() if isinstance(body, Table) else body)
            )
        else:
            out.append(title + "\n" + (body.text(color) if isinstance(body, Table) else body))
    return "\n\n".join(out) + "\n"


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("run_id", nargs="?", help="GitHub Actions run ID (default: the latest deploy.yml run)")
    p.add_argument("--watch", action="store_true", help="refresh until the run finishes and Cloud Run serves its tag")
    p.add_argument("--interval", type=int, default=15, help="seconds between refreshes with --watch (default 15)")
    p.add_argument("--markdown", action="store_true", help="print Markdown tables instead of a terminal table")
    args = p.parse_args()
    color = sys.stdout.isatty() and not args.markdown

    while True:
        sections, done = snapshot(args.run_id)
        text = render(sections, args.markdown, color)
        if args.watch:
            footer = "deploy finished" if done else f"refreshing every {args.interval}s, Ctrl+C to stop"
            print("\033[2J\033[H" + text + f"\n({footer})")
        else:
            print(text, end="")
        if done or not args.watch:
            break
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
