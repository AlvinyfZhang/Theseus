"""One-shot model inference without an Agent. No CLI, tools, RAG, system prompt, or VM."""

import asyncio
import hashlib
import json
import os
import re
import uuid
from datetime import UTC, datetime

import httpx

from . import tasks
from .check import matches
from .streaming import Timing, compatible

OLLAMA = "http://127.0.0.1:11434"
DIRECT = {"ollama", "compatible", "chatgpt"}
FIXED = DIRECT | {"codex-stream", "switch-codex", "claude", "codex"}


def connections():
    configuration = tasks.read(tasks.HOME / "models.json", {})
    if not isinstance(configuration, dict):
        raise ValueError("models.json 应为对象")
    return configuration


def connection(key):
    if not key:
        return os.getenv("THESEUS_API_BASE", ""), os.getenv("THESEUS_API_KEY", "")
    info = connections().get(key)
    if not isinstance(info, dict) or not re.fullmatch(r"[\w.-]{1,64}", key):
        raise ValueError("找不到模型连接，请检查 models.json")
    try:
        url = httpx.URL(info["base"])
    except (KeyError, TypeError, httpx.InvalidURL):
        raise ValueError("模型连接地址无效") from None
    if (
        not url.host
        or url.userinfo
        or url.query
        or url.fragment
        or (
            url.scheme != "https"
            and not (url.scheme == "http" and url.host in ("localhost", "127.0.0.1", "::1"))
        )
    ):
        raise ValueError("模型服务只支持本机 HTTP 或远程 HTTPS")
    var = info.get("key_env", "")
    if var and not os.getenv(var):
        raise ValueError("尚未配置模型服务所需的凭据")
    return str(url).rstrip("/"), os.getenv(var, "") if var else ""


def local_models():
    try:
        with httpx.Client(timeout=2, trust_env=False) as c:
            value = c.get(OLLAMA + "/api/tags").raise_for_status().json()
        return [
            {"name": d["name"], "digest": d.get("digest", ""), "bytes": d.get("size")}
            for d in value["models"]
            if not d.get("remote_host") and "cloud" not in d["name"].lower()
        ]
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return []


def validate(spec):
    if spec.connection and spec.provider != "compatible":
        raise ValueError("仅兼容 API 可以选择专用端点")
    if spec.raw and (spec.mode != "direct" or spec.provider != "ollama"):
        raise ValueError("Raw 模式仅适用于 Ollama 基座直测")
    if spec.mode == "direct":
        if (
            spec.provider not in DIRECT
            or spec.instruction
            or spec.runtime
            or spec.branch
            or not spec.model
        ):
            raise ValueError(
                "基座直测只接受具名模型与原始题面，禁止 Agent、附加指令、工具与运行方案"
            )
    if spec.mode == "fixed" and (spec.provider not in FIXED or not spec.model):
        raise ValueError("固定 Agent 实验需要明确的模型名称")
    if spec.provider == "ollama" and spec.model not in {m["name"] for m in local_models()}:
        raise ValueError("本机 Ollama 未列出此模型，请先启动 Ollama 并安装模型")
    if spec.provider == "compatible" and not (spec.model and connection(spec.connection)[0]):
        raise ValueError("请填写模型 ID，并设置 THESEUS_API_BASE 或 models.json 中的连接")


def eligible(task):
    return task.get("rule") in (
        "exact",
        "json",
        "number",
        "contains",
        "keywords",
        "set",
    ) and not task.get("documents")


async def ollama(prompt, model, timing, raw=False, options=None, client=None):
    body = {
        "model": model,
        "stream": True,
        "keep_alive": "2m",
        "options": options or {"num_ctx": 4096, "num_predict": 512, "temperature": 0},
    }
    if raw:
        body.update(prompt=prompt, raw=True)
        route = "generate"
    else:
        body.update(messages=[{"role": "user", "content": prompt}], think=False)
        route = "chat"
    pieces = []

    async def _run(http):
        timing.reset_clock()
        async with http.stream("POST", OLLAMA + "/api/" + route, json=body) as response:
            if not response.is_success:
                raise RuntimeError(f"Ollama HTTP {response.status_code}，检查模型、内存或推理选项")
            async for line in response.aiter_lines():
                if not line:
                    continue
                msg = json.loads(line)
                if msg.get("error"):
                    raise RuntimeError("Ollama 返回推理错误")
                text = (
                    msg.get("response", "")
                    if raw
                    else (msg.get("message") or {}).get("content", "")
                )
                if text:
                    timing.delta(text)
                    pieces.append(text)
                if msg.get("done"):
                    timing.model = msg.get("model") or model
                    timing.server = {
                        k: msg.get(k)
                        for k in (
                            "load_duration",
                            "prompt_eval_duration",
                            "eval_duration",
                            "done_reason",
                        )
                    }
                    usage = (
                        (int(msg["prompt_eval_count"]), int(msg["eval_count"]), 0)
                        if "prompt_eval_count" in msg and "eval_count" in msg
                        else None
                    )
                    return "".join(pieces), usage
        raise RuntimeError("Ollama 流中断，未返回结束标记")

    if client is not None:
        return await _run(client)
    async with httpx.AsyncClient(timeout=240, trust_env=False) as local:
        return await _run(local)


