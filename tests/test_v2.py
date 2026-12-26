"""Offline contract tests. These do not use a provider account or a running Docker daemon."""

import asyncio
import base64
import io
import json
import zipfile

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from theseus import bench, engine, importers, lab_runtime, quality, tasks
from theseus.agent import stream_claude
from theseus.analysis_api import Analysis, Matrix, analyze, matrix
from theseus.evidence import retrieve
from theseus.importers_business import SAMPLES
from theseus.importers_verifier import clinical_f1, slide_score, sql_case
from theseus.measurement import DEFINITIONS, Observation, aggregate, measurement
from theseus.plan import consume
from theseus.server import app
from theseus.streaming import Timing


@pytest.fixture(autouse=True)
def paths(tmp_path, monkeypatch):
    monkeypatch.setattr(tasks, "HOME", tmp_path)
    monkeypatch.setattr(engine, "HOME", tmp_path)
    monkeypatch.setattr(engine, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(engine, "start_prepared", lambda job: None)
    monkeypatch.setattr(bench, "_dir", lambda: tmp_path / "bench")


def test_metrics_ground_truth(tmp_path):
    t = dict(id="a", task="ask", score=1, status="pass", seconds=8)
    case = dict(id="ask", rule="exact", relevant=["a", "b"])
    spec = dict(
        provider="submit",
        observations={
            "ask": dict(
                latency_ms=2000,
                first_token_ms=700,
                input_tokens=1200,
                cached_tokens=800,
                output_tokens=80,
                retrieved=["x", "a", "a"],
                citations=["a", "a", "x"],
            )
        },
    )
    tasks.save(tmp_path / "verifier/check.json", {"actual": "yes"})
    row = measurement(tmp_path, t, case, spec, dict(input=1, output=10, cached=0.2))
    v = row["values"]
    assert v["accuracy"] == v["pass_rate"] == 100
    assert v["recall"] == v["precision"] == v["f1"] == v["citation_recall"] == 50
    assert v["mrr"] == 0.5 and v["refs"] == 2 and v["retrieved"] == 2
    assert v["length"] == 3 and v["tokens"] == 1280 and v["tps"] == 40 and v["ttft"] == 700
    assert v["cost"] == pytest.approx(0.00136)
    summary = aggregate([row], 1)
    assert summary["per_pass"]["value"] == v["cost"] and summary["tokens_per_pass"]["value"] == 1280
    assert summary["p95"]["value"] == 2000 and summary["ttft95"]["value"] == 700
    assert not any("weighted" in d["id"] for d in DEFINITIONS)


def test_missing_not_zero_and_incomplete(tmp_path):
    row = measurement(
        tmp_path,
        dict(id="x", task="a", status="fail", score=0),
        dict(id="a", rule="native"),
        dict(provider="nop"),
    )
    summary = aggregate([row], 2)
    for key in (
        "accuracy",
        "ttft",
        "tps",
        "recall",
        "refs",
        "input",
        "cost",
        "total_cost",
        "per_pass",
        "tokens_per_pass",
    ):
        assert summary[key]["value"] is None
    assert summary["mean_reward"] == dict(n=1, value=0)
    assert summary["success"]["value"] == 50


def test_keyword_coverage_and_duplicates(tmp_path):
    tasks.save(tmp_path / "verifier/check.json", {"actual": "Apple [ref:A] [ref:A] [ref:B]"})
    out = measurement(
        tmp_path,
        dict(id="x", status="fail", score=0),
        dict(id="a", rule="keywords", expected="apple\nBanana"),
        dict(provider="submit"),
    )
    assert out["values"]["answer_recall"] == 50 and out["values"]["refs"] == 2


@pytest.mark.parametrize(
    "wrong",
    [
        {"latency_ms": 5, "first_token_ms": 6},
        {"cached_tokens": 1, "input_tokens": 0},
        {"cost_usd": -1},
        {"cost_usd": float("nan")},
    ],
)
def test_bounds(wrong):
    with pytest.raises(ValidationError):
        Observation(**wrong)


def test_aggregate_zero_and_cost_gaps():
    rows = [
        {"values": {"latency": v, "cost": 0 if v == 2 else None, "pass_rate": 100}}
        for v in [1, 2, 3, 4, 20]
    ]
    out = aggregate(rows, 5)
    assert out["p50"]["value"] == 3 and out["p95"]["value"] == 20
    assert out["cost"] == {"value": 0, "n": 1} and out["total_cost"]["value"] is None


def test_retrieval_and_bad_labels():
    assert retrieve("orders report", {"a": "orders report", "b": "foo"}, 1) == ["a"]
    assert retrieve("orders", {"a": "no match"}, 2) == []
    with pytest.raises(ValidationError):
        tasks.Case(id="a", title="a", prompt="test", expected="ok", relevant=["unknown"])


def test_first_delta_and_empty():
    t = Timing()

    async def stream():
        for frame in [
            dict(type="response.created"),
            dict(type="response.output_text.delta", delta=""),
            dict(type="response.output_text.delta", delta="yes"),
            dict(
                type="response.completed",
                response={"usage": {"input_tokens": 9, "output_tokens": 1}, "model": "demo"},
            ),
        ]:
            if frame.get("delta") == "yes":
                assert t.first is None
            yield "data: " + json.dumps(frame)

    answer, u = asyncio.run(consume(stream(), t))
    assert answer == "yes" and u == (9, 1, 0)
    assert 0 <= t.first <= t.finish(u)["elapsed_ms"] and t.model == "demo"


def test_claude_stream():
    class Pipe:
        def write(self, data):
            assert data == b"test"

        async def drain(self):
            pass

        def close(self):
            pass

    class Proc:
        stdin = Pipe()

        async def wait(self):
            return 0

        @property
        def stdout(self):
            async def data():
                for frame in [
                    {"type": "system", "model": "test"},
                    {
                        "type": "stream_event",
                        "event": {"delta": {"type": "text_delta", "text": "OK"}},
                    },
                    {
                        "type": "result",
                        "result": "OK",
                        "total_cost_usd": 0.5,
                        "usage": {"input_tokens": 2, "output_tokens": 1},
                    },
                ]:
                    yield json.dumps(frame).encode()

            return data()

    t = Timing()
    assert asyncio.run(stream_claude(Proc(), "test", t)) == ("OK", (2, 1, 0))
    assert t.first is not None and t.model == "test" and t.cost == 0.5


def test_matrix_pinned_and_analyze(tmp_path):
    req = Matrix(
        name="test",
        agents=[dict(label="one", provider="oracle"), dict(label="two", provider="nop")],
        tasks=["invoice-net"],
    )
    jobs = matrix(req)["ids"]
    for i, key in enumerate(jobs):
        folder = engine.locate(key)
        tasks.save(folder / "state.json", dict(status="done"))
        tasks.save(
            folder / "trials.json",
            [dict(id="t", task="invoice-net", score=1 - i, status="pass" if i == 0 else "fail")],
        )
    info = analyze(Analysis(ids=jobs))
    assert info["shared"] == 1
    assert [r["metrics"]["accuracy"]["value"] for r in info["reports"]] == [100, 0]
    folder = engine.locate(jobs[0])
    meta = tasks.read(folder / "manifest.json")
    meta["cases"][0]["version"] = "new"
    tasks.save(folder / "manifest.json", meta)
    assert analyze(Analysis(ids=jobs))["shared"] == 0
    assert analyze(Analysis(ids=jobs, scope="all"))["reports"][0]["tasks"] == 1
    with pytest.raises(ValueError):
        analyze(Analysis(ids=[jobs[0]] * 2))


def test_preflight_no_execution(monkeypatch):
    started = []
    monkeypatch.setattr(engine, "start_prepared", started.append)
    with pytest.raises(ValueError):
        matrix(
            Matrix(
                name="x",
                agents=[
                    dict(label="a", provider="nop"),
                    dict(label="b", provider="nop", runtime="missing"),
                ],
                tasks=["invoice-net"],
            )
        )
    assert not started and not engine.history()


def test_budget_and_compression(tmp_path):
    tasks.save(tmp_path / "access.json", {"max_parallel": 1, "actors": {"test/user": 2000}})
    with pytest.raises(ValueError):
        engine.enqueue(engine.Request(name="qa", tasks=["invoice-net"], parallel=2))
    with pytest.raises(ValueError):
        engine.enqueue(
            engine.Request(
                name="qa",
                tasks=["invoice-net"],
                parallel=1,
                provider="submit",
                answers={"invoice-net": "1"},
            )
        )
    lab_runtime.enforce_budget(
        dict(provider="submit", parallel=1, tasks=["a"], samples=1),
        lab_runtime.Profile(id="x", name="test", project="test", actor="user", uid=2000),
    )
    assert lab_runtime.user_message("Now {{n}}", {"n": 2}) == "Now 2"
    for style in ("head-tail", "summary", "tail"):
        assert len(lab_runtime.compressed("x" * 9999, 1000, style)) <= 1000


@pytest.mark.parametrize("profile", list(SAMPLES))
def test_specialist_staging(profile):
    spec = importers.Stage(
        profile=profile, name=profile, mode="records", payload=json.dumps(SAMPLES[profile])
    )
    info = asyncio.run(importers.stage(spec))
    assert len(info["tasks"]) == (6 if profile == "skyline" else 1)
    with pytest.raises(ValueError):
        importers.install(info["uid"], importers.Install())
    result = importers.install(info["uid"], importers.Install(trusted=True))
    assert result["registered"] and result["benchmark"]
    item = tasks.catalog()[info["tasks"][0]["id"]]
    assert item["text_answer"]
    if profile == "rag":
        assert item["retrieved"] and item["relevant"]


def test_sql_hidden_set_and_layout():
    row = SAMPLES["sql"]
    assert sql_case(row["databases"][0], row["sql"], row["sql"], True)[0]
    assert not sql_case(row["databases"][1], row["sql"], "SELECT 1")[0]
    assert not sql_case(row["databases"][0], row["sql"], "DELETE FROM orders")[0]
    p = SAMPLES["ppt"]
    assert slide_score(p, json.dumps(p["reference"]))[0] == 1
    broken = json.loads(json.dumps(p["reference"]))
    broken["slides"][0]["boxes"][0]["x"] = 1200
    assert slide_score(p, json.dumps(broken))[0] == 0
    assert clinical_f1([], "[]") == 1


def test_zip_traversal(tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("../hidden.txt", "data")
    with pytest.raises(ValueError):
        importers.unpack(base64.b64encode(buf.getvalue()), tmp_path / "stage")


def test_training_pipeline(tmp_path):
    root = tmp_path / "production" / "inbox"
    root.mkdir(parents=True)
    entries = [
        dict(
            prompt=f"{label}业务问题{n}",
            expected=label,
            actual="other",
            title="test",
            category="test",
            sample_ok=True,
            quality=4,
        )
        for label in ["购物", "出行"]
        for n in range(2)
    ]
    tasks.save(root / "batch.json", entries)
    quality.scan()
    assert len(bench.inbox()) == 4
    batch = quality.assign(quality.Batch(name="QA", reviewers=["person1", "person2"], overlap=100))
    assert batch["count"] == 4
    data = quality.Training(name="demo", category="test")
    with pytest.raises(ValueError):
        quality.train(data)
    for row in bench.inbox():
        for name in row["item"]["reviewers"]:
            bench.review_signal(
                row["id"], bench.Verdict(reviewer=name, vote="approve", note="test")
            )
    model = quality.train(data)
    assert (
        model["passed"]
        and quality.classify(quality.model_data(model["id"]), "购物业务问题") == "购物"
    )
    assert quality.overview()["batches"][0]["agreement"] == 1
    rerun = bench.reproduce(bench.inbox()[0]["id"])
    assert engine.summary(engine.locate(rerun["id"]))["provider"] == "submit"


def test_routes_are_mounted():
    with TestClient(app, base_url="http://127.0.0.1:8765") as client:
        for endpoint in [
            "quality/overview",
            "bench",
            "feedback",
            "importers/catalog",
            "lab/overview",
            "agents",
            "scorers",
        ]:
            assert client.get("/api/" + endpoint).status_code == 200
        assert client.post("/api/matrix", json={}).status_code == 403


def test_external_agent_contract_and_no_gold(tmp_path):
    import httpx

    from theseus import service

    spec = tasks.catalog()["atlas-expense"]
    conf = service.Endpoint(url="https://agent.example.invalid/ask")
    request = service.payload(conf, spec, "trial", "")
    assert set(request) == {"question", "trial", "instruction"}
    assert request["question"] == spec["prompt"]
    conf.send_documents = True
    assert service.payload(conf, spec, "trial", "")["documents"] == spec["documents"]
    timing = Timing()
    resp = httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text='data: {"type":"delta","text":"OK"}\n\ndata: {"type":"final","result":{"tools":["search"],"retrieved":["a"]}}\n\n',
    )
    result = asyncio.run(service.parse(resp, timing))
    assert result.answer == "OK" and timing.first is not None
    tasks.save(tmp_path / "endpoints.json", {"x": {"url": "http://example.invalid/api"}})
    with pytest.raises(ValueError):
        service.endpoint("x")


def test_external_agent_never_inherits_bm25(tmp_path):
    tasks.save(tmp_path / "agent/telemetry.json", {"calls": [{"elapsed_ms": 10}], "service": {}})
    t = dict(id="sample", task="atlas-expense", status="pass", score=1)
    row = measurement(tmp_path, t, tasks.catalog()["atlas-expense"], dict(provider="service"))
    assert row["values"].get("recall") is None
    assert row["values"]["tools"] is None
    tasks.save(
        tmp_path / "agent/telemetry.json",
        {"calls": [{"elapsed_ms": 10}], "service": {"retrieved": ["IT-01"], "tools": ["search"]}},
    )
    row = measurement(tmp_path, t, tasks.catalog()["atlas-expense"], dict(provider="service"))
    assert row["values"]["recall"] == 0 and row["values"]["tools"] == 1


def test_automatic_trace_projection():
    raw = {
        "messages": [
            {"role": "user", "content": "Review?"},
            {"role": "assistant", "content": "ok"},
        ],
        "expected": "ok",
    }
    signal, _ = bench._from_record(raw)
    assert signal.kind == "good" and signal.prompt == "Review?" and signal.actual == "ok"
    assert bench.trace_summary(dict(item=signal.model_dump()))["turns"] == 2
