"""Direct payload integrity, common controls and wide comparisons, all offline."""

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager

import httpx
import pytest

from theseus import analysis_api as api
from theseus import direct, engine, streaming, tasks, worker


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(tasks, "HOME", tmp_path)
    monkeypatch.setattr(engine, "HOME", tmp_path)
    monkeypatch.setattr(engine, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(engine, "start_prepared", lambda job: None)
    monkeypatch.setattr(direct, "local_models", lambda: [{"name": "tiny", "digest": "1234"}])


def req(**changes):
    options = dict(
        name="plain", tasks=["invoice-net"], provider="ollama", mode="direct", model="tiny"
    )
    options.update(changes)
    return engine.Request(**options)


@pytest.mark.parametrize(
    "change",
    [
        dict(provider="codex-stream"),
        dict(provider="oracle"),
        dict(provider="service"),
        dict(runtime="debug"),
        dict(instruction="system"),
        dict(tasks=["order-rollup"]),
        dict(tasks=["atlas-stock"]),
        dict(provider="compatible", raw=True),
        dict(model=""),
        dict(mode="fixed", raw=True),
    ],
)
def test_direct_rejects_harness(change):
    with pytest.raises(ValueError):
        engine.enqueue(req(**change))


@pytest.mark.parametrize("raw", [True, False])
def test_ollama_prompt(raw, monkeypatch):
    seen = []

    class Client:
        def __init__(self, **opt):
            assert opt["trust_env"] is False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        @asynccontextmanager
        async def stream(self, method, url, **data):
            seen.append((url, data["json"]))
            yield httpx.Response(
                200,
                text='{"response":"yes","message":{"content":"yes"},"done":true,"prompt_eval_count":12,"eval_count":1}',
            )

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    result, u = asyncio.run(direct.ollama("question", "tiny", streaming.Timing(), raw=raw))
    assert result == "yes" and u == (12, 1, 0)
    url, body = seen[0]
    assert not {"system", "tools", "instructions"} & body.keys()
    if raw:
        assert url.endswith("/generate") and body["raw"] and body["prompt"] == "question"
        assert "messages" not in body
    else:
        assert url.endswith("/chat") and body["messages"] == [
            {"role": "user", "content": "question"}
        ]


def test_direct_bypasses_harbor_and_preserves_proof(monkeypatch):
    seen = []

    async def fake(spec, prompt, timer):
        seen.append(prompt)
        timer.delta("1")
        timer.server = {"done_reason": "stop"}
        return "1795", (11, 4, 0)

    def forbid(*args):
        raise AssertionError("no Docker on direct path")

    monkeypatch.setattr(direct, "call", fake)
    monkeypatch.setattr(worker, "prepare_runtime", forbid)
    job = engine.enqueue(req(samples=2))
    worker.work(job)
    text = tasks.catalog()["invoice-net"]["prompt"]
    assert seen == [text, text]
    result = api.analyze(api.Analysis(ids=[job]))["reports"][0]
    assert result["mode"] == "direct" and result["metrics"]["accuracy"]["value"] == 100
    assert result["rows"][0]["meta"]["prompt_digest"] == hashlib.sha256(text.encode()).hexdigest()
    assert result["metrics"]["cache"]["value"] is None
    assert len(result["rows"]) == 2 and result["status"] == "done"


def test_fixed_requires_matching_harness():
    models = [
        dict(label="a", provider="ollama", model="tiny"),
        dict(label="b", provider="ollama", model="other", instruction="change"),
    ]
    with pytest.raises(ValueError, match="同一控制器"):
        api.matrix(api.Matrix(name="fixed", mode="fixed", tasks=["invoice-net"], agents=models))
    models[1].update(model="tiny", instruction="")
    with pytest.raises(ValueError, match="不能重复"):
        api.matrix(api.Matrix(name="fixed", mode="fixed", tasks=["invoice-net"], agents=models))


@pytest.mark.parametrize("mode", ["direct", "agent", "fixed"])
def test_no_pair_or_twelve_target_limit(mode, monkeypatch):
    monkeypatch.setenv("THESEUS_API_BASE", "http://127.0.0.1:8000/v1")
    agents = [
        dict(label=f"Model {n}", provider="compatible", model="m" + str(n)) for n in range(17)
    ]
    batch = api.matrix(
        api.Matrix(name="multi", mode=mode, agents=agents, concurrency=5, tasks=["invoice-net"])
    )
    rows = api.analyze(api.Analysis(ids=batch["ids"]))
    assert len(rows["reports"]) == 17 and rows["shared"] == 1
    spec = json.loads((engine.locate(batch["ids"][0]) / "batch.json").read_text())
    assert spec["concurrency"] == 5
    assert all("weighted" not in x for x in rows["reports"])


def test_unknown_endpoint_and_secret_in_query(tmp_path):
    tasks.save(tmp_path / "models.json", {"bad": {"base": "https://example.invalid/v1?key=test"}})
    for name in ["bad", "unknown"]:
        with pytest.raises(ValueError):
            direct.connection(name)
