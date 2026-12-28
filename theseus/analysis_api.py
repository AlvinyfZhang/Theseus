"""Compare agents on the same task files without model or cost preferences."""

import shutil
import threading
import uuid
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import direct, engine, tasks
from .measurement import DEFINITIONS, Price, aggregate, measurement

router = APIRouter(prefix="/api")
lock = threading.Lock()
TaskID = tasks.ID
Job = Annotated[str, Field(pattern=r"^[a-f0-9]{12}$")]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class AgentSpec(Contract):
    label: str = Field(min_length=1, max_length=54)
    provider: Literal[
        "codex-stream",
        "codex",
        "claude",
        "switch-codex",
        "oracle",
        "nop",
        "harbor",
        "chatgpt",
        "compatible",
        "classifier",
        "mlx",
        "service",
        "ollama",
    ]
    harbor_agent: str = Field(default="", pattern=r"^([a-zA-Z0-9_.:/@-]{1,120})?$")
    harbor_env: str = Field(default="", pattern=r"^([a-z0-9_-]{1,40})?$")
    model: str = Field(default="", pattern=r"^([a-zA-Z0-9][a-zA-Z0-9.:_/@+-]{0,99})?$")
    connection: str = Field(default="", pattern=r"^([a-zA-Z0-9_.-]{1,64})?$")
    instruction: str = Field(default="", max_length=5000)
    runtime: str = Field(default="", pattern=r"^([a-z][a-z0-9-]{0,47})?$")
    price: Price | None = None
    account: str = Field(default="", pattern=r"^([0-9a-f]{16})?$")


@router.get("/agents")
def agents():
    return tasks.read(tasks.HOME / "profiles.json", [])


@router.post("/agents")
def register(a: AgentSpec):
    with lock, tasks.file_lock("profiles.lock"):
        rows = agents()
        if any(row["label"] == a.label for row in rows):
            raise ValueError("请更换版本名以保留已有 Agent 配置")
        rows.append(a.model_dump())
        tasks.save(tasks.HOME / "profiles.json", rows)
        return rows


@router.get("/model-catalog")
def model_catalog():
    import os

    return dict(
        ollama=direct.local_models(),
        connections=list(direct.connections()),
        default_api=bool(os.environ.get("THESEUS_API_BASE")),
        max_targets=int(os.getenv("THESEUS_MAX_TARGETS", "0")),
    )


class Matrix(Contract):
    mode: Literal["agent", "direct", "fixed"] = "agent"
    concurrency: int = Field(default=3, ge=0, le=200)
    raw: bool = False
    inference: engine.Inference = Field(default_factory=engine.Inference)

    name: str = Field(min_length=1, max_length=30)
    agents: list[AgentSpec] = Field(min_length=1)
    tasks: list[Annotated[str, Field(pattern=TaskID)]] = Field(min_length=1, max_length=2000)
    samples: int = Field(default=1, ge=1, le=50)
    parallel: int = Field(default=2, ge=1, le=32)
    source: str = Field(default="", pattern=r"^([a-f0-9]{12})?$")


@router.post("/matrix")
def matrix(data: Matrix):
    if len({a.label for a in data.agents}) != len(data.agents):
        raise ValueError("同一组内的 Agent 必须有不同名称")
    if data.mode == "fixed":
        if (
            len(
                {
                    (a.provider, a.harbor_agent, a.harbor_env, a.instruction, a.runtime, a.account)
                    for a in data.agents
                }
            )
            != 1
        ):
            raise ValueError("固定 Agent 对照必须使用同一控制器、指令、账号与运行方案")
    if data.mode != "agent" and len(
        {(a.provider, a.model, a.connection) for a in data.agents}
    ) != len(data.agents):
        raise ValueError("同一模型和端点不能重复比较，请用每题次数做重复采样")
    group = uuid.uuid4().hex[:12]
    requests = []
    for a in data.agents:
        req = engine.Request(
            name=f"{data.name} · {a.label}",
            tasks=data.tasks,
            group=group,
            group_size=len(data.agents),
            mode=data.mode,
            raw=data.raw and a.provider == "ollama",
            inference=data.inference,
            agent_label=a.label,
            samples=data.samples,
            parallel=data.parallel,
            source=data.source,
            **a.model_dump(exclude={"label"}),
        )
        requests.append(req)
    ids = []
    try:
        for req in requests:
            if ids and not data.source:
                req.source = ids[0]
            ids.append(engine.enqueue(req, defer=True))
    except Exception:
        for job in ids:
            shutil.rmtree(engine.RUNS / job, ignore_errors=True)
        raise
    try:
        if data.mode == "fixed":
            archives = [tasks.read(engine.RUNS / job / "manifest.json") for job in ids]
            signatures = {r.get("runtime_info", {}).get("digest") for r in archives}
            if len(signatures) > 1:
                raise ValueError("运行方案在创建时发生变化，请重试")
        tasks.save(
            engine.RUNS / ids[0] / "batch.json",
            dict(ids=ids, group=group, concurrency=data.concurrency),
        )
        limit = engine.start_prepared(ids[0])
    except Exception as e:
        for job in ids:
            tasks.save(
                engine.RUNS / job / "state.json", dict(status="error", message="整组调度未能启动")
            )
        raise ValueError("分组启动失败，请检查执行参数与系统资源") from e
    return dict(group=group, ids=ids, concurrency=limit)


