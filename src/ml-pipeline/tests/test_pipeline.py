"""The pipeline compiles, has the six steps in order, uses the images it was given, and sizes the train step."""

import itertools

import pytest
import yaml

from pipeline import STEPS, compile_pipeline
from run_vertex import layout

pytestmark = pytest.mark.unit


def compiled(tmp_path):
    path = compile_pipeline(str(tmp_path / "p.yaml"), "reg/trade-matcher:abc123", "reg/data-collector:abc123")
    return yaml.safe_load(open(path))


def test_compiles_with_all_steps(tmp_path):
    spec = compiled(tmp_path)
    tasks = spec["root"]["dag"]["tasks"]
    names = {t["taskInfo"]["name"] for t in tasks.values()}
    assert names == set(STEPS)


def test_steps_run_in_order(tmp_path):
    tasks = compiled(tmp_path)["root"]["dag"]["tasks"]
    by_name = {t["taskInfo"]["name"]: t for t in tasks.values()}
    key_to_name = {k: t["taskInfo"]["name"] for k, t in tasks.items()}
    for before, after in itertools.pairwise(STEPS):
        deps = [key_to_name[d] for d in by_name[after].get("dependentTasks", [])]
        assert before in deps, f"{after} should run after {before}"


def test_images_are_pinned_to_the_tag(tmp_path):
    executors = compiled(tmp_path)["deploymentSpec"]["executors"].values()
    images = {e["container"]["image"] for e in executors}
    assert images == {"reg/trade-matcher:abc123", "reg/data-collector:abc123"}


def test_train_step_gets_8_cpus_and_32g(tmp_path):
    executors = compiled(tmp_path)["deploymentSpec"]["executors"]
    train = next(e for k, e in executors.items() if k.endswith("train"))
    assert train["container"]["resources"]["cpuLimit"] == 8
    assert train["container"]["resources"]["memoryLimit"] == 32
    assert "--wandb-secret" in train["container"]["args"]
    # W&B and serving.json record the code version from these (they were "local" before).
    env = {v["name"]: v["value"] for v in train["container"]["env"]}
    assert env == {"GIT_SHA": "abc123", "IMAGE_TAG": "abc123"}


def test_layout_keeps_runs_separate_and_one_production_pointer():
    a, b = layout("tm-1"), layout("tm-2")
    assert a["run_dir"] != b["run_dir"] and a["model_uri"] != b["model_uri"]
    assert a["pointer_uri"] == b["pointer_uri"].replace("tm-2", "tm-1")
    assert a["corpus_fuse_dir"].startswith("/gcs/") and a["corpus_uri"].startswith("gs://")
