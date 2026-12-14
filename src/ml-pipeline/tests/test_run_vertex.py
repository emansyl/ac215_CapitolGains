"""run_vertex.py with Vertex AI and Cloud Storage replaced by fakes: what would be submitted, without submitting it."""

import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import ClassVar

import pytest
import yaml
from hypothesis import given
from hypothesis import strategies as st

import run_vertex


class FakeJob:
    """Records what a PipelineJob / CustomJob was created and submitted with."""

    created: ClassVar[list] = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.submitted_as = None
        self.waited = False
        self.resource_name = f"projects/p/locations/r/jobs/{kwargs['display_name']}"
        self.state = SimpleNamespace(name="PIPELINE_STATE_SUCCEEDED")
        FakeJob.created.append(self)

    def submit(self, service_account):
        self.submitted_as = service_account

    def wait(self):
        self.waited = True

    def _dashboard_uri(self):
        return "https://console.cloud.google.com/vertex-ai/fake"


@pytest.fixture
def vertex(monkeypatch):
    FakeJob.created = []
    inits = []
    fake = SimpleNamespace(
        init=lambda **kwargs: inits.append(kwargs),
        PipelineJob=FakeJob,
        CustomJob=FakeJob,
        inits=inits,
        jobs=FakeJob.created,
    )
    monkeypatch.setattr(run_vertex, "aiplatform", fake)
    return fake


@pytest.mark.integration
def test_submit_pipeline_passes_every_parameter_the_compiled_pipeline_needs(vertex, capsys):
    run_id = run_vertex.submit_pipeline("abc123", epochs=3, years="2026", wait=True)
    [job] = vertex.jobs
    spec = yaml.safe_load(Path(job.kwargs["template_path"]).read_text())
    inputs = spec["root"]["inputDefinitions"]["parameters"]
    required = {name for name, p in inputs.items() if not p.get("isOptional")}
    params = job.kwargs["parameter_values"]
    assert required <= set(params) <= set(inputs), "run_vertex and pipeline.py disagree on parameter names"
    assert params["epochs"] == 3 and params["years"] == "2026" and params["run_name"] == run_id
    assert params["model_uri"].endswith(f"/runs/{run_id}")
    assert job.submitted_as == run_vertex.RUNTIME_SA and job.waited
    assert job.kwargs["labels"]["image_tag"] == "abc123"
    images = {e["container"]["image"] for e in spec["deploymentSpec"]["executors"].values()}
    assert images == {run_vertex.image("trade-matcher", "abc123"), run_vertex.image("data-collector", "abc123")}
    assert vertex.inits[0]["project"] == run_vertex.PROJECT
    assert "PIPELINE_STATE_SUCCEEDED" in capsys.readouterr().out


@pytest.mark.integration
@pytest.mark.parametrize("state", ["PIPELINE_STATE_FAILED", "PIPELINE_STATE_CANCELLED"])
def test_pipeline_failure_stops_before_the_serving_reload(vertex, monkeypatch, state):
    def failed_wait(self):
        self.state = SimpleNamespace(name=state)

    monkeypatch.setattr(FakeJob, "wait", failed_wait)
    with pytest.raises(RuntimeError, match="did not succeed"):
        run_vertex.submit_pipeline("abc123", epochs=2, years="2026", wait=True)


@pytest.mark.integration
@pytest.mark.parametrize("short_name", [True, False])
def test_resume_waits_for_existing_pipeline_without_submitting_or_compiling(vertex, monkeypatch, short_name):
    resource = f"projects/{run_vertex.PROJECT}/locations/{run_vertex.REGION}/pipelineJobs/trade-matcher-existing"
    fetched = []
    job = SimpleNamespace(
        resource_name=resource,
        labels={"app": "capitolgains"},
        state=SimpleNamespace(name="PIPELINE_STATE_SUCCEEDED"),
        wait=lambda: fetched.append("wait"),
    )

    def get(name):
        fetched.append(name)
        return job

    monkeypatch.setattr(FakeJob, "get", staticmethod(get), raising=False)
    monkeypatch.setattr(run_vertex, "compile_pipeline", lambda *a, **k: pytest.fail("must not compile or retrain"))
    assert run_vertex.resume_pipeline(resource.rsplit("/", 1)[-1] if short_name else resource) == resource
    assert fetched == [resource, "wait"]
    assert vertex.jobs == []