class Analysis(Contract):
    ids: list[Job] = Field(min_length=1)
    scope: Literal["common", "all"] = "common"
    prices: dict[Job, Price | None] = Field(default_factory=dict)
    category: str = Field(default="", max_length=100)


@router.post("/analysis")
def analyze(data: Analysis):
    if len(set(data.ids)) != len(data.ids):
        raise ValueError("不能重复选择同一次运行")
    items = []
    categories = set()
    for job in data.ids:
        folder = engine.locate(job)
        spec = tasks.read(folder / "manifest.json")
        tasks_in_run = {c["id"]: c for c in spec["cases"]}
        categories.update(c["category"] for c in tasks_in_run.values())
        keys = {
            (c["id"], c["version"])
            for c in tasks_in_run.values()
            if not data.category or c["category"] == data.category
        }
        items.append((keys, tasks_in_run, folder, spec))
    overlap = set.intersection(*(i[0] for i in items))
    reports = []
    for keys, table, folder, spec in items:
        selected = overlap if data.scope == "common" else keys
        price = data.prices[folder.name].model_dump() if data.prices.get(folder.name) else None
        if folder.name in data.prices:
            spec["price"] = price
        info = engine.summary(folder)
        rows = []
        for t in info["trials"]:
            case = table[t["task"]]
            if (case["id"], case["version"]) in selected:
                rows.append(
                    measurement(folder / "jobs" / folder.name / t["id"], t, case, spec, price)
                )
                verdict = info.get("reviews", {}).get(t["id"], {}).get("grounding")
                if verdict in ("supported", "unsupported"):
                    rows[-1]["values"]["unsupported"] = 100 * int(verdict == "unsupported")
        total = len(selected) * spec["samples"]
        planned_answer = (
            sum(
                1
                for tid, ver in selected
                if table[tid].get("rule") != "native" or table[tid].get("text_answer")
            )
            * spec["samples"]
        )
        reports.append(
            dict(
                id=folder.name,
                name=spec["name"],
                provider=spec["provider"],
                harbor_agent=spec.get("harbor_agent", ""),
                harbor_env=spec.get("harbor_env", ""),
                mode=spec.get("mode", "agent"),
                raw=spec.get("raw", False),
                connection=spec.get("connection", ""),
                inference=spec.get("inference"),
                model_digest=spec.get("model_digest", ""),
                model=spec["model"],
                agent=spec.get("agent_label") or spec["name"],
                status=info["status"],
                runtime=spec.get("runtime_info"),
                tasks=len(selected),
                samples=spec["samples"],
                price=price or spec.get("price"),
                planned=total,
                rows=rows,
                metrics=aggregate(rows, total, planned_answer),
            )
        )
    return dict(
        definitions=DEFINITIONS, shared=len(overlap), reports=reports, categories=sorted(categories)
    )


class Scorer(Contract):
    name: str = Field(min_length=1, max_length=50)
    rule: Literal["number", "json", "exact", "set", "keywords", "contains"]
    expected: str = Field(min_length=1, max_length=32000)
    note: str = Field(default="", max_length=500)


@router.get("/scorers")
def scorers():
    return tasks.read(tasks.HOME / "scorers.json", [])


@router.post("/scorers")
def add_scorer(data: Scorer):
    if not tasks.matches(data.expected, data.expected, data.rule):
        raise ValueError("答案不符合规则")
    with lock, tasks.file_lock("scorers.lock"):
        all_rows = scorers()
        v = 1 + sum(1 for t in all_rows if t["name"] == data.name)
        all_rows.append(dict(**data.model_dump(), version=v))
        tasks.save(tasks.HOME / "scorers.json", all_rows)
        return all_rows
