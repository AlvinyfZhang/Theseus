"""Local benchmark registry, feedback inbox, immutable releases and recurring runs."""

import asyncio
import fcntl
import hashlib
import io
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import zipfile
from collections import Counter
from contextlib import asynccontextmanager, contextmanager, suppress
from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, FastAPI, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from . import engine
from . import tasks as lib

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)
TaskId = Annotated[str, Field(pattern=lib.ID)]
Name = Annotated[str, Field(min_length=1, max_length=80)]
Body = Annotated[str, Field(max_length=32000)]
JobId = Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Profile(Contract):
    name: Name
    owner: Name
    request: str = Field(default="", max_length=3000)
    source: str = Field(default="", max_length=500)
    revision: str = Field(default="", max_length=200)
    criteria: str = Field(default="", max_length=3000)
    tasks: list[TaskId] = Field(min_length=1, max_length=2000)
    reviewers: list[Name] = Field(default_factory=list, max_length=10)

    @model_validator(mode="after")
    def unique(self):
        if len(set(self.tasks)) != len(self.tasks) or len(set(self.reviewers)) != len(
            self.reviewers
        ):
            raise ValueError("题目或评审人重复")
        if not self.reviewers:
            self.reviewers = [self.owner]
        return self


class Verdict(Contract):
    reviewer: Name
    vote: Literal["approve", "return", "accept", "reject"]
    note: str = Field(min_length=1, max_length=3000)


class Verify(Contract):
    run: JobId | None = None


class Publish(Contract):
    version: str = Field(pattern=r"^v?[0-9]{1,6}(\.[0-9]{1,6}){0,2}(-[a-z0-9-]{1,30})?$")
    notes: str = Field(min_length=1, max_length=2000)


class Schedule(Contract):
    version: str = Field(max_length=64)
    template: JobId
    weekday: int = Field(ge=0, le=6)
    at: str = Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    threshold: float = Field(default=0.8, ge=0, le=1)
    enabled: bool = False
    allow_billing: bool = False


class Signal(Contract):
    """Explicit ingestion fields; user-provided traces are data, never commands."""

    title: Name
    prompt: str = Field(min_length=1, max_length=32000)
    expected: Body = ""
    actual: Body = ""
    category: str = Field(default="线上反馈", min_length=1, max_length=24)
    rule: Literal["exact", "json", "number", "contains", "keywords", "set", "native"] = "exact"
    kind: Literal["good", "bad"] = "bad"
    trace: dict | list | str = Field(default_factory=dict)
    origin: str = Field(default="", max_length=500)
    environment: Body = ""
    notes: Body = ""
    reviewers: list[Name] = Field(default_factory=list, max_length=10)
    priority: Literal["high", "medium", "low"] = "medium"
    quality: int = Field(default=3, ge=1, le=5)
    sample_ok: bool = False
    documents: dict[str, str] = Field(default_factory=dict)
    relevant: list[str] = Field(default_factory=list)
    top_k: int = Field(default=3, ge=1, le=50)

    @model_validator(mode="after")
    def check(self):
        if len(set(self.reviewers)) != len(self.reviewers):
            raise ValueError("评审人不能重复")
        if len(lib.dump(self.model_dump()).encode()) > 2000000:
            raise ValueError("单条反馈上限 2 MB，请精简 Trace")
        return self


class TrialRef(Contract):
    job: JobId
    trial: str = Field(min_length=1, max_length=250)


class Convert(Contract):
    benchmark: str = ""
    task_id: TaskId


def _dir():
    return lib.HOME / "bench"


def _read():
    return lib.read(_dir() / "index.json", {"benches": {}, "inbox": {}})


