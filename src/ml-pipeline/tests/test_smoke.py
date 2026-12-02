"""Smoke: compile the real pipeline (the shortest real run of this service) and check the result end to end.
Quality: the run request that CI reads from run_request.yaml is something the pipeline can actually run."""

import itertools
import runpy
import sys
from pathlib import Path

import pytest
import yaml

import pipeline
from pipeline import STEPS, compile_pipeline

HERE = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def spec(tmp_path_factory):
    path = compile_pipeline(str(tmp_path_factory.mktemp("kfp") / "pipeline.yaml"), "reg/tm:sha1", "reg/dc:sha1")
    return yaml.safe_load(Path(path).read_text())  # KFP IR spec; compiling to .json is deprecated


@pytest.mark.smoke
def test_compiled_spec_is_a_linear_six_step_graph(spec):
    tasks = spec["root"]["dag"]["tasks"]
    assert sorted(tasks) == sorted(STEPS)
    deps = {name: set(task.get("dependentTasks", [])) for name, task in tasks.items()}
    assert deps == {after: {before} for before, after in itertools.pairwise(STEPS)} | {STEPS[0]: set()}
    assert spec["pipelineInfo"]["name"] == "trade-matcher"


@pytest.mark.smoke
def test_promote_gate_is_wired_to_the_min_f1_parameter(spec):
    min_f1 = spec["root"]["inputDefinitions"]["parameters"]["min_f1"]
    assert min_f1["parameterType"] == "NUMBER_DOUBLE"
    assert min_f1["defaultValue"] == pytest.approx(0.5)
    promote = spec["root"]["dag"]["tasks"]["promote"]
    assert promote["inputs"]["parameters"]["min_f1"] == {"componentInputParameter": "min_f1"}
    args = spec["deploymentSpec"]["executors"]["exec-promote"]["container"]["args"]
    assert args[args.index("--min-f1") + 1] == "{{$.inputs.parameters['min_f1']}}"
    assert "decision" in spec["components"]["comp-promote"]["outputDefinitions"]["parameters"]


@pytest.mark.smoke
def test_steps_that_need_fresh_inputs_are_never_cached(spec):
    tasks = spec["root"]["dag"]["tasks"]
    for name in ("pull-ptr-corpus", "extract-trades", "train", "batch-predict"):
        assert tasks[name]["cachingOptions"] == {}, name  # enableCache False is dropped from the spec
    assert tasks["promote"]["cachingOptions"] == {"enableCache": True}


@pytest.mark.smoke
def test_cli_compiles_to_the_requested_file(tmp_path, monkeypatch, capsys):
    out = tmp_path / "cli.yaml"
    monkeypatch.setattr(sys, "argv", ["pipeline.py", "--out", str(out), "--trade-matcher-image", "x/tm:abc"])
    runpy.run_path(pipeline.__file__, run_name="__main__")
    assert capsys.readouterr().out.strip() == str(out)
    images = {e["container"]["image"] for e in yaml.safe_load(out.read_text())["deploymentSpec"]["executors"].values()}
    assert images == {"x/tm:abc", "data-collector:local"}


@pytest.mark.quality
def test_run_request_is_valid():
    request = yaml.safe_load((HERE / "run_request.yaml").read_text())
    assert isinstance(request["request_id"], int) and request["request_id"] > 0
    assert request["what"] in {"pipeline", "train", "none"}
    assert isinstance(request["epochs"], int) and 1 <= request["epochs"] <= 20
    years = [int(y) for y in str(request["years"]).split(",")]
    assert years == sorted(set(years)) and all(2012 <= y <= 2100 for y in years)  # PTRs are online from 2012
    assert isinstance(request["gpu"], bool)
