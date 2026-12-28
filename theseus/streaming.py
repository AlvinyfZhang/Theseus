"""Time visible text, never lifecycle events, tool calls or hidden reasoning."""

import asyncio
import json
import os
import tempfile
import time

import httpx


class Timing:
    def __init__(self, live=None):
        self.live = live
        self.wall = time.time()
        self.characters = 0
        self.written = 0
        self.started = time.perf_counter()
        self.first = None
        self.last = None
        self.model = None
        self.cost = None
        self.server = {}
        self.persist("request")

    def reset_clock(self):
        """Reset request timer right before inference send, excluding local setup/auth."""
        if self.first is None:
            self.started = time.perf_counter()

    def persist(self, phase):
        if not self.live:
            return
        from .tasks import save

        self.written = time.monotonic()
        save(
            self.live,
            dict(
                phase=phase,
                at=time.time(),
                started=self.wall,
                first=self.first,
                characters=self.characters,
            ),
        )

    def delta(self, text):
        if not text:
            return
        now = (time.perf_counter() - self.started) * 1000
        if self.first is None:
            if not text.strip():
                return
            self.first = now
            self.last = now
            self.characters += len(text)
            self.persist("stream")
        else:
            self.last = now
            self.characters += len(text)
            if time.monotonic() - self.written > 0.6:
                self.persist("stream")

    def finish(self, usage):
        self.persist("verify")
        return dict(
            first_token_ms=self.first,
            last_text_ms=self.last,
            elapsed_ms=(time.perf_counter() - self.started) * 1000,
            model=self.model,
            cost_usd=self.cost,
            usage=usage,
        )


async def codex_stream(prompt, model, timing, configured=False):
    with tempfile.TemporaryDirectory(prefix="theseus-") as cwd:
        env = {
            k: v
            for k, v in os.environ.items()
            if k
            in (
                "PATH",
                "HOME",
                "USER",
                "LANG",
                "TMPDIR",
                "LC_ALL",
                "HTTPS_PROXY",
                "HTTP_PROXY",
                "NO_PROXY",
                "SSL_CERT_FILE",
            )
        }
        args = [
            "codex",
            "app-server",
            "--stdio",
            "-c",
            'web_search="disabled"',
            "-c",
            'model_provider="openai"',
        ]
        for flag in (
            "multi_agent",
            "shell_tool",
            "unified_exec",
            "apps",
            "plugins",
            "image_generation",
            "view_image",
        ):
            args.extend(["--disable", flag])
        if configured:
            del args[
                args.index('model_provider="openai"') - 1 : args.index('model_provider="openai"')
                + 1
            ]
            env.update(
                {
                    k: os.environ[k]
                    for k in ("CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY")
                    if k in os.environ
                }
            )
        proc = await asyncio.create_subprocess_exec(
            *args,
            cwd=cwd,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=4 * 1024 * 1024,
        )

        async def send(method, params, uid=None):
            data = dict(method=method, params=params)
            if uid is not None:
                data["id"] = uid
            proc.stdin.write((json.dumps(data) + "\n").encode())
            await proc.stdin.drain()

        async def receive():
            raw = await proc.stdout.readline()
            if not raw:
                raise RuntimeError("Codex App Server 退出，请检查版本和登录")
            event = json.loads(raw)
            if "error" in event and "id" in event:
                raise RuntimeError("Codex 拒绝请求，请检查模型、版本和登录状态")
            if "method" in event and "id" in event:
                raise RuntimeError("只读评测不接受宿主机工具或授权请求")
            return event

        async def call(method, params, uid):
            await send(method, params, uid)
            while True:
                event = await receive()
                if event.get("id") == uid:
                    return event["result"]

        try:
            async with asyncio.timeout(165):
                await call(
                    "initialize",
                    dict(clientInfo=dict(name="theseus", title="Theseus", version="0.4.0")),
                    1,
                )
                await send("initialized", {})
                if not configured:
                    auth = await call("account/read", dict(refreshToken=False), 2)
                    if (auth.get("account") or {}).get("type") != "chatgpt":
                        raise RuntimeError("请使用 ChatGPT 登录 Codex")
                args = dict(
                    ephemeral=True,
                    approvalPolicy="never",
                    sandbox="read-only",
                    cwd=cwd,
                    modelProvider="openai",
                    developerInstructions="Use no tools. Answer this evaluation directly using only the input provided.",
                )
                if configured:
                    args.pop("modelProvider")
                if not model and not configured:
                    models = (await call("model/list", {}, 5))["data"]
                    model = next((m["model"] for m in models if m.get("isDefault")), None)
                if model:
                    args["model"] = model
                thread = await call("thread/start", args, 3)
                timing.model = thread.get("model")
                thread_id = thread["thread"]["id"]
                timing.reset_clock()
                await send(
                    "turn/start",
                    dict(
                        threadId=thread_id,
                        input=[dict(type="text", text=prompt, text_elements=[])],
                        effort="low",
                    ),
                    4,
                )
                usage = None
                answers = []
                while True:
                    event = await receive()
                    typ = event.get("method")
                    p = event.get("params", {})
                    if p.get("threadId", thread_id) != thread_id:
                        continue
                    if typ == "item/agentMessage/delta":
                        timing.delta(p.get("delta"))
                    if typ == "thread/tokenUsage/updated":
                        u = (p.get("tokenUsage") or {}).get("total") or {}
                        if u.get("inputTokens") is not None and u.get("outputTokens") is not None:
                            usage = (
                                int(u["inputTokens"]),
                                int(u["outputTokens"]),
                                int(u.get("cachedInputTokens") or 0),
                            )
                    if (
                        typ == "item/completed"
                        and (p.get("item") or {}).get("type") == "agentMessage"
                    ):
                        answers.append(p["item"].get("text") or "")
                    if typ == "turn/completed":
                        if not answers or p["turn"]["status"] != "completed":
                            err = p["turn"].get("error") or {}
                            if "usage limit" in err.get("message", "").lower():
                                raise RuntimeError("Codex 套餐用量已达上限，请等待刷新")
                            raise RuntimeError("Codex 生成中断，请检查套餐、网络或模型")
                        return "\n".join(answers), usage
        finally:
            if proc.returncode is None:
                proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 3)
                except TimeoutError:
                    proc.kill()
                    await proc.wait()


