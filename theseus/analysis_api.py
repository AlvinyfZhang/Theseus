"""Compare agents on the same task files without model or cost preferences."""

import shutil
import threading
import uuid
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import engine, tasks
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
        "chatgpt",
        "compatible",
        "classifier",
        "service",
    ]
    model: str = Field(default="", pattern=r"^([a-zA-Z0-9][a-zA-Z0-9.:_/@+-]{0,99})?$")
    instruction: str = Field(default="", max_length=5000)
    runtime: str = Field(default="", pattern=r"^([a-z][a-z0-9-]{0,47})?$")
    price: Price | None = None
    account: str = Field(default="", pattern=r"^([0-9a-f]{16})?$")


@router.get("/agents")
def agents():
    return tasks.read(tasks.HOME / "profiles.json", [])


@router.post("/agents")
def register(a: AgentSpec):
    with lock:
        rows = agents()
        if any(row["label"] == a.label for row in rows):
            raise ValueError("请更换版本名以保留已有 Agent 配置")
        rows.append(a.model_dump())
        tasks.save(tasks.HOME / "profiles.json", rows)
        return rows


class Matrix(Contract):
    name: str = Field(min_length=1, max_length=30)
    agents: list[AgentSpec] = Field(min_length=1, max_length=12)
    tasks: list[Annotated[str, Field(pattern=TaskID)]] = Field(min_length=1, max_length=100)
    samples: int = Field(default=1, ge=1, le=10)
    parallel: int = Field(default=2, ge=1, le=8)
    source: str = Field(default="", pattern=r"^([a-f0-9]{12})?$")


@router.post("/matrix")
def matrix(data: Matrix):
    if len({a.label for a in data.agents}) != len(data.agents):
        raise ValueError("同一组内的 Agent 必须有不同名称")
    group = uuid.uuid4().hex[:12]
    requests = []
    for a in data.agents:
        req = engine.Request(
            name=f"{data.name} · {a.label}",
            tasks=data.tasks,
            group=group,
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
    for i, job in enumerate(ids):
        try:
            engine.start_prepared(job)
        except OSError as exc:
            for pending in ids[i:]:
                tasks.save(
                    engine.RUNS / pending / "state.json", dict(status="error", message="派发失败")
                )
            raise ValueError(f"已启动 {i} 组，其余作业未启动，请查看运行记录") from exc
    return dict(group=group, ids=ids)


class Analysis(Contract):
    ids: list[Job] = Field(min_length=1, max_length=12)
    scope: Literal["common", "all"] = "common"
    prices: dict[Job, Price | None] = Field(default_factory=dict, max_length=12)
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
        reports.append(
            dict(
                id=folder.name,
                name=spec["name"],
                provider=spec["provider"],
                model=spec["model"],
                agent=spec.get("agent_label") or spec["name"],
                status=info["status"],
                runtime=spec.get("runtime_info"),
                tasks=len(selected),
                samples=spec["samples"],
                price=price or spec.get("price"),
                planned=total,
                rows=rows,
                metrics=aggregate(rows, total),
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
    with lock:
        all_rows = scorers()
        v = 1 + sum(1 for t in all_rows if t["name"] == data.name)
        all_rows.append(dict(**data.model_dump(), version=v))
        tasks.save(tasks.HOME / "scorers.json", all_rows)
        return all_rows
