import csv
import io
import json
import subprocess
import threading
import zipfile
from pathlib import Path
from typing import Literal

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import (
    analysis_api,
    bench,
    engine,
    extension,
    harbor_bridge,
    importers,
    lab,
    measurement,
    plan,
    quality,
    restore,
    runtime,
    studio,
    training,
    upstream,
    verification,
)
from .tasks import ROOT, Case, catalog, digest, file_lock, import_cases, read, save

app = FastAPI(
    lifespan=quality.lifespan,
    title="Theseus",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
mutex = threading.Lock()


@app.middleware("http")
async def loopback(request: Request, call_next):
    host = request.headers.get("host", "")
    port = request.scope["server"][1]
    expected = {f"{name}:{port}" for name in ("127.0.0.1", "localhost")}
    if port == 80:
        expected |= {"127.0.0.1", "localhost"}
    if host not in expected:
        return Response(status_code=403)
    if request.method != "GET" and (
        request.headers.get("x-theseus") != "1"
        or request.headers.get("origin", f"http://{host}") != f"http://{host}"
    ):
        return Response(status_code=403)
    if (
        request.url.path.startswith("/api/")
        and request.headers.get("sec-fetch-site") == "cross-site"
    ):
        return Response(status_code=403)
    res = await call_next(request)
    res.headers.update(
        {
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
            "Cache-Control": "no-store",
        }
    )
    return res


@app.exception_handler(ValueError)
def bad(request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=400)


@app.exception_handler(httpx.HTTPError)
def network(request, exc):
    return JSONResponse({"detail": "连接供应商失败，请检查网络或稍后重试"}, status_code=502)


@app.get("/api/upstream")
def upstream_info():
    return upstream.status()


@app.post("/api/upstream/check")
def upstream_update(wait: bool = False):
    return upstream.check() if wait else upstream.check_async()


@app.get("/api/status")
def status(force: bool = False):
    return runtime.health(force=force)


@app.post("/api/prepare")
def prepare():
    runtime.prepare()
    return status()


@app.post("/api/open-switch")
def open_switch():
    if not Path("/Applications/CC Switch.app").exists():
        raise ValueError("未找到 CC Switch")
    subprocess.run(["open", "-a", "CC Switch"], check=True)
    return {"ok": True}


@app.get("/api/accounts")
def accounts():
    return plan.accounts()


@app.get("/api/models/{account}")
def models(account: str):
    return plan.models(account)


@app.post("/api/login")
def begin(request: Request, account: str = ""):
    redirect = "http://127.0.0.1:" + str(request.scope["server"][1]) + "/auth/callback"
    return {"url": plan.begin(redirect, account)}


@app.get("/auth/callback")
def callback(request: Request):
    try:
        result = plan.finish(request.query_params)
    except Exception:
        result = "failed"
    return RedirectResponse("/#settings/" + result, 303)


@app.post("/api/logout/{account}")
def logout(account: str):
    if any(j["status"] in engine.ACTIVE and j["provider"] == "chatgpt" for j in engine.history()):
        raise ValueError("请先停止正在运行的 ChatGPT 评测")
    return {"revoked": plan.logout(account)}


@app.get("/api/tasks")
def cases():
    return list(catalog().values())


@app.post("/api/tasks")
def add(items: list[Case], edit: bool = False):
    with mutex:
        import_cases(items, edit)
        return cases()


@app.get("/api/runs")
def jobs():
    return engine.history()


@app.post("/api/runs")
def enqueue(spec: engine.Request):
    return {"id": engine.enqueue(spec)}


@app.get("/api/runs/{job}")
def job_detail(job: str):
    return engine.summary(engine.locate(job), True)


@app.post("/api/runs/{job}/stop")
def stop(job: str):
    folder = engine.locate(job)
    if engine.summary(folder)["status"] in engine.ACTIVE:
        (folder / "stop").touch()
    return {"ok": True}


@app.get("/api/runs/{job}/trials/{trial}")
def detail(job: str, trial: str):
    payload = engine.trial_detail(job, trial)
    folder = engine.locate(job)
    spec = read(folder / "manifest.json", {}) or {}
    tpath = folder / "jobs" / folder.name / trial
    raw = read(tpath / "result.json", {}) or {}
    tinfo = engine.trial_data(tpath, raw)
    case = next((c for c in spec.get("cases", []) if c["id"] == tinfo["task"]), None)
    obs = measurement.measurement(tpath, tinfo, case, spec) if case else None
    if obs is not None:
        verdict = (read(folder / "reviews.json", {}) or {}).get(trial, {}).get("grounding")
        if verdict in ("supported", "unsupported"):
            obs["values"]["unsupported"] = 100 * int(verdict == "unsupported")
    payload["observation"] = obs
    return payload


class Review(BaseModel):
    grounding: Literal["unknown", "supported", "unsupported"] = "unknown"
    label: Literal["正例", "答案错误", "格式错误", "环境问题", "题目问题", "评分问题", "其他"]
    note: str = Field(max_length=3000, default="")
    resolved: bool = False


@app.post("/api/runs/{job}/trials/{trial}/review")
def review(job: str, trial: str, item: Review):
    folder = engine.locate(job)
    if not any(t["id"] == trial for t in engine.trials(folder)):
        raise ValueError("无此试验")
    with mutex, file_lock("reviews.lock"):
        data = read(folder / "reviews.json", {})
        data[trial] = item.model_dump()
        save(folder / "reviews.json", data)
    return data[trial]


def safe_cell(value):
    return (
        "'" + value
        if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@", "|"))
        else value
    )


@app.get("/api/runs/{job}/dataset.zip")
def dataset(job: str):
    folder = engine.locate(job)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for task in read(folder / "manifest.json")["cases"]:
            source = folder / "dataset" / task["id"]
            files = sorted(source.rglob("*"))
            if any(p.is_symlink() for p in files) or digest(source) != task["version"]:
                raise ValueError("快照已变更，无法导出")
            for path in files:
                if path.is_file():
                    archive.write(path, path.relative_to(folder / "dataset"))
    return Response(
        buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="theseus-tasks-{job}.zip"'},
    )


@app.get("/api/runs/{job}/export/{kind}")
def export(job: str, kind: Literal["json", "csv", "jsonl"]):
    row = engine.summary(engine.locate(job), True)
    row.pop("path")
    row.pop("log")
    for t in row["trials"]:
        t.update(engine.trial_detail(job, t["id"]))
    if kind == "json":
        data = json.dumps(row, ensure_ascii=False, indent=2)
    elif kind == "jsonl":
        table = {t["id"]: t for t in row["cases"]}
        data = "".join(
            json.dumps(
                dict(run=job, task=table[t["task"]], trial=t, review=row["reviews"].get(t["id"])),
                ensure_ascii=False,
            )
            + "\n"
            for t in row["trials"]
            if t["status"] != "pass"
        )
    else:
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "run",
                "agent",
                "model",
                "trial",
                "task",
                "status",
                "reward",
                "seconds",
                "input_tokens",
                "cached_tokens",
                "output_tokens",
                "error",
                "label",
                "note",
                "resolved",
                "grounding",
            ]
        )
        for t in row["trials"]:
            review = row["reviews"].get(t["id"], {})
            writer.writerow(
                [
                    safe_cell(v)
                    for v in [
                        job,
                        row["provider"],
                        row["model"],
                        t["id"],
                        t["task"],
                        t["status"],
                        t["score"],
                        t["seconds"],
                        t["input"],
                        t["cache"],
                        t["output"],
                        t["error"],
                        review.get("label"),
                        review.get("note"),
                        review.get("resolved"),
                        review.get("grounding"),
                    ]
                ]
            )
        data = "\ufeff" + buf.getvalue()
    return Response(
        data,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="theseus-{job}.{kind}"'},
    )


app.include_router(analysis_api.router)
app.include_router(harbor_bridge.router)
app.include_router(bench.router)
for module in (studio, restore, extension, training):
    app.include_router(module.router)
app.include_router(verification.router)
app.include_router(lab.router)
app.include_router(quality.router)
app.include_router(importers.router)
app.mount("/", StaticFiles(directory=ROOT / "web/dist", html=True, check_dir=False), name="app")