@pytest.mark.unit
@pytest.mark.parametrize("name", ["", "../../other", "projects/other/locations/us-central1/pipelineJobs/x"])
def test_resume_rejects_foreign_or_invalid_resources(vertex, name):
    with pytest.raises(ValueError, match="configured project"):
        run_vertex.resume_pipeline(name)
    assert vertex.jobs == []


@pytest.mark.unit
def test_resume_rejects_an_unrelated_application(vertex, monkeypatch):
    job = SimpleNamespace(labels={"app": "other"})
    monkeypatch.setattr(FakeJob, "get", staticmethod(lambda name: job), raising=False)
    with pytest.raises(ValueError, match="app=capitolgains"):
        run_vertex.resume_pipeline("existing")


@pytest.mark.integration
@pytest.mark.parametrize(
    ("gpu", "machine"),
    [
        (False, {"machine_type": "n1-standard-8"}),
        (True, {"machine_type": "g2-standard-8", "accelerator_type": "NVIDIA_L4", "accelerator_count": 1}),
    ],
)
def test_submit_training_builds_one_worker_running_cli_train(vertex, monkeypatch, gpu, machine):
    monkeypatch.setenv("GITHUB_SHA", "full-sha")
    run_id = run_vertex.submit_training("abc123", "configs/x.yaml", "gs://b/dataset", gpu=gpu, wait=False)
    [job] = vertex.jobs
    [pool] = job.kwargs["worker_pool_specs"]
    assert pool["machine_spec"] == machine and pool["replica_count"] == 1
    container = pool["container_spec"]
    assert container["image_uri"].endswith("/trade-matcher:abc123")
    args = container["args"]
    assert args[args.index("train") + 1 : args.index("train") + 3] == ["--config", "configs/x.yaml"]
    assert "data_dir=gs://b/dataset" in args
    assert f"output_uri={run_vertex.layout(run_id)['model_uri']}" in args
    assert {e["name"]: e["value"] for e in container["env"]} == {"IMAGE_TAG": "abc123", "GIT_SHA": "full-sha"}
    assert not job.waited


@pytest.mark.integration
def test_submit_training_defaults_to_the_newest_dataset(vertex, monkeypatch):
    monkeypatch.setattr(run_vertex, "latest_dataset", lambda: "gs://b/trade-matcher/pipeline/tm-2/dataset")
    run_vertex.submit_training("abc123", "c.yaml", None, gpu=False, wait=True)
    args = vertex.jobs[0].kwargs["worker_pool_specs"][0]["container_spec"]["args"]
    assert "data_dir=gs://b/trade-matcher/pipeline/tm-2/dataset" in args
    assert vertex.jobs[0].waited


def blob(name, day):
    return SimpleNamespace(name=name, updated=datetime(2026, 1, day, tzinfo=UTC))


@pytest.mark.unit
def test_latest_dataset_picks_the_most_recently_updated_summary(monkeypatch):
    from google.cloud import storage

    calls = []

    class Client:
        def list_blobs(self, bucket, prefix, match_glob):
            calls.append((bucket, prefix, match_glob))
            return iter(
                [
                    blob("trade-matcher/pipeline/tm-1/dataset/summary.json", 1),
                    blob("trade-matcher/pipeline/tm-3/dataset/summary.json", 9),
                    blob("trade-matcher/pipeline/tm-2/dataset/summary.json", 5),
                ]
            )

    monkeypatch.setattr(storage, "Client", Client)
    assert run_vertex.latest_dataset() == f"gs://{run_vertex.MODEL_BUCKET}/trade-matcher/pipeline/tm-3/dataset"
    assert calls == [(run_vertex.MODEL_BUCKET, "trade-matcher/pipeline/", "**/dataset/summary.json")]


