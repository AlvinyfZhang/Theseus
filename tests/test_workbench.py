import asyncio
import json
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from theseus import engine, plan, tasks
from theseus.agent import cli_command, parse_cli
from theseus.check import matches
from theseus.rank import ranking
from theseus.server import app, safe_cell
from theseus.tasks import Case, catalog, examples, import_cases, read, save


@pytest.fixture(autouse=True)
def local(tmp_path, monkeypatch):
    monkeypatch.setattr(tasks, "HOME", tmp_path)
    monkeypatch.setattr(engine, "HOME", tmp_path)
    monkeypatch.setattr(engine, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(plan, "ROOT", tmp_path / "auth")
    monkeypatch.setattr(plan, "_pending", {})


@pytest.mark.parametrize(
    ("rule", "a", "b", "expected"),
    [
        ("number", "5.00", "5", True),
        ("number", "NaN", "NaN", False),
        ("number", "4x", "4", False),
        ("exact", " x\n", "x", True),
        ("exact", None, "", False),
        ("exact", "Hi", "hi", False),
        ("json", '{"a":2,"b":1}', '{"b":1,"a":2.0}', True),
        ("json", "true", "1", False),
        ("json", "[3,2]", "[2,3]", False),
        ("json", '{"a":1,"a":2}', '{"a":2}', False),
        ("json", "Infinity", "Infinity", False),
        ("json", "not json", "null", False),
    ],
)
def test_scoring(rule, a, b, expected):
    assert matches(a, b, rule) is expected


def test_generated_task_matches_harbor(tmp_path):
    from harbor.models.task.task import Task

    for case in examples():
        path = tmp_path / case.id
        case.materialize(path)
        assert Task(path).config.environment.docker_image == tasks.IMAGE
        assert "network_mode: none" in (path / "environment/docker-compose.yaml").read_text()
        assert case.expected == read(path / "tests/spec.json")["expected"]
        assert (path / "solution/answer.txt").read_text() == case.expected


def test_batch_and_revision(tmp_path):
    case = Case(id="sample", title="test", category="a", prompt="one plus one", expected="2")
    with pytest.raises(ValueError):
        import_cases([case, examples()[0]])
    assert "sample" not in catalog()
    import_cases([case])
    before = tasks.freeze(catalog()["sample"], tmp_path / "a")
    import_cases([case.model_copy(update={"expected": "3"})], edit=True)
    after = tasks.freeze(catalog()["sample"], tmp_path / "b")
    assert before["version"] != after["version"]
    assert read(tmp_path / "a/tests/spec.json")["expected"] == "2"


@pytest.mark.parametrize("invalid", ["../local", "/x", "A test", "a;rm", "a.b", ""])
def test_reject_path(invalid):
    with pytest.raises(ValidationError):
        engine.Request(name="demo", tasks=[invalid])


def test_reward_validity():
    raw = {"verifier_result": {"rewards": {"reward": 0}}}
    assert engine.score(raw) == 0
    assert engine.score(dict(raw, reward_valid=False)) is None
    assert engine.score(dict(raw, exception_info={"message": "error"})) is None
    assert engine.score({"verifier_result": {"rewards": {"a": 1, "b": 2}}}) is None
    assert engine.score({"verifier_result": {"rewards": {"metric": 0.75}}}) == 0.75


def test_latest_coverage():
    trials = [
        dict(task=t, score=s, started=n)
        for n, t, s in [
            ("2", "stale", None),
            ("1", "ok", 1),
            ("1", "zero", 0),
            ("1", "stale", 1),
            ("1", "extra", 1),
        ]
    ]
    assert engine.coverage(["ok", "zero", "stale", "missing"], trials) == dict(
        total=4, scored=2, errors=1, missing=1
    )
    assert engine.coverage(None, trials) is None


def test_ties():
    rows = [dict(login=f"user{i}", contributions=3 if i > 95 else 5) for i in range(103)]
    assert ranking(rows, "USER99")["positions"] == [97, 103]
    assert ranking(rows, "USER99")["same_count_positions"] == [97, 103]
    assert ranking(rows, "absent")["positions"] is None


def test_cli_response():
    raw = "\n".join(
        json.dumps(v)
        for v in [
            dict(type="item.completed", item=dict(type="agent_message", text="OK")),
            dict(
                type="turn.completed",
                usage=dict(input_tokens=18, output_tokens=2, cached_input_tokens=5),
            ),
        ]
    )
    assert parse_cli("codex", raw) == ("OK", (18, 2, 5))
    assert "--ignore-user-config" in cli_command("codex", "")
    assert "--ignore-user-config" not in cli_command("switch-codex", "")
    with pytest.raises(RuntimeError):
        parse_cli("codex", raw.splitlines()[0])


def test_plan_oauth(monkeypatch):
    url = "http://127.0.0.1:8765/auth/callback"
    q = {k: v[0] for k, v in parse_qs(urlparse(plan.begin(url)).query).items()}
    assert q["client_id"] == plan.DYNAMIC and q["code_challenge_method"] == "S256"
    assert q["ext_agent_host_id"].startswith("urn:uuid:")
    monkeypatch.setattr(
        plan,
        "exchange",
        lambda **kw: dict(
            access_token="test-access",
            expires_in=3600,
            token_type="Bearer",
            id_token="test-id",
            scope=plan.SCOPE,
        ),
    )
    monkeypatch.setattr(
        plan, "verify", lambda identity, client, nonce: dict(sub="123", email="example@example.org")
    )
    callback = dict(code="fake", client_id="test-client", state=q["state"])
    assert plan.finish(callback) == "welcome"
    with pytest.raises(ValueError):
        plan.finish(callback)
    (account,) = plan.accounts()
    assert "access_token" not in account and account["enabled"]
    assert (plan.ROOT / "accounts.json").stat().st_mode & 0o777 == 0o600
    assert plan.logout(account["id"])
    assert not plan.accounts()[0]["enabled"]
    params = parse_qs(urlparse(plan.begin(url, account["id"])).query)
    assert params["client_id"] == ["test-client"] and "agent_name_hint" not in params
    assert params["ext_agent_host_id"] == [q["ext_agent_host_id"]]
    with pytest.raises(ValueError):
        plan.finish(dict(code="fake", client_id="different", state=params["state"][0]))


def test_no_grant_no_inference():
    assert not plan.enabled(dict(access_token="yes", scopes=["openid", "profile"]))
    with pytest.raises(ValueError):
        plan.token("unknown")
    with pytest.raises(ValueError):
        plan.finish({"state": "x"})


def test_stream():
    async def lines(end):
        yield 'data: {"type":"response.output_text.delta","delta":"ok"}'
        if end:
            yield 'data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}'

    assert asyncio.run(plan.consume(lines(True))) == ("ok", (10, 2, 0))
    with pytest.raises(ValueError):
        asyncio.run(plan.consume(lines(False)))


def test_server_boundaries():
    with TestClient(app, base_url="http://127.0.0.1:8765") as client:
        assert client.get("/api/tasks").status_code == 200
        assert client.get("/api/tasks", headers={"host": "external.test:8765"}).status_code == 403
        assert client.post("/api/tasks", json=[]).status_code == 403
        assert (
            client.post(
                "/api/tasks", json=[], headers={"origin": "http://other", "x-theseus": "1"}
            ).status_code
            == 403
        )
        assert client.post("/api/tasks", json=[], headers={"x-theseus": "1"}).status_code == 400
        assert client.get("/api/runs/unknown").status_code == 400
    assert safe_cell(" =1").startswith("'")
    assert safe_cell(1) == 1


def test_job_summary(tmp_path):
    path = tmp_path / "run"
    save(path / "state.json", dict(status="done"))
    save(path / "manifest.json", dict(tasks=["a", "b", "c"], samples=1, cases=[], account="local"))
    save(
        path / "trials.json",
        [
            dict(score=s, status=v, task=t)
            for s, v, t in [(0, "fail", "a"), (1, "pass", "b"), (None, "error", "c")]
        ],
    )
    result = engine.summary(path)
    assert result["rate"] == 0.5 and result["mean"] == 0.5 and result["counts"]["error"] == 1
    assert "account" not in result


def test_harbor_zip_export():
    import io
    import zipfile

    job = "ab" * 6
    folder = engine.RUNS / job
    item = catalog()["invoice-net"]
    frozen = tasks.freeze(item, folder / "dataset/invoice-net")
    save(folder / "manifest.json", {"cases": [frozen]})
    with TestClient(app, base_url="http://127.0.0.1:8765") as client:
        path = "/api/runs/" + job + "/dataset.zip"
        response = client.get(path)
        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert "invoice-net/tests/test.sh" in archive.namelist()
            assert all(f.startswith("invoice-net/") for f in archive.namelist())
        (folder / "dataset/invoice-net/instruction.md").write_text("changed")
        assert client.get(path).status_code == 400