async def call(spec, prompt, clock, client=None):
    provider = spec["provider"]
    inf = spec.get("inference")
    if provider == "chatgpt":
        from .plan import infer

        return await infer(spec["account"], spec["model"], prompt, clock, inf, client=client)
    if provider == "ollama":
        return await ollama(prompt, spec["model"], clock, spec["raw"], inf, client=client)
    if provider == "compatible":
        return await compatible(
            prompt, spec["model"], clock, connection(spec.get("connection", "")), inf, client=client
        )
    raise ValueError("基座直测禁止使用 Agent 适配器")


_DEFAULT_CALL = call


def stamp():
    return datetime.now(UTC).isoformat()


async def one(folder, spec, t, *, verified=False, client=None):
    name = t["id"] + "__" + uuid.uuid4().hex[:8]
    path = folder / "jobs" / folder.name / name
    if not verified and tasks.digest(folder / "dataset" / t["id"]) != t["version"]:
        raise ValueError("任务快照有变动")
    # Serialize only the original task statement. Everything that follows is local grading.
    prompt = t["prompt"]
    start = stamp()
    data = dict(
        task_name=t["id"],
        trial_name=name,
        started_at=start,
        task_checksum=t["version"],
        agent_result={},
        exception_info=None,
        reward_valid=False,
    )
    meter = Timing(path / "agent" / "live.json")
    try:
        async with asyncio.timeout(360):
            if client is not None and call is _DEFAULT_CALL:
                answer, usage = await call(spec, prompt, meter, client=client)
            else:
                answer, usage = await call(spec, prompt, meter)
        finished = stamp()
        item = meter.finish(usage)
        item["prompt_sha256"] = hashlib.sha256(prompt.encode()).hexdigest()
        item["server"] = getattr(meter, "server", {})
        tasks.save(path / "agent/telemetry.json", dict(calls=[item]))
        if usage:
            data["agent_result"] = dict(
                n_input_tokens=usage[0], n_output_tokens=usage[1], n_cache_tokens=usage[2]
            )
        final_metrics = (
            dict(
                total_prompt_tokens=usage[0],
                total_completion_tokens=usage[1],
                total_cached_tokens=usage[2],
                total_steps=2,
            )
            if usage
            else dict(total_steps=2)
        )
        tasks.save(
            path / "agent/trajectory.json",
            {
                "schema_version": "ATIF-v1.8",
                "session_id": name,
                "agent": {
                    "name": "direct-model",
                    "version": "0.4",
                    "model_name": meter.model or spec["model"],
                },
                "steps": [
                    {"step_id": 1, "source": "user", "message": prompt, "timestamp": start},
                    {"step_id": 2, "source": "agent", "message": answer, "timestamp": finished},
                ],
                "final_metrics": final_metrics,
            },
        )
        data["agent_execution"] = dict(started_at=start, finished_at=finished)
        ok = matches(answer, t["expected"], t["rule"])
        tasks.save(
            path / "verifier/check.json",
            dict(rule=t["rule"], expected=t["expected"], actual=answer, passed=ok),
        )
        (path / "verifier/reward.txt").write_text(str(int(ok)))
        data.update(
            verifier_result={"rewards": {"reward": float(ok)}},
            reward_valid=True,
            verifier=dict(started_at=finished, finished_at=stamp()),
        )
    except asyncio.CancelledError:
        data["exception_info"] = {"exception_message": "已取消"}
        raise
    except Exception as e:
        msg = (
            str(e)
            if isinstance(e, (ValueError, RuntimeError)) and not isinstance(e, json.JSONDecodeError)
            else type(e).__name__
        )
        data["exception_info"] = dict(exception_message=msg[:280])
    finally:
        data["finished_at"] = stamp()
        tasks.save(path / "result.json", data)


async def execute(folder, spec):
    # Verify each unique task digest once before fanning out across samples.
    for t in spec["cases"]:
        if tasks.digest(folder / "dataset" / t["id"]) != t["version"]:
            raise ValueError(f"任务快照有变动: {t['id']}")
    work = iter(spec["cases"] * spec["samples"])
    limits = httpx.Limits(
        max_connections=max(16, spec["parallel"] * 2),
        max_keepalive_connections=max(8, spec["parallel"]),
    )
    trust_env = spec.get("provider") != "ollama"
    if spec.get("provider") == "compatible":
        base, _ = connection(spec.get("connection", ""))
        trust_env = httpx.URL(base).host not in ("127.0.0.1", "localhost", "::1")

    async with httpx.AsyncClient(timeout=240, trust_env=trust_env, limits=limits) as pool:

        async def loop():
            for t in work:
                if (folder / "stop").exists():
                    break
                await one(folder, spec, t, verified=True, client=pool)

        active = [
            asyncio.create_task(loop())
            for _ in range(min(spec["parallel"], len(spec["cases"]) * spec["samples"]))
        ]
        while not all(a.done() for a in active):
            if (folder / "stop").exists():
                for a in active:
                    a.cancel()
                await asyncio.gather(*active, return_exceptions=True)
                return
            await asyncio.sleep(0.15)
        await asyncio.gather(*active)
