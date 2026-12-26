"""Exercise the local publication, feedback and scheduler lifecycle without paid model calls."""

import io
import json
import shutil
import zipfile

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from theseus import bench, engine, tasks


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setattr(tasks, "HOME", tmp_path)
    monkeypatch.setattr(engine, "RUNS", tmp_path / "runs")
    app = FastAPI()
    app.include_router(bench.router)

    @app.exception_handler(ValueError)
    def bad(req, exc):
        return JSONResponse({"detail": str(exc)}, status_code=400)

    with TestClient(app) as client:
        yield client


def _job(job, passed=True, provider="oracle"):
    folder = engine.RUNS / job
    request = engine.Request(name="Check", tasks=["invoice-net"], provider=provider)
    spec = tasks.freeze(tasks.catalog()["invoice-net"], folder / "dataset/invoice-net")
    tasks.save(
        folder / "manifest.json", dict(**request.model_dump(), cases=[spec], created=1, id=job)
    )
    tasks.save(folder / "state.json", dict(status="done"))
    tasks.save(
        folder / "trials.json",
        [dict(task="invoice-net", status="pass" if passed else "fail", score=int(passed))],
    )
    return folder


def _send(api, path, data):
    response = api.post("/api/" + path, json=data)
    assert response.status_code == 200, response.text
    return response.json()


def test_release_roundtrip(api, monkeypatch):
    job = "1" * 12
    path = _job(job)
    _job("2" * 12, False)
    p = dict(name="Test suite", owner="A", tasks=["invoice-net"], reviewers=["A", "B"])
    row = _send(api, "bench", p)
    key = row["id"]
    root = "bench/" + key + "/"
    publish = dict(version="v1.0", notes="Freeze tasks")
    assert api.post("/api/" + root + "publish", json=publish).status_code == 400
    assert api.post("/api/" + root + "verify", json=dict(run="2" * 12)).status_code == 400
    assert _send(api, root + "verify", dict(run=job))["status"] == "pending"
    for expert, vote, expected in [
        ("A", "approve", "pending"),
        ("B", "return", "conflict"),
        ("C", "accept", "approved"),
    ]:
        assert (
            _send(api, root + "review", dict(reviewer=expert, vote=vote, note="ok"))["status"]
            == expected
        )
    release = _send(api, root + "publish", publish)
    assert release["active"] == "v1.0"
    archive = api.get("/api/" + root + "archive/v1.0")
    with zipfile.ZipFile(io.BytesIO(archive.content)) as z:
        assert len(json.loads(z.read("release.json"))["commit"]) >= 40
        assert "dataset/invoice-net/tests/test.sh" in z.namelist()
        assert all(not name.endswith(("manifest.json", "accounts.json")) for name in z.namelist())
    p["reviewers"] = ["A"]
    after = _send(api, root + "edit", p)
    assert not after["votes"] and after["active"] == "v1.0"
    _send(api, root + "verify", dict(run=job))
    _send(api, root + "review", dict(reviewer="A", vote="approve", note="ok"))
    _send(api, root + "publish", dict(version="v2.0", notes="alternate"))
    assert _send(api, root + "activate/v1.0", {})["active"] == "v1.0"
    scheduled = []

    def fake(req):
        scheduled.append(req)
        return "9" * 12

    monkeypatch.setattr(engine, "enqueue", fake)
    cfg = dict(version="v2.0", template=job, weekday=2, at="12:00", enabled=True)
    _send(api, root + "schedule", cfg)
    with bench._write() as db:
        db["benches"][key]["schedule"]["next"] = 1
    bench.tick()
    bench.tick()
    assert len(scheduled) == 1 and scheduled[0].source == job
    assert api.get("/api/bench").json()[0]["regressions"][0]["version"] == "v2.0"
    _job("3" * 12, provider="codex")
    assert (
        api.post("/api/" + root + "regress", json={**cfg, "template": "3" * 12}).status_code == 400
    )
    shutil.rmtree(path)
    archived = bench.archived_source(job)
    assert (archived / "dataset/invoice-net/task.toml").is_file()


def test_changed_dataset_stops_release(api):
    job = "b" * 12
    folder = _job(job)
    key = _send(api, "bench", dict(name="Suite", owner="A", tasks=["invoice-net"]))["id"]
    _send(api, "bench/" + key + "/verify", dict(run=job))
    (folder / "dataset/invoice-net/instruction.md").write_text("changed")
    assert (
        api.post(
            "/api/bench/" + key + "/review", json=dict(reviewer="A", vote="approve", note="pass")
        ).status_code
        == 400
    )


def test_feedback_conversion_training(api):
    b = _send(api, "bench", dict(name="Regression", owner="Local", tasks=["invoice-net"]))
    task = tasks.catalog()["invoice-net"]
    export = dict(
        task={**task, "version": "example"},
        trial=dict(
            id="invoice-net__xyz", status="fail", trace={"steps": []}, check=dict(actual="1")
        ),
        run="f" * 12,
    )
    ids = _send(api, "feedback/import", [export, export])["ids"]
    assert ids[0] == ids[1]
    ticket = api.get("/api/feedback").json()[0]
    assert ticket["duplicates"] == 1 and ticket["item"]["actual"] == "1"
    root = "feedback/" + ids[0] + "/"
    convert = dict(task_id="real-case", benchmark=b["id"])
    assert api.post("/api/" + root + "convert", json=convert).status_code == 400
    _send(
        api,
        root + "edit",
        {**ticket["item"], "reviewers": ["Expert"], "quality": 5, "sample_ok": True},
    )
    _send(api, root + "review", dict(reviewer="Expert", vote="approve", note="Checked"))
    assert _send(api, root + "convert", convert)["task"] == "real-case"
    assert "real-case" in api.get("/api/bench").json()[0]["profile"]["tasks"]
    assert tasks.catalog()["real-case"]["expected"] == task["expected"]
    for fmt in ["tasks", "sft", "dpo"]:
        sample = api.get("/api/feedback/export/" + fmt).json()
        if fmt == "tasks":
            assert tasks.Case.model_validate(sample).id == "real-case"
        if fmt == "dpo":
            assert sample["rejected"] == "1" and sample["chosen"] == task["expected"]
    assert api.get("/api/feedback/export/sft?category=other").status_code == 400


def test_training_skips_unapproved_or_sensitive(api):
    for i, value in enumerate(["sk-" + "t" * 50, "private"]):
        record = _send(
            api,
            "feedback",
            dict(
                title="T", prompt="Q", expected=value, quality=5, sample_ok=i == 0, reviewers=["E"]
            ),
        )
        _send(
            api,
            "feedback/" + record["id"] + "/review",
            dict(reviewer="E", note="A", vote="approve"),
        )
    assert api.get("/api/feedback/export/sft").status_code == 400


def test_registration_splits_in_batches(api):
    for i in range(2):
        tasks.import_cases(
            [
                tasks.Case(id="q-" + str(i * 100 + j), title="t", prompt="p", expected="q")
                for j in range(100)
            ]
        )
    key = bench.register_external("Demo", [f"q-{j}" for j in range(200)], "local", "123")
    profiles = api.get("/api/bench").json()
    assert len(profiles) == 2
    assert key in [r["id"] for r in profiles]
    assert sum(len(r["profile"]["tasks"]) for r in profiles) == 200