@pytest.mark.unit
def test_latest_dataset_explains_what_to_do_when_there_is_none(monkeypatch):
    from google.cloud import storage

    monkeypatch.setattr(storage, "Client", lambda: SimpleNamespace(list_blobs=lambda *a, **k: iter([])))
    with pytest.raises(SystemExit, match="run the pipeline once"):
        run_vertex.latest_dataset()


@pytest.mark.unit
@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        (["pipeline", "--tag", "t1"], ("pipeline", ("t1", 2, "2025,2026", False))),
        (
            ["pipeline", "--tag", "t1", "--epochs", "5", "--years", "2026", "--wait"],
            ("pipeline", ("t1", 5, "2026", True)),
        ),
        (["train", "--tag", "t2"], ("train", ("t2", "configs/qwen05b_lora.yaml", None, False, False))),
        (
            ["train", "--tag", "t2", "--data-dir", "gs://d", "--gpu", "--wait"],
            ("train", ("t2", "configs/qwen05b_lora.yaml", "gs://d", True, True)),
        ),
    ],
)
def test_cli_dispatches_to_the_right_submit(monkeypatch, argv, expected):
    calls = []
    monkeypatch.setattr(run_vertex, "submit_pipeline", lambda *a: calls.append(("pipeline", a)))
    monkeypatch.setattr(run_vertex, "submit_training", lambda *a: calls.append(("train", a)))
    monkeypatch.setattr(sys, "argv", ["run_vertex.py", *argv])
    run_vertex.main()
    assert calls == [expected]


@pytest.mark.unit
def test_cli_requires_a_tag(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["run_vertex.py", "pipeline"])
    with pytest.raises(SystemExit):
        run_vertex.main()


run_ids = st.from_regex(r"[a-z][a-z0-9-]{0,30}", fullmatch=True)


@pytest.mark.property
@given(run_ids, run_ids)
def test_layout_separates_runs_and_shares_only_the_pointers(a, b):
    la, lb = run_vertex.layout(a), run_vertex.layout(b)
    per_run = {"run_dir", "model_uri"}
    shared = set(la) - per_run
    assert all(la[k] == lb[k] for k in shared)
    assert all(la[k].endswith("/" + a) for k in per_run)
    if a != b:
        assert all(la[k] != lb[k] for k in per_run)
    assert all(v.startswith(("gs://", "/gcs/")) for v in la.values())


@pytest.mark.property
@given(
    st.sampled_from(["trade-matcher", "data-collector"]),
    st.from_regex(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,40}", fullmatch=True),
)
def test_image_tag_can_be_read_back_from_the_image(name, tag):
    # pipeline.py recovers GIT_SHA with image.rsplit(":", 1)[-1], so the registry part must never hide a ":".
    ref = run_vertex.image(name, tag)
    assert ref.rsplit(":", 1) == [ref.rsplit(":", 1)[0], tag]
    assert ref.rsplit(":", 1)[0].endswith(f"/{name}")


class Clock:
    """Stands in for datetime in run_vertex so new_run_id sees a chosen time."""

    value = datetime(2026, 1, 1)

    @classmethod
    def now(cls, tz):
        return cls.value.replace(tzinfo=tz)


@pytest.mark.property
@given(
    st.datetimes(min_value=datetime(2020, 1, 1), max_value=datetime(2099, 1, 1)),
    st.timedeltas(min_value=timedelta(seconds=1), max_value=timedelta(days=900)),
)
def test_run_ids_sort_in_time_order(start, gap):
    original, run_vertex.datetime = run_vertex.datetime, Clock
    try:
        Clock.value = start
        first = run_vertex.new_run_id("tm")
        Clock.value = start + gap
        second = run_vertex.new_run_id("tm")
    finally:
        run_vertex.datetime = original
    assert first < second  # newest run folder sorts last in gsutil ls and the console
    assert re.fullmatch(r"tm-\d{8}-\d{6}", first)