async def compatible(prompt, model, timing, credentials=None, inference=None, client=None):
    """The operator chooses the endpoint when launching the service. No credentials in jobs."""
    base, key = credentials or (os.getenv("THESEUS_API_BASE", ""), os.getenv("THESEUS_API_KEY", ""))
    base = base.rstrip("/")
    url = httpx.URL(base)
    if (
        not url.host
        or url.userinfo
        or url.query
        or url.fragment
        or (
            url.scheme != "https"
            and not (url.scheme == "http" and url.host in ("127.0.0.1", "localhost", "::1"))
        )
    ):
        raise ValueError("请设置 THESEUS_API_BASE 为 HTTPS 或本机 HTTP 的 /v1 地址")
    headers = {}
    if key:
        headers["Authorization"] = "Bearer " + key
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if isinstance(inference, dict):
        if inference.get("temperature") is not None:
            body["temperature"] = inference["temperature"]
        if inference.get("num_predict") is not None:
            body["max_tokens"] = inference["num_predict"]
        if inference.get("seed") is not None:
            body["seed"] = inference["seed"]

    async def _run(http):
        timing.reset_clock()
        async with http.stream(
            "POST",
            base + "/chat/completions",
            headers=headers,
            json=body,
        ) as r:
            if not r.is_success:
                raise RuntimeError(f"兼容模型请求失败 HTTP {r.status_code}")
            parts = []
            usage = None
            done = False
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if not payload:
                    continue
                if payload == "[DONE]":
                    done = True
                    break
                event = json.loads(payload)
                timing.model = event.get("model") or timing.model or model
                u = event.get("usage")
                if (
                    isinstance(u, dict)
                    and u.get("prompt_tokens") is not None
                    and u.get("completion_tokens") is not None
                ):
                    cached = (u.get("prompt_tokens_details") or {}).get("cached_tokens") or 0
                    usage = (int(u["prompt_tokens"]), int(u["completion_tokens"]), int(cached))
                for c in event.get("choices") or []:
                    if c.get("index"):
                        continue
                    if c.get("finish_reason"):
                        timing.server["done_reason"] = c["finish_reason"]
                    delta = c.get("delta") or {}
                    content = delta.get("content")
                    if content:
                        timing.delta(content)
                        parts.append(content)
            if done and parts:
                return "".join(parts), usage
            raise ValueError("未收到完整流式回答")

    if client is not None:
        return await _run(client)
    async with httpx.AsyncClient(
        timeout=150, trust_env=url.host not in ("127.0.0.1", "localhost", "::1")
    ) as local:
        return await _run(local)