@contextmanager
def _write():
    base = _dir()
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (base / "mutate.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        db = _read()
        yield db
        lib.save(base / "index.json", db)


def _get(db, key, group="benches"):
    if key not in db[group]:
        raise ValueError("对应记录不存在")
    return db[group][key]


def _release(bench, version):
    for item in bench["releases"]:
        if item["version"] == version:
            return item
    raise ValueError("找不到该发布版本")


def _snapshot(bench, release):
    return _dir() / "library" / bench["id"] / release["version"]


def archived_source(job: str):
    if re.fullmatch("[0-9a-f]{12}", job):
        for bench in _read()["benches"].values():
            for release in bench["releases"]:
                folder = _snapshot(bench, release)
                if release["job"] == job and (folder / "manifest.json").is_file():
                    return folder
    raise ValueError("找不到这次评测")


def _validated(cls, **spec):
    try:
        return cls.model_validate(spec)
    except ValidationError as exc:
        e = exc.errors()[0]
        raise ValueError(f"{'.'.join(map(str, e['loc']))} {e['msg']}") from None


def _event(row, action, **data):
    row.setdefault("history", []).append(dict(action=action, time=time.time(), **data))


def _reset(row):
    row.update(votes={}, status="draft")
    row.pop("resolution", None)


def _judge(row, users, review):
    if not users:
        raise ValueError("请先分派评审人")
    if row["status"] == "conflict":
        if review.vote not in ("accept", "reject") or review.reviewer in users:
            raise ValueError("评审存在分歧，请由另外一位专家仲裁")
        row["resolution"] = review.model_dump()
        row["status"] = "approved" if review.vote == "accept" else "returned"
    else:
        if review.vote not in ("approve", "return") or review.reviewer not in users:
            raise ValueError("请选择已分派的评审人")
        if row["status"] != "pending" or review.reviewer in row["votes"]:
            raise ValueError("此轮评审已经完成")
        row["votes"][review.reviewer] = review.model_dump()
        if len(row["votes"]) == len(users):
            votes = {v["vote"] for v in row["votes"].values()}
            if len(votes) > 1:
                row["status"] = "conflict"
            else:
                row["status"] = "approved" if "approve" in votes else "returned"
    _event(row, "评审", **review.model_dump())


def _draft(bench, profile, action):
    missing = set(profile.tasks) - lib.catalog().keys()
    if missing:
        raise ValueError("任务不存在 " + ", ".join(sorted(missing)))
    _reset(bench)
    bench.update(profile=profile.model_dump(), verification="", modified=time.time())
    _event(bench, action, tasks=profile.tasks)


def _create(db, profile):
    key = uuid.uuid4().hex[:12]
    row = {"id": key, "releases": [], "active": "", "schedule": None, "regressions": []}
    _draft(row, profile, "建立草稿")
    db["benches"][key] = row
    return row


def register_external(
    name: str, tasks: list[str], source: str, revision: str, description: str = ""
) -> str:
    if not tasks:
        raise ValueError("没有可归档的题目")
    ids = []
    with _write() as db:
        for i in range(0, len(tasks), 100):
            suffix = f" · {i // 100 + 1}" if len(tasks) > 100 else ""
            p = _validated(
                Profile,
                name=name[:68] + suffix,
                owner="本机负责人",
                tasks=tasks[i : i + 100],
                source=source[:500],
                revision=revision[:200],
                request=description[:3000],
            )
            ids.append(_create(db, p)["id"])
    return ids[0]


@router.get("/bench")
def benches():
    return sorted(_read()["benches"].values(), key=lambda b: b["modified"], reverse=True)


@router.post("/bench")
def create(profile: Profile):
    with _write() as db:
        return _create(db, profile)


@router.post("/bench/{key}/edit")
def edit(key: str, profile: Profile):
    with _write() as db:
        b = _get(db, key)
        _draft(b, profile, "更新草稿")
        return b


def _verified(b, check_current=False):
    job = b.get("verification", "")
    if not job:
        raise ValueError("请先运行验收")
    root = engine.locate(job)
    run = engine.summary(root)
    case_map = {t["id"]: t for t in run["cases"]}
    wanted = b["profile"]["tasks"]
    if set(wanted) != set(run["tasks"]) or set(case_map) != set(wanted):
        raise ValueError("验收运行和题集不一致")
    if (
        run["status"] != "done"
        or run["count"] != run["total"]
        or run["counts"]["pass"] != run["total"]
        or {t["task"] for t in run["trials"]} != set(wanted)
    ):
        raise ValueError("需先完成整组验收，所有题目均应通过")
    if check_current:
        table = lib.catalog()
        with tempfile.TemporaryDirectory() as tmp:
            from pathlib import Path

            for task in wanted:
                src = root / "dataset" / task
                if src.is_symlink() or any(f.is_symlink() for f in src.rglob("*")):
                    raise ValueError("发现符号链接，请检查验收任务")
                if (
                    task not in table
                    or lib.freeze(table[task], Path(tmp) / task)["version"]
                    != case_map[task]["version"]
                    or lib.digest(src) != case_map[task]["version"]
                ):
                    raise ValueError(f"{task} 已变化，需重新验收")
    return run


@router.post("/bench/{key}/verify")
def verify(key: str, req: Verify):
    with _write() as db:
        b = _get(db, key)
        p = b["profile"]
        if req.run:
            b["verification"] = req.run
            _verified(b, True)
        else:
            b["verification"] = engine.enqueue(
                engine.Request(name="验收 · " + p["name"], tasks=p["tasks"], provider="oracle")
            )
        _reset(b)
        b["status"] = "pending"
        _event(b, "提交验收", job=b["verification"])
        return b


@router.post("/bench/{key}/review")
def review_bench(key: str, v: Verdict):
    with _write() as db:
        b = _get(db, key)
        _verified(b, True)
        _judge(b, b["profile"]["reviewers"], v)
        return b


def _git(root, *args):
    # Independent private history. Do not inherit project hooks, identity or remote config.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(
        GIT_CONFIG_GLOBAL=os.devnull,
        GIT_CONFIG_NOSYSTEM="1",
        GIT_AUTHOR_NAME="Theseus",
        GIT_COMMITTER_NAME="Theseus",
        GIT_AUTHOR_EMAIL="local@theseus.invalid",
        GIT_COMMITTER_EMAIL="local@theseus.invalid",
    )
    try:
        return subprocess.run(
            ["git", "-C", str(root), "-c", "core.hooksPath=/dev/null", *args],
            env=env,
            check=True,
            capture_output=True,
            timeout=90,
            text=True,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError("本机 Git 发布失败，请检查 git 和版本库目录") from exc


@router.post("/bench/{key}/publish")
def publish(key: str, req: Publish):
    with _write() as db:
        b = _get(db, key)
        if b["status"] != "approved":
            raise ValueError("请完成本轮专家验收")
        if any(r["version"] == req.version for r in b["releases"]):
            raise ValueError("版本号已存在，请使用新版本号")
        checked = _verified(b, True)
        source = engine.locate(checked["id"])
        release = dict(
            **req.model_dump(),
            time=time.time(),
            profile=b["profile"],
            job=checked["id"],
            votes=b["votes"],
            resolution=b.get("resolution"),
            verifier=checked["provider"],
            digest={t["id"]: t["version"] for t in checked["cases"]},
        )
        target = _snapshot(b, release)
        root = target.parent
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not (root / ".git").exists():
            _git(root, "init", "--quiet")
        if target.exists():
            raise ValueError("版本目录已存在，请检查版本库")
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            from pathlib import Path

            folder = Path(tmp) / "snapshot"
            shutil.copytree(source / "dataset", folder / "dataset")
            for k, d in release["digest"].items():
                if lib.digest(folder / "dataset" / k) != d:
                    raise ValueError("复制过程中内容已变化，请重新验收")
            manifest = lib.read(source / "manifest.json")
            # A release is a task snapshot, never an account or credential backup.
            allow = (
                "id",
                "created",
                "name",
                "tasks",
                "provider",
                "model",
                "samples",
                "parallel",
                "source",
                "cases",
            )
            lib.save(folder / "manifest.json", {k: v for k, v in manifest.items() if k in allow})
            lib.save(folder / "release.json", release)
            lib.save(folder / "state.json", lib.read(source / "state.json"))
            lib.save(folder / "trials.json", checked["trials"])
            folder.rename(target)
        try:
            _git(root, "add", "--force", "--", req.version)
            _git(
                root,
                "commit",
                "--quiet",
                "--only",
                "-m",
                f"Release {key} {req.version}",
                "--",
                req.version,
            )
        except ValueError:
            with suppress(ValueError):
                _git(root, "reset", "--quiet", "HEAD", "--", req.version)
            shutil.rmtree(target, ignore_errors=True)
            raise
        release["commit"] = _git(root, "rev-parse", "HEAD")
        b["releases"].insert(0, release)
        b.update(active=req.version, status="published", modified=time.time())
        _event(b, "发布", version=req.version, job=checked["id"])
        return b


@router.post("/bench/{key}/activate/{version}")
def activate(key: str, version: str):
    with _write() as db:
        b = _get(db, key)
        _release(b, version)
        b.update(active=version, modified=time.time())
        _event(b, "切换当前版本", version=version)
        return b


@router.get("/bench/{key}/archive/{version}")
def archive(key: str, version: str):
    b = _get(_read(), key)
    release = _release(b, version)
    folder = _snapshot(b, release)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("release.json", lib.dump(release))
        for task, digest in release["digest"].items():
            path = folder / "dataset" / task
            if (
                path.is_symlink()
                or any(f.is_symlink() for f in path.rglob("*"))
                or lib.digest(path) != digest
            ):
                raise ValueError("版本内容摘要不匹配")
            for f in sorted(path.rglob("*")):
                if f.is_file():
                    z.write(f, f.relative_to(folder))
    return _download(out.getvalue(), f"{key}-{version}.zip", "application/zip")


def _download(body, name, media="application/octet-stream"):
    return Response(
        body, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'}
    )


def _next(weekday, at):
    now = datetime.now()
    hour, minute = map(int, at.split(":"))
    when = (now + timedelta(days=(weekday - now.weekday()) % 7)).replace(
        hour=hour, minute=minute, second=0, microsecond=0
    )
    if when <= now:
        when += timedelta(days=7)
    return when.timestamp()


def _regression(b, cfg):
    r = _release(b, cfg.version)
    template = engine.locate(cfg.template)
    base = lib.read(template / "manifest.json")
    if base["provider"] == "submit":
        raise ValueError("导入答案不可作为周期性回归模板")
    if (
        base["provider"] not in ("oracle", "nop", "classifier")
        or base.get("runtime_info", {}).get("backend", "docker") != "docker"
    ) and not cfg.allow_billing:
        raise ValueError("调用模型前请确认自动回归的套餐或 API 使用")
    # Keep the precise agent configuration, but replace tasks and source with the release.
    fields = {k: v for k, v in base.items() if k in engine.Request.model_fields}
    for k in (
        "name",
        "source",
        "tasks",
        "answers",
        "group",
        "branch",
        "group_id",
        "batch_id",
        "comparison_id",
    ):
        fields.pop(k, None)
    return _validated(
        engine.Request,
        **fields,
        source=r["job"],
        tasks=r["profile"]["tasks"],
        name=f"{r['profile']['name'][:50]} · {cfg.version} · 回归"[:90],
    )


@router.post("/bench/{key}/schedule")
def schedule(key: str, cfg: Schedule):
    with _write() as db:
        b = _get(db, key)
        if cfg.enabled:
            _regression(b, cfg)
        b["schedule"] = dict(**cfg.model_dump(), next=_next(cfg.weekday, cfg.at), error="")
        _event(b, "定时回归已启用" if cfg.enabled else "定时回归已停用", version=cfg.version)
        return b


def _run(b, cfg, automatic):
    job = engine.enqueue(_regression(b, cfg))
    b["regressions"].insert(
        0,
        dict(
            job=job,
            version=cfg.version,
            time=time.time(),
            threshold=cfg.threshold,
            automatic=automatic,
        ),
    )
    return {"id": job}


@router.post("/bench/{key}/regress")
def regress(key: str, cfg: Schedule):
    with _write() as db:
        return _run(_get(db, key), cfg, False)


def tick():
    if not any(
        (r := b["schedule"]) and r["enabled"] and r["next"] <= time.time()
        for b in _read()["benches"].values()
    ):
        return
    with _write() as db:
        for b in db["benches"].values():
            r = b["schedule"]
            if not r or not r["enabled"] or r["next"] > time.time():
                continue
            cfg = Schedule.model_validate({k: r[k] for k in Schedule.model_fields})
            r.update(next=_next(cfg.weekday, cfg.at), error="")
            try:
                _run(b, cfg, True)
            except Exception as exc:
                r["error"] = (
                    str(exc)[:300]
                    if isinstance(exc, ValueError)
                    else "回归任务启动失败，请检查运行环境"
                )
                _event(b, "未能启动周期回归", note=r["error"])


async def _poll():
    while True:
        try:
            await asyncio.to_thread(tick)
        except Exception:
            logger.exception("Benchmark schedule tick failed")
        await asyncio.sleep(20)


@asynccontextmanager
async def scheduler_lifespan(app: FastAPI):
    thread = asyncio.create_task(_poll())
    try:
        yield
    finally:
        thread.cancel()
        with suppress(asyncio.CancelledError):
            await thread


def _add(db, item, **context):
    key = hashlib.sha256(
        lib.dump(
            [
                item.prompt,
                item.actual,
                item.expected,
                item.documents,
                item.rule,
                context.get("native_id") or "",
            ]
        ).encode()
    ).hexdigest()[:16]
    for entry in db["inbox"].values():
        if entry["hash"] == key:
            entry["duplicates"] += 1
            _event(entry, "重复反馈", origin=item.origin)
            return entry
    ticket = dict(
        id=uuid.uuid4().hex[:12],
        hash=key,
        duplicates=0,
        item=item.model_dump(),
        created=time.time(),
        task="",
        **context,
    )
    _reset(ticket)
    if item.reviewers:
        ticket["status"] = "pending"
    _event(ticket, "接收反馈", origin=item.origin)
    db["inbox"][ticket["id"]] = ticket
    return ticket


def extract_trace(record):
    """Project ATIF or role/content messages into reviewable fields without executing tools."""
    raw = record.get("trace") or record
    steps = raw.get("steps") or raw.get("messages") if isinstance(raw, dict) else raw
    if not isinstance(steps, list):
        return record
    known = {k: v for k, v in record.items() if k in Signal.model_fields}
    known["trace"] = raw
    questions, answers = [], []
    for step in steps:
        if not isinstance(step, dict):
            continue
        role = step.get("source") or step.get("role")
        content = step.get("message") or step.get("content")
        if isinstance(content, list):
            content = "\n".join(
                str(part.get("text", "")) for part in content if isinstance(part, dict)
            )
        if not isinstance(content, str):
            continue
        if role == "user":
            questions.append(content)
        if role in ("agent", "assistant"):
            answers.append(content)
    if questions:
        known.setdefault("prompt", "\n".join(questions)[:32000])
        known.setdefault("title", questions[0][:70])
    if answers:
        known.setdefault("actual", answers[-1][:32000])
    if isinstance(raw, dict) and raw.get("session_id"):
        known.setdefault("origin", str(raw["session_id"])[:500])
    if known.get("expected") and "kind" not in known:
        known["kind"] = (
            "good"
            if lib.matches(known.get("actual"), known["expected"], known.get("rule", "exact"))
            else "bad"
        )
    return known


def trace_summary(ticket):
    raw = ticket["item"]["trace"]
    events = raw.get("steps") or raw.get("messages") if isinstance(raw, dict) else raw
    events = events if isinstance(events, list) else []
    calls = Counter()
    failed = []
    taxonomy = Counter()
    prev_sig = None
    consecutive_repeats = 0
    for i, s in enumerate(events, 1):
        if not isinstance(s, dict):
            continue
        step_sigs = []
        for t in s.get("tool_calls") or []:
            if isinstance(t, dict):
                fn = str(t.get("function_name") or str(t.get("function") or "工具")[:80])
                calls[fn] += 1
                step_sigs.append(
                    (
                        fn,
                        json.dumps(t.get("arguments", ""), sort_keys=True, ensure_ascii=False)[
                            :160
                        ],
                    )
                )
        if step_sigs:
            sig = tuple(step_sigs)
            if sig == prev_sig:
                consecutive_repeats += 1
                taxonomy["loop_repeat"] += 1
            prev_sig = sig
        msg = s.get("message") or s.get("content") or ""
        if (
            (s.get("source") or s.get("role")) in ("agent", "assistant")
            and not str(msg).strip()
            and not step_sigs
        ):
            taxonomy["empty_reply"] += 1
        observation = s.get("observation")
        err = s.get("error")
        out_str = json.dumps(observation or err or "", ensure_ascii=False)
        if err or re.search(
            r"Exit [1-9][0-9]*\b|timed out|Traceback \(most recent|Exception:|"
            r"is_error[\"']?\s*:\s*true|OOMKilled|SIGKILL",
            out_str,
            re.I,
        ):
            failed.append(i)
            if re.search(r"timed out|timeout", out_str, re.I):
                taxonomy["timeout"] += 1
            elif re.search(r"Invalid format|JSONDecodeError|parse error", out_str, re.I):
                taxonomy["format_error"] += 1
            else:
                taxonomy["tool_error"] += 1
    return dict(
        turns=len(events),
        calls=sum(calls.values()),
        failures=failed,
        repeats=consecutive_repeats,
        tools=dict(calls),
        taxonomy=dict(taxonomy),
    )


def _from_record(record):
    if not isinstance(record, dict):
        raise ValueError("反馈应当是 JSON 对象")
    if "trial" not in record or "task" not in record:
        return _validated(Signal, **extract_trace(record)), {}
    task = record["task"]
    t = record["trial"]
    if not isinstance(task, dict) or not isinstance(t, dict):
        raise ValueError("导入的任务和试验格式有误")
    check = t.get("check") if isinstance(t.get("check"), dict) else {}
    trace = t.get("trace") or {}
    review = record.get("review") or {}
    actual = check.get("actual") or ""
    if not actual and isinstance(trace, dict) and isinstance(trace.get("steps"), list):
        actual = next(
            (
                str(s["message"])
                for s in reversed(trace["steps"])
                if isinstance(s, dict) and s.get("source") == "agent" and "message" in s
            ),
            "",
        )
    spec = {
        k: v
        for k, v in task.items()
        if k
        in ("prompt", "title", "expected", "rule", "category", "documents", "relevant", "top_k")
    }
    msg = review.get("note", "") if isinstance(review, dict) else ""
    sample = _validated(
        Signal,
        **spec,
        actual=str(actual)[:32000],
        kind="good" if t.get("status") == "pass" else "bad",
        trace=trace,
        origin=str(record.get("run", "")) + " / " + str(t.get("id", "")),
        notes=msg,
        environment="任务摘要 " + str(task.get("version", "")),
    )
    return sample, dict(native_id=task.get("id", "") if sample.rule == "native" else "")


@router.get("/feedback")
def inbox():
    return [
        dict(r, diagnostics=trace_summary(r))
        for r in sorted(_read()["inbox"].values(), key=lambda r: r["created"], reverse=True)
    ]


@router.post("/feedback")
def ingest(item: Signal):
    with _write() as db:
        return _add(db, item)


@router.post("/feedback/import")
def ingest_records(records: list[dict]):
    if not 1 <= len(records) <= 100:
        raise ValueError("每批可导入 1 到 100 条反馈")
    with _write() as db:
        entries = []
        for row in records:
            item, context = _from_record(row)
            entries.append(_add(db, item, **context)["id"])
        return {"ids": entries}


@router.post("/feedback/from-trial")
def collect(ref: TrialRef):
    job = engine.summary(engine.locate(ref.job), True)
    trial = next((t for t in job["trials"] if t["id"] == ref.trial), None)
    if not trial:
        raise ValueError("没有该次试验")
    case = next(c for c in job["cases"] if c["id"] == trial["task"])
    record = dict(
        task=case,
        trial=dict(**trial, **engine.trial_detail(ref.job, ref.trial)),
        run=ref.job,
        review=job["reviews"].get(ref.trial),
    )
    item, context = _from_record(record)
    if trial.get("error"):
        item.notes = (item.notes + "\n" + trial["error"])[:32000]
        item.priority = "high"
    item.environment += f"\nHarbor {job.get('harbor', '')} · {job.get('image', '')}\n{job['provider']} {job['model']}"
    with _write() as db:
        ticket = _add(db, item, job=ref.job, trial=ref.trial, **context)
        if not ticket.get("job"):
            ticket.update(job=ref.job, trial=ref.trial)
        return ticket


@router.post("/feedback/{key}/reproduce")
def reproduce(key: str):
    """Regrade observed output against the proposed contract without running trace commands."""
    with _write() as db:
        row = _get(db, key, "inbox")
        s = row["item"]
        if s["rule"] == "native":
            raise ValueError("请从原始试验进入沙箱回放，原生任务需要原环境")
        candidate = _case(s, "candidate-" + key)
        spec = engine.Request(
            name="反馈复现 · " + s["title"][:65],
            tasks=[candidate.id],
            provider="submit",
            answers={candidate.id: s["actual"]},
            runtime="debug",
            parallel=1,
        )
        job = engine.enqueue(
            spec, candidates={candidate.id: dict(candidate.model_dump(), source="feedback")}
        )
        row["reproduction"] = job
        _event(row, "生成候选题并复验原始输出", job=job)
        return dict(id=job)


@router.post("/feedback/{key}/edit")
def edit_feedback(key: str, item: Signal):
    with _write() as db:
        row = _get(db, key, "inbox")
        if row["task"]:
            raise ValueError("已转为题目，请在任务库修改新版")
        if item.rule == "native" and not row.get("native_id"):
            raise ValueError("原生任务需从已知试验中导入")
        _reset(row)
        row["item"] = item.model_dump()
        row["hash"] = hashlib.sha256(
            lib.dump(
                [
                    item.prompt,
                    item.actual,
                    item.expected,
                    item.documents,
                    item.rule,
                    row.get("native_id") or "",
                ]
            ).encode()
        ).hexdigest()[:16]
        if item.reviewers:
            row["status"] = "pending"
        _event(row, "更新标注与分派", reviewers=item.reviewers)
        return row


def _case(item, task_id):
    fields = {k: v for k, v in item.items() if k in lib.Case.model_fields}
    return _validated(lib.Case, id=task_id, **fields)


@router.post("/feedback/{key}/review")
def review_signal(key: str, v: Verdict):
    with _write() as db:
        row = _get(db, key, "inbox")
        s = row["item"]
        if v.vote in ("approve", "accept") and s["rule"] != "native":
            _case(s, "review-" + key)
        _judge(row, s["reviewers"], v)
        return row


@router.post("/feedback/{key}/convert")
def convert(key: str, req: Convert):
    with _write() as db:
        row = _get(db, key, "inbox")
        if row["status"] != "approved" or row["task"]:
            raise ValueError("请先完成评审，已转题的样本只可转一次")
        b = _get(db, req.benchmark) if req.benchmark else None
        if b and len(b["profile"]["tasks"]) >= 2000 and req.task_id not in b["profile"]["tasks"]:
            raise ValueError("题集已满，请选择其他题集")
        s = row["item"]
        if s["rule"] == "native":
            current = lib.catalog().get(req.task_id)
            if req.task_id != row.get("native_id") or not current or current["rule"] != "native":
                raise ValueError("请先将该原生任务包导入任务库")
        else:
            lib.import_cases([_case(s, req.task_id)])
        if b and req.task_id not in b["profile"]["tasks"]:
            profile = Profile.model_validate(b["profile"])
            profile.tasks.append(req.task_id)
            _draft(b, profile, "从反馈加入任务")
        row.update(task=req.task_id, benchmark=req.benchmark)
        _event(row, "已入库", task=req.task_id)
        return row


def _training(fmt, minimum, category, decontaminate=False):
    seen = set()
    secret_re = re.compile(
        r"(?i)(bearer\s+\S{10,}|sk-[\w-]{12,}|ghp_\w+|github_pat_\w+|"
        r"AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9A-Za-z-]{10,}|"
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,})"
    )
    for row in sorted(inbox(), key=lambda r: -r["item"]["quality"]):
        s = row["item"]
        if (
            row["status"] != "approved"
            or not s["sample_ok"]
            or s["quality"] < minimum
            or (category and category != s["category"])
            or s["rule"] == "native"
            or not s["expected"]
            or (decontaminate and row.get("task"))
        ):
            continue
        prompt = s["prompt"]
        if s.get("documents") and fmt in ("sft", "dpo"):
            from .evidence import evidence_prompt

            prompt = evidence_prompt(_case(s, "train-" + row["id"]))
        chosen = s["expected"]
        if fmt == "dpo":
            if s["kind"] != "bad" or not s["actual"] or lib.matches(s["actual"], chosen, s["rule"]):
                continue
            record = dict(prompt=prompt, chosen=chosen, rejected=s["actual"])
        elif fmt == "sft":
            record = dict(
                messages=[
                    {"role": "user", "content": prompt},
                    {"role": "assistant", "content": chosen},
                ]
            )
        else:
            record = _case(s, row.get("task") or "sample-" + row["id"]).model_dump()
        text = lib.dump(record)
        if secret_re.search(text):
            continue
        signature = " ".join(prompt.split()).casefold()
        if signature not in seen:
            seen.add(signature)
            yield record


@router.get("/feedback/export/{fmt}")
def training(
    fmt: Literal["sft", "dpo", "tasks"],
    minimum: int = 4,
    category: str = "",
    decontaminate: bool = False,
):
    rows = list(_training(fmt, minimum, category, decontaminate=decontaminate))
    if not rows:
        raise ValueError("无符合授权、评审、质量与去重条件的样本")
    return _download(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), f"theseus-{fmt}.jsonl"
    )
