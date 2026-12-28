"""Deterministic, local checks for the lab; no paid API, cloud, or production state."""

import asyncio
import time

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from theseus import (
    bench,
    engine,
    extension,
    lab_runtime,
    restore,
    studio,
    tasks,
    training,
    upstream,
    verification,
)
from theseus.server import app


@pytest.fixture(autouse=True)
def local(tmp_path, monkeypatch):
    monkeypatch.setattr(tasks, "HOME", tmp_path)
    monkeypatch.setattr(engine, "HOME", tmp_path)
    monkeypatch.setattr(engine, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(upstream, "CACHE", tmp_path / "upstream")
    monkeypatch.setattr(engine, "start_prepared", lambda job: None)


def test_startup_check_and_failed_upgrade(monkeypatch):
    sha = ["1" * 40]
    calls = []

    def head():
        calls.append(sha[0])
        return sha[0]

    def stage(rev):
        folder = upstream.environment_key(rev)
        v = upstream.CACHE / folder
        (v / "bin").mkdir(parents=True)
        (v / ".ready").touch()
        (v / "bin/python").touch()
        (v / "bin/harbor").touch()
        return dict(directory=folder, sha=rev, version="0.31.0")

    monkeypatch.setattr(upstream, "head", head)
    monkeypatch.setattr(upstream, "install", stage)
    assert upstream.check()["state"] == "updated"
    assert upstream.check()["state"] == "current"
    original = upstream.selected()
    sha[0] = "2" * 40
    assert upstream.check()["state"] == "updated"
    assert upstream.selected() != original
    assert tasks.read(upstream.CACHE / "previous.json")["sha"] == "1" * 40

    def broken(v):
        raise ValueError("Invalid candidate")

    sha[0] = "3" * 40
    monkeypatch.setattr(upstream, "install", broken)
    failed = upstream.check()
    assert failed["state"] == "fallback" and failed["active"]["sha"] == "2" * 40
    assert len(calls) == 4


def test_raw_commit_detection(monkeypatch):
    monkeypatch.setattr(
        upstream, "run", lambda *a, **k: "ref: refs/heads/main\tHEAD\n" + "f" * 40 + "\tHEAD"
    )
    assert upstream.head() == "f" * 40
    monkeypatch.setattr(upstream, "run", lambda *a, **k: "bad")
    with pytest.raises(ValueError):
        upstream.head()


def test_gating_and_template_versions():
    spec = studio.Rubric(
        name="test",
        threshold=0.5,
        rules=[
            studio.Criterion(name="A", kind="exact", weight=3),
            studio.Criterion(name="B", kind="contains", value="marker", floor=0.1),
        ],
    )
    assert studio.create(spec)["version"] == 1
    assert studio.create(spec)["version"] == 2
    result = asyncio.run(studio.preview(studio.Preview(rubric=spec, expected="x", answer="x")))
    assert result["score"] == 0.75 and not result["passed"]


def test_judge_contract(monkeypatch):
    async def predict(c, prompt):
        return '{"score":0.91,"reason":"good"}', {"model": "trial"}

    monkeypatch.setattr(studio, "infer", predict)
    result = asyncio.run(
        studio.preview(
            studio.Preview(
                rubric=studio.Rubric(
                    name="test", rules=[studio.Criterion(name="J", kind="judge", value="match")]
                )
            )
        )
    )
    assert result["passed"] and result["checks"][0]["score"] == 0.91
    with pytest.raises(ValueError):
        studio.parse_judgment({"score": float("nan")})


def test_script_and_missing_budget(monkeypatch):
    received = []

    def script(code, case):
        received.append((code, case["answer"]))
        return 0.5

    monkeypatch.setattr(studio, "sandbox", script)
    r = studio.Rubric(
        name="scores",
        rules=[
            {"kind": "python", "name": "script", "value": "grade"},
            {"kind": "tokens", "name": "budget", "value": "50"},
        ],
    )
    with pytest.raises(ValueError):
        asyncio.run(studio.preview(studio.Preview(rubric=r, answer="yes")))
    ok = asyncio.run(studio.preview(studio.Preview(rubric=r, measures={"tokens": 31})))
    assert ok["score"] == 0.75 and received[0] == ("grade", "yes")


def test_vector_governance(monkeypatch):
    p = lab_runtime.Profile(
        id="demo",
        name="test",
        recall=True,
        semantic=True,
        max_notes=2,
        min_relevance=0.1,
        ttl_days=1,
    )
    monkeypatch.setattr(
        extension,
        "embed",
        lambda strings: [[1.0, 0.0] if "退款" in x else [0.0, 1.0] for x in strings],
    )
    for s in ("退款政策", "产品信息", "退款政策"):
        extension.remember(p, s)
    assert len(tasks.read(lab_runtime.memfile(p))) == 2
    response = extension.search_batch(p, ["如何退款"])
    assert response[0][0]["text"] == "退款政策"
    assert all("vector" not in v for v in response[0])
    f = lab_runtime.memfile(p).with_suffix(".vectors.json")
    rows = tasks.read(f)
    rows[-1]["at"] = time.time() - 2 * 86400
    tasks.save(f, rows)
    assert extension.search_batch(p, ["退款"]) == [[]]


def test_auto_replay_fields():
    record = {
        "messages": [
            {"role": "user", "content": "先取 A"},
            {"role": "assistant", "content": "B"},
            {"role": "user", "content": "输出编号"},
        ],
        "expected": "A",
    }
    key = bench.ingest_records([record])["ids"][0]
    with pytest.raises(ValueError):
        restore.recreate(key, restore.Recreate(trusted=False))
    repro = bench.reproduce(key)
    assert tasks.read(engine.locate(repro["id"]) / "manifest.json")["provider"] == "submit"


def test_true_agent_replay(monkeypatch):
    monkeypatch.setattr(engine.direct, "local_models", lambda: [dict(name="local", digest="demo")])
    row = {
        "messages": [
            {"role": "user", "content": "A"},
            {"role": "assistant", "content": "B"},
            {"role": "user", "content": "Last user question"},
        ],
        "expected": "target",
    }
    key = bench.ingest_records([row])["ids"][0]
    job = restore.recreate(key, restore.Recreate(model="local", trusted=True))
    f = engine.locate(job["id"])
    task = next((f / "dataset").iterdir())
    assert tasks.read(task / "theseus-simulator.json")["turns"] == ["Last user question"]
    assert "target" not in (task / "instruction.md").read_text()
    assert tasks.read(f / "manifest.json")["provider"] == "ollama"


def test_training_split_and_parser(tmp_path):
    train, valid = training.prepare(training.Config(name="s", source="demo"))
    assert len(train) == 13 and len(valid) == 3
    with pytest.raises(ValueError):
        training.prepare(training.Config(name="x", source="local", data="{}"))
    (tmp_path / "training.log").write_text(
        "  1   \x1b[1mval\x1b[0m 0.654   1.01s\n  1   0.83    50\nIter 2: Val loss 0.5\n"
    )
    assert [x["loss"] for x in training.series(tmp_path)] == [0.654, 0.83, 0.5]


@pytest.mark.parametrize(
    "body",
    [
        {"status": 0},
        {
            "exception_info": {"exception_message": "broken"},
            "reward_valid": True,
            "verifier_result": {"rewards": {"reward": 1}},
        },
        {"reward_valid": False, "verifier_result": {"rewards": {"reward": 1}}},
    ],
)
def test_verification_excludes_errors(tmp_path, body):
    tasks.save(tmp_path / "trial/result.json", body)
    assert verification.scores(tmp_path)[0] is None


def test_do_not_execute_unreviewed():
    with pytest.raises(ValueError):
        restore.browser(restore.Browser(url="http://localhost:8000"))
    with pytest.raises(ValueError):
        restore.browser(restore.Browser(url="https://unknown.invalid/", trusted=True))
    with pytest.raises(ValueError):
        restore.presentation(restore.NativeDeck(data=""))
    with pytest.raises(ValidationError):
        restore.Process(op="restore", point="../")
    with pytest.raises(ValueError):
        verification.start(verification.Request(uid="a" * 12))


def test_portal():
    with TestClient(app, base_url="http://127.0.0.1:8765") as client:
        for path in [
            "studio/rules",
            "studio/runs",
            "restore/presentation",
            "restore/browser",
            "restore/process",
            "restore/ocr",
            "ext/status",
            "verification/report",
            "finetune/jobs",
            "upstream",
        ]:
            assert client.get("/api/" + path).status_code == 200
        assert client.post("/api/upstream/check").status_code == 403
