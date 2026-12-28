"""Personal sandbox recovery, browser state, native document rendering and OCR."""

import base64
import json
import re
import shutil
import subprocess
import time
import zipfile
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter
from fastapi.responses import FileResponse
from pydantic import Field

from . import bench, engine, tasks
from .extension import EXT, PY, Contract, job_path, new_job
from .importers_verifier import text_score
from .tasks import ROOT, read, save

router = APIRouter(prefix="/api/restore")
VM = "theseus-verify"


def cmd(args, *, timeout=100, body=None, cwd=ROOT):
    try:
        p = subprocess.run(
            args, cwd=cwd, input=body, text=True, capture_output=True, timeout=timeout, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ValueError("依赖不可用或超时，请检查 " + Path(args[0]).name) from e
    if p.returncode:
        raise ValueError(p.stderr.strip()[-350:] or "外部工具返回错误")
    return p.stdout


def history(key):
    return sorted(
        [d for p in (tasks.HOME / key).glob("*/record.json") if (d := read(p))],
        key=lambda r: r.get("updated", 0),
        reverse=True,
    )


class Action(Contract):
    action: Literal["fill", "click", "press", "assert", "wait"]
    selector: str = Field(default="", max_length=500)
    value: str = Field(default="", max_length=3000)


class Browser(Contract):
    url: str = Field(default="", max_length=2000)
    actions: list[Action] = Field(default_factory=list, max_length=100)
    previous: str = ""
    trusted: bool = False


@router.get("/browser")
def browser_list():
    return history("browsers")


@router.post("/browser")
def browser(data: Browser):
    if not data.trusted:
        raise ValueError("请先审核页面和操作序列")
    prior = job_path("browsers", data.previous) if data.previous else None
    url = read(prior / "record.json", {}).get("url", "") if prior else data.url
    address = urlsplit(url)
    if (
        address.username
        or address.password
        or not address.hostname
        or address.scheme not in ["http", "https"]
    ):
        raise ValueError("需要有效的网址，不允许在网址中包含账户凭据")
    allowed = read(tasks.HOME / "browser-origins.json", [])
    if (
        address.hostname not in ("localhost", "127.0.0.1", "::1")
        and f"{address.scheme}://{address.netloc}" not in allowed
    ):
        raise ValueError("非本机测试地址请先登记在 browser-origins.json")
    folder = new_job("browsers")
    try:
        spec = dict(
            url=url,
            dir=str(folder),
            restore=str(prior) if prior else None,
            actions=[a.model_dump() for a in data.actions],
        )
        result = json.loads(
            cmd(["node", "tools/browser_state.cjs"], body=json.dumps(spec), timeout=180)
        )
        row = dict(
            id=folder.name,
            **result,
            updated=time.time(),
            previous=data.previous,
            count=len(data.actions),
        )
        save(folder / "record.json", row)
        save(folder / "actions.json", spec["actions"])
        return row
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        raise


@router.get("/browser/{key}/image")
def preview(key: str):
    f = job_path("browsers", key) / "page.png"
    if not f.is_file():
        raise ValueError("找不到页面快照")
    return FileResponse(f)


class Process(Contract):
    name: str = Field(default="Python 会话", max_length=90)
    script: str = Field(default="", max_length=20000)
    point: str = Field(default="", pattern=r"^(snap-\d+)?$")
    command: str = Field(default="", max_length=8000)
    op: Literal["create", "status", "snapshot", "restore", "stop", "exec"]
    key: str = ""
    trusted: bool = False


@router.get("/process")
def processes():
    return history("capsules")


@router.post("/process")
def process(data: Process):
    if not (Path.home() / ".colima" / VM / "docker.sock").is_socket():
        if not (Path.home() / ".colima" / VM / "colima.yaml").is_file():
            raise ValueError("请先在 Theseus 目录运行 tools/start-checkpoint.sh")
        cmd(
            [
                "colima",
                "start",
                VM,
                "--activate=false",
                "--ssh-config=false",
                "--save-config=false",
            ],
            timeout=240,
        )
    if data.op in ("exec", "create") and not data.trusted:
        raise ValueError("需要确认沙箱内执行")
    if data.op == "create":
        if not data.script:
            raise ValueError("请输入 Python 程序")
        folder = new_job("capsules")
        row = dict(id=folder.name, name=data.name, created=time.time())
    else:
        folder = job_path("capsules", data.key)
        row = read(folder / "record.json")
        if not row:
            raise ValueError("未找到此沙箱")
    spec = dict(
        id=folder.name, op=data.op, script=data.script, command=data.command, point=data.point
    )
    raw = base64.urlsafe_b64encode(json.dumps(spec, ensure_ascii=False).encode()).decode()
    # The guest accepts a single non-shell data argument and fixed program via stdin.
    out = cmd(
        ["colima", "ssh", "-p", VM, "--", "sudo", "python3", "-", raw],
        body=(ROOT / "tools/capsule_guest.py").read_text(),
        timeout=180,
    )
    reply = json.loads(out.strip().splitlines()[-1])
    if reply.get("error"):
        raise ValueError(reply["error"])
    row.update(updated=time.time(), **reply)
    save(folder / "record.json", row)
    return row


class Recreate(Contract):
    provider: Literal["codex-stream", "ollama", "compatible", "claude", "switch-codex"] = "ollama"
    runtime: str = Field(default="debug", pattern=tasks.ID)
    model: str = Field(default="", max_length=100)
    trusted: bool = False
    automatic: bool = True
    browser_id: str = ""
    extra: str = Field(default="", max_length=2000)


@router.post("/trace/{key}")
def recreate(key: str, data: Recreate):
    if not data.trusted:
        raise ValueError("请确认允许将重建任务发送给 Agent")
    row = bench._get(bench._read(), key, "inbox")
    item = row["item"]
    trace = item.get("trace") or {}
    steps = (trace.get("steps") or trace.get("messages")) if isinstance(trace, dict) else trace
    dialogue = []
    if data.automatic and isinstance(steps, list):
        for s in steps:
            if isinstance(s, dict) and (s.get("source") or s.get("role")) == "user":
                value = s.get("message") or s.get("content")
                if isinstance(value, str) and value.strip():
                    dialogue.append(value[:4000])
    params = dict(
        name="Agent 复现 · " + item["title"][:60],
        provider=data.provider,
        model=data.model,
        parallel=1,
        runtime=data.runtime,
        instruction=data.extra,
    )
    table = None
    if item["rule"] == "native":
        if not row.get("job"):
            raise ValueError("原生任务必须关联原始任务包")
        params.update(tasks=[row["native_id"]], source=row["job"])
    else:
        if dialogue:
            item = dict(item, prompt=dialogue[0])
        k = "replay-" + key
        spec = bench._case(item, k)
        table = {k: dict(**spec.model_dump(), source="feedback", turns=dialogue[1:])}
        params.update(tasks=[k])
    if data.browser_id:
        snap = job_path("browsers", data.browser_id)
        if not (snap / "record.json").is_file():
            raise ValueError("缺少浏览器快照")
        params["browser_id"] = data.browser_id
    run = engine.enqueue(engine.Request(**params), candidates=table)
    with bench._write() as db:
        saved = bench._get(db, key, "inbox")
        saved["reproduction"] = run
        bench._event(saved, "Agent 复现", job=run, turns=len(dialogue))
    return dict(id=run)


class Image(Contract):
    data: str = Field(min_length=8, max_length=18000000)
    expected: str = Field(default="", max_length=30000)


@router.post("/ocr")
def ocr(body: Image):
    blob = base64.b64decode(body.data, validate=True)
    if not blob.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
        raise ValueError("请上传 PNG 或 JPEG")
    folder = new_job("ocr")
    src = folder / "source"
    src.write_bytes(blob)
    rows = json.loads(cmd([str(EXT / "ocr"), str(src)]))
    text = "\n".join(r["text"] for r in rows)
    out = dict(
        id=folder.name,
        updated=time.time(),
        blocks=rows,
        text=text,
        expected=body.expected,
        score=text_score(body.expected, text) if body.expected else None,
    )
    save(folder / "record.json", out)
    return out


@router.get("/ocr")
def ocr_history():
    return history("ocr")[:30]


class NativeDeck(Contract):
    data: str = Field(max_length=60_000_000)
    engine: Literal["libreoffice", "keynote", "animation"] = "libreoffice"
    page: int = Field(default=1, ge=1, le=1000)
    keywords: list[str] = Field(default_factory=list, max_length=100)
    trusted: bool = False


def office_path():
    locations = [
        shutil.which("soffice"),
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        Path.home()
        / ".cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/soffice",
    ]
    for p in locations:
        if p and Path(p).is_file():
            return str(p)
    raise ValueError("请安装 LibreOffice 或选择 Keynote")


@router.post("/presentation")
def presentation(body: NativeDeck):
    if not body.trusted:
        raise ValueError("仅接受已审核的演示文稿")
    folder = new_job("presentations")
    original = folder / "input.pptx"
    original.write_bytes(base64.b64decode(body.data, validate=True))
    try:
        with zipfile.ZipFile(original) as archive:
            files = archive.infolist()
            if (
                len(files) > 6000
                or sum(f.file_size for f in files) > 160_000_000
                or "ppt/presentation.xml" not in archive.namelist()
            ):
                raise ValueError("文件大小或 PPTX 结构不支持")
            for f in files:
                if "embeddings/" in f.filename and f.filename.lower().endswith(".xlsx"):
                    import io

                    with zipfile.ZipFile(io.BytesIO(archive.read(f))) as table:
                        if sum(part.file_size for part in table.infolist()) > 50000000 or any(
                            re.search("vbaProject|activex|embeddings/|externalLinks/", obj, re.I)
                            for obj in table.namelist()
                        ):
                            raise ValueError("嵌入表格含活动内容或过大")
                if f.flag_bits & 1 or re.search(
                    r"(?:vbaproject|activex|embeddings/(?![^/]+[.]xlsx$))", f.filename, re.I
                ):
                    raise ValueError("不接收加密、ActiveX、宏或嵌入对象")
        pdf = folder / "input.pdf"
        video = folder / "playback.m4v"
        if body.engine == "libreoffice":
            cmd(
                [
                    office_path(),
                    "-env:UserInstallation=" + (folder / "profile").as_uri(),
                    "--headless",
                    "--norestore",
                    "--nodefault",
                    "--convert-to",
                    "pdf:impress_pdf_Export",
                    "--outdir",
                    str(folder),
                    str(original),
                ],
                timeout=150,
            )
        else:
            dest = video if body.engine == "animation" else pdf
            cmd(
                [
                    "osascript",
                    str(ROOT / "tools/keynote.applescript"),
                    str(original),
                    str(dest),
                    body.engine,
                ],
                timeout=440,
            )
        meta = dict(
            id=folder.name,
            engine=body.engine,
            updated=time.time(),
            page=body.page,
            keywords=body.keywords,
        )
        if body.engine == "animation":
            if not video.is_file() or not video.stat().st_size:
                raise ValueError("Keynote 未导出视频，请检查权限或文件兼容性")
        else:
            if not pdf.exists():
                raise ValueError("未产生 PDF，请检查源文件")
            info = json.loads(
                cmd([str(PY), str(ROOT / "tools/render_pdf.py"), str(pdf), str(body.page)])
            )
            meta.update(**info, missing=[kw for kw in body.keywords if kw not in info["text"]])
            # Preserve a native image as additional independent evidence for the visual judge.
            from .importers_slides import reviews

            target = reviews() / folder.name
            target.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(pdf.with_suffix(".png"), target / "render.png")
            save(
                target / "result.json",
                dict(
                    uid=folder.name,
                    created=time.time(),
                    kind="native",
                    page=body.page,
                    pages=info["pages"],
                    keywords=body.keywords,
                    missing=meta["missing"],
                    warnings=["原生导出页。仅执行了文本核对，几何项请使用视觉复核。"],
                    elements=None,
                    images=[],
                    overflow=[],
                    outside=[],
                    small=[],
                    overlaps=[],
                    hierarchy=None,
                ),
            )
        save(folder / "record.json", meta)
        return meta
    except zipfile.BadZipFile as exc:
        raise ValueError("无效的演示文稿") from exc
    finally:
        original.unlink(missing_ok=True)
        shutil.rmtree(folder / "profile", ignore_errors=True)


@router.get("/presentation")
def all_decks():
    return history("presentations")


@router.get("/presentation/{key}/{kind}")
def asset(key: str, kind: Literal["pdf", "png", "m4v"]):
    p = job_path("presentations", key) / ("playback.m4v" if kind == "m4v" else "input." + kind)
    if not p.is_file():
        raise ValueError("文件不存在")
    return FileResponse(p, media_type="video/mp4" if kind == "m4v" else None)
