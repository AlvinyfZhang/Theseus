"""Sign in with ChatGPT for a local public client, isolated from CLI accounts."""

import asyncio
import base64
import fcntl
import hashlib
import json
import secrets
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlencode

import httpx
import jwt

from .tasks import read, save

AUTH = "https://auth.openai.com"
RESOURCE = "https://api.openai.com/v1"
DYNAMIC = "dynamic_agent_client"
SCOPE = "chatgpt.tokens.use.direct"
ROOT = Path.home() / ".config" / "theseus"
_pending = {}
_mutex = threading.Lock()


@contextmanager
def locked():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(ROOT / "account.lock", "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def records():
    return read(ROOT / "accounts.json", {})


def enabled(p):
    return bool(p.get("access_token") and SCOPE in p.get("scopes", []))


def accounts():
    return [
        dict(
            id=k,
            label=p.get("email") or "ChatGPT",
            enabled=enabled(p),
            connected=bool(p.get("access_token")),
        )
        for k, p in records().items()
    ]


def begin(redirect, account=""):
    with locked():
        host = read(ROOT / "host.json")
        if not host:
            host = {"id": uuid.uuid4().urn}
            save(ROOT / "host.json", host)
        saved = records().get(account)
        if account and not saved:
            raise ValueError("找不到该连接")
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    client = saved["client_id"] if saved else DYNAMIC
    params = dict(
        response_type="code",
        redirect_uri=redirect,
        nonce=nonce,
        state=state,
        scope="openid profile email offline_access resource.invoke " + SCOPE,
        resource=RESOURCE,
        client_id=client,
        ext_agent_host_id=host["id"],
        code_challenge_method="S256",
        code_challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .decode()
        .rstrip("="),
    )
    if not saved:
        params["agent_name_hint"] = "Theseus"
    with _mutex:
        now = time.monotonic()
        for key in list(_pending):
            if _pending[key][0] < now:
                del _pending[key]
        if len(_pending) >= 256:
            oldest = min(_pending, key=lambda k: _pending[k][0])
            del _pending[oldest]
        _pending[state] = (now + 600, client, nonce, verifier, redirect)
    return AUTH + "/api/accounts/authorize?" + urlencode(params)


def exchange(**params):
    r = httpx.post(
        AUTH + "/api/accounts/oauth/token", data=dict(resource=RESOURCE, **params), timeout=20
    )
    if not r.is_success:
        raise ValueError("授权失效或无法刷新，请在模型连接中重新登录")
    return r.json()


def verify(identity, client, nonce):
    jwks = jwt.PyJWKClient(AUTH + "/.well-known/jwks.json", timeout=12)
    key = jwks.get_signing_key_from_jwt(identity).key
    claims = jwt.decode(
        identity,
        key,
        algorithms=["RS256"],
        audience=client,
        issuer=AUTH,
        options={"require": ["exp", "sub", "aud", "iss", "nonce"]},
    )
    if not secrets.compare_digest(claims["nonce"], nonce):
        raise ValueError("登录校验失败")
    return claims


def update(p, grant):
    scopes = grant["scope"].split() if "scope" in grant else p.get("scopes", [])
    if not grant.get("access_token") or grant.get("token_type", "").lower() != "bearer":
        raise ValueError("未收到有效授权")
    p.update(
        access_token=grant["access_token"],
        refresh_token=grant.get("refresh_token", p.get("refresh_token")),
        scopes=scopes,
        expires=time.time() + int(grant["expires_in"]),
    )


def finish(query):
    with _mutex:
        pending = _pending.pop(query.get("state"), None)
    if not pending or time.monotonic() > pending[0] or "error" in query or not query.get("code"):
        raise ValueError("授权已过期或取消")
    _, requested, nonce, verifier, redirect = pending
    client = query.get("client_id", requested)
    if not client or client == DYNAMIC or requested not in (DYNAMIC, client):
        raise ValueError("连接信息不一致")
    key = hashlib.sha256(client.encode()).hexdigest()[:16]
    with locked():
        all_profiles = records()
        existing = all_profiles.get(key)
        p = dict(existing) if existing else dict(client_id=client)
        grant = exchange(
            client_id=client,
            grant_type="authorization_code",
            code=query["code"],
            code_verifier=verifier,
            redirect_uri=redirect,
        )
        claims = verify(grant["id_token"], client, nonce)
        if p.get("subject", claims["sub"]) != claims["sub"] or p["client_id"] != client:
            raise ValueError("账号身份不一致")
        p.update(
            subject=claims["sub"],
            email=claims.get("email"),
            id_token=grant["id_token"],
            scopes=[],
            refresh_token=None,
        )
        update(p, grant)
        first = enabled(p) and not p.get("welcomed")
        if first:
            p["welcomed"] = True
        all_profiles[key] = p
        save(ROOT / "accounts.json", all_profiles)
        return "welcome" if first else "ok" if enabled(p) else "denied"


def logout(account):
    with locked():
        profiles = records()
        if account not in profiles:
            raise ValueError("连接不存在")
        p = profiles[account]
        revoked = True
        if p.get("refresh_token"):
            try:
                r = httpx.post(
                    AUTH + "/api/accounts/oauth/revoke",
                    data=dict(
                        token=p["refresh_token"],
                        token_type_hint="refresh_token",
                        client_id=p["client_id"],
                    ),
                    timeout=10,
                )
                revoked = r.status_code == 200
            except httpx.HTTPError:
                revoked = False
        for field in ("access_token", "refresh_token", "id_token", "expires", "scopes"):
            p.pop(field, None)
        save(ROOT / "accounts.json", profiles)
        return revoked


def token(account):
    with locked():
        profiles = records()
        p = profiles.get(account, {})
        if not enabled(p):
            raise ValueError("请先授权 Theseus 使用 ChatGPT 套餐")
        if p["expires"] < time.time() + 90:
            if not p.get("refresh_token"):
                raise ValueError("请重新登录 ChatGPT")
            grant = exchange(
                client_id=p["client_id"],
                grant_type="refresh_token",
                refresh_token=p["refresh_token"],
            )
            update(p, grant)
            save(ROOT / "accounts.json", profiles)
            if not enabled(p):
                raise ValueError("ChatGPT 未授予套餐使用权限")
        return {"Authorization": "Bearer " + p["access_token"]}


def check_status(response):
    if response.status_code == 429:
        raise ValueError("达到 ChatGPT 用量限制，请前往管理用量")
    if not response.is_success:
        raise ValueError(f"ChatGPT 请求失败 ({response.status_code})，请检查账号授权与模型")


def models(account):
    response = httpx.get(RESOURCE + "/models", headers=token(account), timeout=20)
    check_status(response)
    return [
        {"id": m["slug"], "name": m.get("display_name") or m["slug"]}
        for m in response.json()["models"]
        if m.get("visibility") == "list"
    ]


async def consume(lines, timing=None):
    parts = []
    async for line in lines:
        if not line.startswith("data:"):
            continue
        if line[5:].strip() == "[DONE]":
            break
        event = json.loads(line[5:])
        typ = event.get("type")
        if typ == "response.output_text.delta":
            if timing:
                timing.delta(event["delta"])
            parts.append(event["delta"])
        elif typ == "response.completed":
            u = event["response"].get("usage") or {}
            if timing:
                timing.model = event["response"].get("model")
            if not parts:
                raise ValueError("ChatGPT 没有返回文本")
            if "input_tokens" not in u or "output_tokens" not in u:
                return "".join(parts), None
            return "".join(parts), (
                int(u.get("input_tokens") or 0),
                int(u.get("output_tokens") or 0),
                int((u.get("input_tokens_details") or {}).get("cached_tokens") or 0),
            )
        elif typ in ("response.failed", "response.incomplete", "error"):
            err = (event.get("response") or {}).get("error") or event
            if "usage" in str(err.get("code", "")):
                raise ValueError("ChatGPT 套餐用量受限，请前往管理用量")
            raise ValueError("ChatGPT 未完成请求，请检查连接与授权")
    raise ValueError("ChatGPT 响应中断，未收到完成事件")


async def infer(account, model, prompt, timing=None, inference=None, client=None):
    headers = await asyncio.to_thread(token, account)
    body = dict(model=model, input=[dict(role="user", content=prompt)], store=False, stream=True)
    if isinstance(inference, dict):
        if inference.get("temperature") is not None:
            body["temperature"] = inference["temperature"]
        if inference.get("num_predict") is not None:
            body["max_output_tokens"] = inference["num_predict"]

    async def _run(http):
        if timing and hasattr(timing, "reset_clock"):
            timing.reset_clock()
        async with http.stream("POST", RESOURCE + "/responses", headers=headers, json=body) as r:
            check_status(r)
            return await consume(r.aiter_lines(), timing)

    if client is not None:
        return await _run(client)
    async with httpx.AsyncClient(timeout=150) as local:
        return await _run(local)
