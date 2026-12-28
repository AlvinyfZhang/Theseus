"""Local workflows, feedback intake, annotation batches and supervised baselines."""

import asyncio
import fcntl
import json
import logging
import math
import re
import time
import uuid
from collections import Counter, defaultdict
from contextlib import asynccontextmanager, contextmanager, suppress
from typing import Literal

from fastapi import APIRouter
from pydantic import Field, model_validator

from . import bench, engine, tasks
from .analysis_api import Analysis, Contract, Job, analyze
from .evidence import terms
from .measurement import DEFINITIONS

router = APIRouter(prefix="/api/quality")
metric_ids = {d["id"] for d in DEFINITIONS}
log = logging.getLogger(__name__)


def directory():
    return tasks.HOME / "production"


def new_id():
    return uuid.uuid4().hex[:12]


def path(kind, key):
    if not re.fullmatch("[a-f0-9]{12}", key):
        raise ValueError("无效记录编号")
    return directory() / kind / (key + ".json")


def items(kind):
    return sorted(
        [v for p in (directory() / kind).glob("*.json") if (v := tasks.read(p))],
        key=lambda row: row["created"],
        reverse=True,
    )


@contextmanager
def exclusive():
    d = directory()
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(d / "production.lock", "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


class Batch(Contract):
    name: str = Field(min_length=1, max_length=64)
    reviewers: list[bench.Name] = Field(min_length=1, max_length=10)
    number: int = Field(default=10, ge=1, le=500)
    category: str = Field(default="", max_length=64)
    recheck: bool = False
    overlap: int = Field(default=20, ge=0, le=100)


@router.post("/batch")
def assign(data: Batch):
    if len(set(data.reviewers)) != len(data.reviewers):
        raise ValueError("名单有重复")
    key = new_id()
    ids = []
    with bench._write() as db:
        candidates = [
            t
            for t in db["inbox"].values()
            if (not data.category or t["item"]["category"] == data.category)
            and (
                t["status"] == "approved" if data.recheck else t["status"] in ("draft", "returned")
            )
            and not t["task"]
        ]
        # Stable sampling within a batch, round-robin independent second reader.
        from random import Random

        Random(key).shuffle(candidates)
        users = data.reviewers
        for i, row in enumerate(candidates[: data.number]):
            names = [users[i % len(users)]]
            if len(users) > 1 and i < math.ceil(
                min(len(candidates), data.number) * data.overlap / 100
            ):
                names.append(users[(i + 1) % len(users)])
            ids.append(row["id"])
            bench._reset(row)
            row["batch"] = key
            row["item"]["reviewers"] = names
            row["status"] = "pending"
            bench._event(
                row, "抽检分派" if data.recheck else "批量分派", batch=key, reviewers=names
            )
        if not ids:
            raise ValueError("没有符合筛选条件的待分派记录。已转题样本不会重新分派。")
        db.setdefault("batches", {})[key] = dict(
            **data.model_dump(), created=time.time(), id=key, ids=ids
        )
    return dict(id=key, count=len(ids))


def auto_intake():
    """A drop is data only. Never execute a command or job from an intake file."""
    root = directory() / "inbox"
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    for f in sorted(root.iterdir())[:100]:
        if f.suffix not in (".json", ".jsonl") or f.is_symlink() or not f.is_file():
            continue
        key = new_id()
        out = dict(id=key, created=time.time(), file=f.name)
        try:
            if f.stat().st_size > 10_000_000:
                raise ValueError("单文件超过 10 MB")
            raw = f.read_text(encoding="utf-8-sig")
            rows = (
                [json.loads(s) for s in raw.splitlines() if s.strip()]
                if f.suffix == ".jsonl"
                else json.loads(raw)
            )
            if not isinstance(rows, list):
                rows = [rows]
            ids = []
            for start_i in range(0, len(rows), 100):
                ids.extend(bench.ingest_records(rows[start_i : start_i + 100])["ids"])
            out["records"] = ids
            status = "accepted"
        except (TypeError, AttributeError, ValueError, KeyError, RecursionError) as e:
            out["error"] = str(e)[:240]
            status = "rejected"
        archive = directory() / status
        archive.mkdir(mode=0o700, exist_ok=True)
        f.rename(archive / (key + f.suffix))
        tasks.save(path("intake", key), out)


@router.post("/scan")
def scan():
    with exclusive():
        auto_intake()
    return items("intake")[:30]


class Workflow(Contract):
    name: str = Field(min_length=1, max_length=48)
    template: Job
    checks: list[Literal["oracle", "nop"]] = Field(default_factory=list, max_length=2)
    conditions: list[tuple[str, Literal["min", "max"], float]] = Field(min_length=1, max_length=16)
    collect: Literal["all", "fail", "off"] = "fail"

    @model_validator(mode="after")
    def validate_gate(self):
        if any(m not in metric_ids for m, _, _ in self.conditions):
            raise ValueError("无效指标")
        if len(set(self.checks)) != len(self.checks):
            raise ValueError("不能重复添加对照步骤")
        return self


class Allow(Contract):
    allow_usage: bool = False


@router.post("/flows")
def define(spec: Workflow):
    source = tasks.read(engine.locate(spec.template) / "manifest.json")
    if source.get("branch"):
        raise ValueError("请用完整试验作为模板")
    if (
        source.get("provider") == "submit"
        and not (engine.locate(spec.template) / "answers.json").exists()
    ):
        raise ValueError("缺少原始答案")
    key = new_id()
    data = dict(
        **spec.model_dump(),
        id=key,
        created=time.time(),
        template_name=source["name"],
        provider=source["provider"],
        total=len(source["tasks"]) * (source["samples"] + len(spec.checks)),
    )
    tasks.save(path("flows", key), data)
    return data


def _launch(record):
    flow = record["flow"]
    source = engine.locate(flow["template"])
    original = tasks.read(source / "manifest.json")
    stage = record["remaining"].pop(0)
    if stage == "evaluate":
        fields = {k: v for k, v in original.items() if k in engine.Request.model_fields}
        fields.update(
            source=flow["template"], group="", answers=tasks.read(source / "answers.json", {})
        )
    else:
        fields = dict(
            source=flow["template"],
            provider=stage,
            tasks=original["tasks"],
            parallel=original["parallel"],
            runtime=original.get("runtime", ""),
        )
    fields["name"] = flow["name"] + " · " + stage
    # Persist the start intent. A crash during dispatch must not silently bill a second job.
    target = path("executions", record["id"])
    record.update(status="dispatching")
    tasks.save(target, record)
    job = engine.enqueue(engine.Request(**fields))
    record["stages"].append(dict(type=stage, job=job))
    record.update(status="running")
    tasks.save(target, record)


@router.post("/flows/{key}/start")
def launch(key: str, data: Allow):
    flow = tasks.read(path("flows", key))
    if not flow:
        raise ValueError("工作流不存在")
    template = tasks.read(engine.locate(flow["template"]) / "manifest.json")
    if (
        flow["provider"] not in ("oracle", "nop", "submit", "classifier")
        or template.get("runtime_info", {}).get("backend", "docker") != "docker"
    ) and not data.allow_usage:
        raise ValueError("请确认模型和云资源用量")
    record = dict(
        flow=flow,
        id=new_id(),
        created=time.time(),
        remaining=[*flow["checks"], "evaluate"],
        stages=[],
    )
    with exclusive():
        try:
            _launch(record)
        except Exception as exc:
            record.update(status="error", message=str(exc)[:350])
            tasks.save(path("executions", record["id"]), record)
            raise
    return record


@router.post("/executions/{key}/cancel")
def cancel(key: str):
    with exclusive():
        dest = path("executions", key)
        record = tasks.read(dest)
        if not record or record["status"] != "running":
            raise ValueError("没有正在运行的流程")
        record["status"] = "cancelled"
        folder = engine.locate(record["stages"][-1]["job"])
        if engine.summary(folder)["status"] in engine.ACTIVE:
            (folder / "stop").touch()
        tasks.save(dest, record)
    return record


def advance(row):
    dest = path("executions", row["id"])
    step = row["stages"][-1]
    job = step["job"]
    info = engine.summary(engine.locate(job))
    if info["status"] in engine.ACTIVE:
        return
    if step["type"] != "evaluate":
        want = "pass" if step["type"] == "oracle" else "fail"
        if info["status"] != "done" or info["counts"][want] != info["total"]:
            row.update(status="blocked", message=step["type"] + " 对照未达到预期，已停止后续步骤")
        else:
            _launch(row)
            return
    else:
        measured = analyze(Analysis(ids=[job]))["reports"][0]["metrics"]
        checks = []
        for k, op, target in row["flow"]["conditions"]:
            v = measured[k]["value"]
            checks.append(
                dict(
                    metric=k,
                    op=op,
                    target=target,
                    value=v,
                    n=measured[k]["n"],
                    ok=v is not None and (v >= target if op == "min" else v <= target),
                )
            )
        good = info["status"] == "done" and all(c["ok"] for c in checks)
        row.update(status="passed" if good else "blocked", gates=checks, feedback=[])
        if info["status"] != "done":
            row.update(message="执行不完整，不能通过质量门禁")
        for t in info["trials"]:
            collect = row["flow"]["collect"]
            if collect == "all" or (collect == "fail" and t["status"] != "pass"):
                row["feedback"].append(bench.collect(bench.TrialRef(job=job, trial=t["id"]))["id"])
    row["finished"] = time.time()
    tasks.save(dest, row)


def tick():
    with exclusive():
        auto_intake()
        for row in items("executions"):
            if row["status"] == "running":
                try:
                    advance(row)
                except Exception as e:
                    row.update(status="error", message=str(e)[:350])
                    tasks.save(path("executions", row["id"]), row)
            elif row["status"] == "dispatching":
                row.update(status="error", message="派发被中断。请先在运行记录确认已启动的作业")
                tasks.save(path("executions", row["id"]), row)


async def poll():
    while True:
        try:
            await asyncio.to_thread(tick)
        except Exception:
            log.exception("Workflow check failed")
        await asyncio.sleep(5)


@asynccontextmanager
async def lifespan(app):
    import os

    if not os.getenv("PYTEST_CURRENT_TEST"):
        from . import upstream

        upstream.check_async()
    async with bench.scheduler_lifespan(app):
        task = asyncio.create_task(poll())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


class Training(Contract):
    name: str = Field(min_length=1, max_length=64)
    minimum: int = Field(default=4, ge=1, le=5)
    category: str = Field(min_length=1, max_length=64)
    threshold: float = Field(default=0.8, ge=0, le=1)


def model_data(key):
    obj = tasks.read(path("models", key))
    if not obj:
        raise ValueError("未找到训练版本")
    return obj


def classify(model, text):
    vocab = set(model["vocab"])
    terms_used = {k: v for k, v in terms(text).items() if k in vocab}

    def score(label):
        m = model["classes"][label]
        return math.log(m["n"]) + sum(
            v * math.log((m["counts"].get(k, 0) + 1) / (m["total"] + len(vocab)))
            for k, v in terms_used.items()
        )

    return max(sorted(model["classes"]), key=score)


@router.post("/train")
def train(data: Training):
    rows = defaultdict(list)
    for obj in bench._training("sft", data.minimum, data.category):
        question, label = (s["content"] for s in obj["messages"])
        if len(label) > 100 or "\n" in label:
            raise ValueError("此训练器需要长度不超过 100 字的单行分类标签")
        rows[label].append(question)
    if len(rows) < 2 or any(len(v) < 2 for v in rows.values()):
        raise ValueError("至少 2 个标签，每类至少 2 个不同的已授权、通过审核的样本")
    vocab = set()
    classes = {}
    test = []
    from random import Random

    rng = Random(42)
    for key in sorted(rows):
        examples = sorted(rows[key])
        rng.shuffle(examples)
        n = max(1, len(examples) // 5)
        test.extend((text, key) for text in examples[:n])
        counts = Counter()
        for text in examples[n:]:
            counts.update(terms(text))
        vocab.update(counts)
        classes[key] = dict(counts=counts, n=len(examples) - n, total=sum(counts.values()))
    if not vocab:
        raise ValueError("缺少可训练词项")
    obj = dict(
        id=new_id(), created=time.time(), **data.model_dump(), vocab=sorted(vocab), classes=classes
    )
    pairs = [(gold, classify(obj, text)) for text, gold in test]
    accuracy = sum(x == y for x, y in pairs) / len(test)
    obj.update(
        training=sum(v["n"] for v in classes.values()),
        holdout=len(test),
        accuracy=accuracy,
        passed=accuracy >= data.threshold,
        confusion=[dict(actual=k[0], predicted=k[1], count=n) for k, n in Counter(pairs).items()],
    )
    tasks.save(path("models", obj["id"]), obj)
    return {k: v for k, v in obj.items() if k not in ("vocab", "classes")}


@router.get("/overview")
def overview():
    db = bench._read()
    rows = db["inbox"]
    batches = []
    for b in db.get("batches", {}).values():
        selected = [rows[k] for k in b["ids"] if k in rows and rows[k].get("batch") == b["id"]]
        reviewed = [r for r in selected if len(r["votes"]) >= 2]
        unanimous = sum(len({v["vote"] for v in row["votes"].values()}) == 1 for row in reviewed)
        po = unanimous / len(reviewed) if reviewed else None
        kappa = None
        if reviewed:
            vote_counts = Counter(
                v["vote"] for row in reviewed for v in list(row["votes"].values())[:2]
            )
            total_v = sum(vote_counts.values())
            pe = sum((c / total_v) ** 2 for c in vote_counts.values()) if total_v else 1.0
            kappa = round((po - pe) / (1 - pe), 4) if pe < 1.0 else (1.0 if po == 1.0 else 0.0)
        batches.append(
            dict(
                **b,
                completed=sum(r["status"] in ("approved", "returned") for r in selected),
                agreement=po,
                kappa=kappa,
                reviewed=len(reviewed),
            )
        )
    return dict(
        batches=batches[::-1],
        flows=items("flows"),
        executions=items("executions")[:100],
        intake=items("intake")[:20],
        folder=str(directory() / "inbox"),
        metrics={d["id"]: d["label"] for d in DEFINITIONS},
        models=[
            {k: v for k, v in obj.items() if k not in ("vocab", "classes")}
            for obj in items("models")
        ],
        categories=sorted({t["item"]["category"] for t in rows.values()}),
        counts=Counter(t["status"] for t in rows.values()),
    )
