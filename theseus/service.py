"""Evaluate an operator-configured, independent agent end to end."""

import json
import os

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from . import tasks
from .measurement import Observation


class Endpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str
    token_env: str = Field(default="", pattern=r"^([A-Za-z_][A-Za-z0-9_]{0,100})?$")
    send_documents: bool = False


def endpoint(name):
    config = tasks.read(tasks.HOME / "endpoints.json", {})
    if not isinstance(config, dict) or name not in config:
        raise ValueError("请先在本机数据目录 endpoints.json 配置外部 Agent，填入已登记的服务编号")
    try:
        e = Endpoint.model_validate(config[name])
        url = httpx.URL(e.url)
    except (ValidationError, httpx.InvalidURL):
        raise ValueError("外部 Agent 地址配置有误") from None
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
        raise ValueError("外部 Agent 仅接受 HTTPS 或本机 HTTP，无 URL 凭据、查询参数和片段")
    if e.token_env and not os.getenv(e.token_env):
        raise ValueError("外部 Agent 未配置所需的环境变量")
    return e


class Result(Observation):
    answer: str = Field(max_length=32000)
    model: str = Field(default="", max_length=150)
    tools: list[str] | None = Field(default=None, max_length=500)
    model_calls: int | None = Field(default=None, ge=0, le=100000)


def payload(config, case, trial, instruction):
    # Do not leak gold annotations, solutions, or precomputed BM25 candidates.
    prompt = case["prompt"].rstrip().removesuffix(tasks.OUTPUT)
    if case.get("documents") and "\n<evidence>\n" in prompt:
        prompt = prompt.rsplit("\n<evidence>\n", 1)[0]
    body = {
        "trial": trial,
        "question": prompt,
        "instruction": instruction,
    }
    if config.send_documents:
        body["documents"] = case.get("documents", {})
    return body


async def parse(response, timing):
    stream = "text/event-stream" in response.headers.get("content-type", "")
    size = 0
    content = []
    result = None
    async for line in response.aiter_lines():
        size += len(line)
        if size > 2_000_000:
            raise ValueError("Agent 响应过大")
        if not stream:
            content.append(line)
            continue
        if not line.startswith("data:"):
            continue
        raw_ev = line[5:].strip()
        if not raw_ev or raw_ev == "[DONE]":
            continue
        obj = json.loads(raw_ev)
        if obj.get("type") == "delta":
            timing.delta(obj["text"])
            content.append(obj["text"])
        elif obj.get("type") == "final":
            result = obj["result"]
            result.setdefault("answer", "".join(content))
            break
    if not stream:
        result = json.loads("\n".join(content))
    if not isinstance(result, dict):
        raise ValueError("Agent 缺少完整结果")
    return Result.model_validate(result)


async def request(name, case, trial, instruction, timing):
    conf = endpoint(name)
    headers = {"Accept": "text/event-stream, application/json"}
    if conf.token_env:
        headers["Authorization"] = "Bearer " + os.environ[conf.token_env]
    try:
        async with httpx.AsyncClient(
            timeout=170, follow_redirects=False, trust_env=False
        ) as client:
            async with client.stream(
                "POST", conf.url, json=payload(conf, case, trial, instruction), headers=headers
            ) as response:
                if not response.is_success:
                    raise RuntimeError(f"外部 Agent 请求失败 HTTP {response.status_code}")
                result = await parse(response, timing)
    except (httpx.HTTPError, TypeError, ValueError, KeyError, AttributeError):
        raise RuntimeError("外部 Agent 请求或响应格式异常，请核查服务接口与流式事件") from None
    timing.model = result.model or name
    timing.cost = result.cost_usd
    usage = None
    if result.input_tokens is not None and result.output_tokens is not None:
        usage = (result.input_tokens, result.output_tokens, result.cached_tokens or 0)
    return result, usage
