"""Job manifests are immutable. Harbor owns all scoring and raw trial data."""

import math
import os
import re
import shutil
import subprocess
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from . import direct, plan
from .cache import SUMMARY_CACHE, stat_stamp
from .measurement import Observation, Price
from .runtime import output
from .tasks import HOME, ID, ROOT, catalog, digest, freeze, read, save
from .upstream import selected

RUNS = HOME / "runs"
ACTIVE = ("queued", "running", "preparing", "stopping")
PROVIDERS = (
    "oracle",
    "nop",
    "harbor",
    "submit",
    "codex",
    "switch-codex",
    "claude",
    "chatgpt",
    "codex-stream",
    "compatible",
    "classifier",
    "mlx",
    "service",
    "ollama",
)


class Inference(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    num_ctx: int = Field(default=4096, ge=512, le=131072)
    num_predict: int = Field(default=512, ge=1, le=32768)
    temperature: float = Field(default=0, ge=0, le=2)
    seed: int = Field(default=42, ge=0, le=2147483647)


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    name: str = Field(min_length=1, max_length=90)
    tasks: list[Annotated[str, Field(pattern=ID)]] = Field(min_length=1, max_length=2000)
    provider: Literal[
        "oracle",
        "nop",
        "harbor",
        "submit",
        "codex",
        "switch-codex",
        "claude",
        "chatgpt",
        "codex-stream",
        "compatible",
        "classifier",
        "mlx",
        "service",
        "ollama",
    ] = "oracle"
    harbor_agent: str = Field(default="", pattern=r"^([a-zA-Z0-9_.:/@-]{1,120})?$")
    harbor_env: str = Field(default="", pattern=r"^([a-z0-9_-]{1,40})?$")
    agent_kwargs: dict[str, Annotated[str, Field(max_length=500)]] = Field(
        default_factory=dict, max_length=32
    )
    env_kwargs: dict[str, Annotated[str, Field(max_length=500)]] = Field(
        default_factory=dict, max_length=32
    )
    timeout_multiplier: float = Field(default=1.0, ge=0.1, le=20.0)
    force_build: bool = False
    keep_container: bool = False
    group_size: int = Field(default=1, ge=1, le=500)
    samples: int = Field(default=1, ge=1, le=50)
    parallel: int = Field(default=2, ge=1, le=32)
    model: str = Field(default="", pattern=r"^([a-zA-Z0-9][a-zA-Z0-9.:_/@+-]{0,99})?$")
    answers: dict[str, Annotated[str, Field(max_length=32000)]] = Field(default_factory=dict)
    runtime: str = Field(default="", pattern=r"^([a-z][a-z0-9-]{0,47})?$")
    browser_id: str = Field(default="", pattern=r"^([0-9a-f]{12})?$")
    branch: str = Field(default="", pattern=r"^([0-9a-f]{32})?$")
    mode: Literal["agent", "direct", "fixed"] = "agent"
    raw: bool = False
    inference: Inference = Field(default_factory=Inference)
    connection: str = Field(default="", pattern=r"^([a-zA-Z0-9_.-]{1,64})?$")
    group: str = Field(default="", pattern=r"^([0-9a-f]{12})?$")
    agent_label: str = Field(default="", max_length=64)
    instruction: str = Field(default="", max_length=5000)
    price: Price | None = None
    observations: dict[str, Observation] = Field(default_factory=dict, max_length=2000)
    source: str = Field(default="", pattern=r"^([0-9a-f]{12})?$")
    account: str = Field(default="", pattern=r"^([0-9a-f]{16})?$")


def locate(job):
    if re.fullmatch("[0-9a-f]{12}", job) and not (RUNS / job / "manifest.json").is_file():
        from .bench import archived_source

        archived = archived_source(job)
        if archived:
            return archived
    if not re.fullmatch("[0-9a-f]{12}", job) or not (RUNS / job / "manifest.json").is_file():
        raise ValueError("找不到这次评测")
    return RUNS / job


def validate(spec):
    if len(set(spec.tasks)) != len(spec.tasks) or not spec.name.strip():
        raise ValueError("任务编号重复或评测名为空")
    if spec.observations and (
        spec.provider != "submit" or set(spec.observations) - set(spec.tasks)
    ):
        raise ValueError("只允许为已选的导入答案提供观测数据")
    if spec.provider == "service":
        from .service import endpoint

        endpoint(spec.model)
        if spec.runtime:
            raise ValueError("外部 Agent 使用自己的工具与运行环境，请选默认方案")
    if spec.provider == "mlx":
        from .training import get_job

        if read(get_job(spec.model) / "status.json")["status"] != "passed":
            raise ValueError("模型未通过准入验证")
    if spec.provider == "harbor":
        from .harbor_bridge import valid_harbor_agent, valid_harbor_env

        if not valid_harbor_agent(spec.harbor_agent):
            raise ValueError(
                "请选择有效的 Harbor 原生 Agent（如 claude-code、codex、openhands、terminus-2）"
            )
        if spec.harbor_env and not valid_harbor_env(spec.harbor_env):
            raise ValueError("请选择有效的 Harbor 运行环境")
    if spec.provider == "classifier":
        from .quality import model_data

        if not model_data(spec.model)["passed"]:
            raise ValueError("请使用通过留出验证的模型编号")
    direct.validate(spec)
    if spec.provider in ("codex", "codex-stream") and "using ChatGPT" not in output(
        ["codex", "login", "status"]
    ):
        raise ValueError("请在终端运行 codex login，以 ChatGPT 登录。也可选择 CC Switch 配置")
    if spec.provider == "chatgpt":
        if spec.model not in {m["id"] for m in plan.models(spec.account)}:
            raise ValueError("请选择账号可用的模型")
    if spec.provider == "submit" and set(spec.answers) != set(spec.tasks):
        raise ValueError("请为每个任务提交一份答案")
    if spec.provider in ("oracle", "nop", "submit") and spec.model:
        raise ValueError("离线评测不使用模型")
    if spec.provider in ("codex", "switch-codex", "claude") and not shutil.which(
        "claude" if spec.provider == "claude" else "codex"
    ):
        raise ValueError("未找到对应 CLI，请先安装")


def enqueue(spec, *, candidates=None, defer=False):
    validate(spec)
    previous = locate(spec.source) if spec.source else None
    table = (
        {t["id"]: t for t in read(previous / "manifest.json")["cases"]}
        if previous
        else (candidates or catalog())
    )
    job = uuid.uuid4().hex[:12]
    folder = RUNS / job
    folder.mkdir(mode=0o700, parents=True)
    cases = []
    try:
        for key in spec.tasks:
            if key not in table:
                raise ValueError(f"找不到任务 {key}")
            item = table[key]
            if spec.mode == "direct" and not direct.eligible(item):
                raise ValueError(f"{key} 需要工具、检索或专用环境，不适用于基座直测")
            if (
                spec.provider in ("submit", "classifier", "service")
                and item["rule"] == "native"
                and not item.get("text_answer")
            ):
                raise ValueError("原生终端任务不支持提交文本答案")
            dest = folder / "dataset" / key
            if previous:
                shutil.copytree(previous / "dataset" / key, dest)
                if digest(dest) != item["version"]:
                    raise ValueError("原评测快照已变化，请重新选择任务")
                cases.append(item)
            else:
                current = freeze(item, dest)
                if item.get("turns"):
                    save(dest / "theseus-simulator.json", dict(mode="chat", turns=item["turns"]))
                    current["version"] = digest(dest)
                cases.append(current)
            if spec.provider == "service" and (dest / "theseus-simulator.json").exists():
                raise ValueError("此服务适配器按完整请求收集结果，请用单请求任务")
            if spec.provider == "oracle" and not (dest / "solution/solve.sh").is_file():
                raise ValueError(f"{key} 缺少 Oracle 参考解")
        if spec.provider == "submit":
            save(folder / "answers.json", spec.answers)
        manifest = dict(
            id=job, created=time.time(), cases=cases, **spec.model_dump(exclude={"answers"})
        )
        if spec.provider == "ollama":
            manifest["model_digest"] = next(
                (x["digest"] for x in direct.local_models() if x["name"] == spec.model), ""
            )
        from .lab_runtime import freeze_runtime

        freeze_runtime(folder, manifest, previous)
        save(folder / "state.json", dict(status="queued"))
        save(folder / "manifest.json", manifest)
        if not defer:
            start_prepared(job)
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return job


def start_prepared(job):
    folder = RUNS / job
    batch = read(folder / "batch.json")
    if batch:
        from .dispatch import launch

        return launch(batch["group"], batch["ids"], batch["concurrency"])
    with (folder / "console.log").open("ab") as log:
        p = subprocess.Popen(
            [str(selected()), "-m", "theseus.worker", job],
            cwd=ROOT,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            env=dict(os.environ, THESEUS_HOME=str(HOME)),
        )
        (folder / "pid").write_text(str(p.pid))


def elapsed(block):
    try:
        return round(
            (
                datetime.fromisoformat(block["finished_at"])
                - datetime.fromisoformat(block["started_at"])
            ).total_seconds(),
            3,
        )
    except (KeyError, TypeError, ValueError):
        return None


def score(raw):
    rewards = (raw.get("verifier_result") or {}).get("rewards") or {}
    if not rewards or raw.get("reward_valid") is False:
        return None
    if raw.get("exception_info") and raw.get("reward_valid") is not True:
        return None
    val = rewards.get("reward", next(iter(rewards.values())) if len(rewards) == 1 else None)
    return val if type(val) in (int, float) and math.isfinite(val) else None


def tail(path):
    if not path.is_file() or path.is_symlink():
        return ""
    with path.open("rb") as f:
        f.seek(max(0, path.stat().st_size - 14000))
        val = f.read().decode(errors="replace")
    val = re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", val).replace(str(Path.home()), "~")
    return re.sub(
        r'(?i)(bearer\s+|basic\s+|sk-|ghp_|github_pat_|hf_|aiza|eyJ[A-Za-z0-9_-]+\.eyJ|(?:api[_-]?key|x-api-key|access_token|refresh_token|daytona_api_key|e2b_api_key|modal_token_secret|password)["\s:=]+)[^\s"\']+',
        r"\1***",
        val,
    )


def trial_data(folder, raw):
    error = raw.get("exception_info") or {}
    result = raw.get("agent_result") or {}
    value = score(raw)
    reason = (
        error.get("exception_message") or error.get("message") or error.get("exception_type") or ""
    )
    if value is None and not reason:
        reason = "没有可用的 reward，或多项奖励缺少总分"
    return dict(
        id=folder.name,
        task=raw["task_name"],
        score=value,
        error=reason[:500],
        status="error" if value is None else "pass" if value >= 1 else "fail",
        seconds=elapsed(raw),
        started=raw.get("started_at"),
        input=result.get("n_input_tokens"),
        output=result.get("n_output_tokens"),
        cache=result.get("n_cache_tokens"),
        cost=result.get("cost_usd"),
        phases={
            k: elapsed(raw.get(k))
            for k in ("environment_setup", "agent_setup", "agent_execution", "verifier")
        },
    )


def trials(folder):
    out = []
    for path in (folder / "jobs" / folder.name).glob("*/result.json"):
        raw = read(path)
        if raw and raw.get("finished_at") and raw.get("task_name"):
            out.append(trial_data(path.parent, raw))
    return sorted(out, key=lambda t: t.get("started") or "")


def coverage(task_ids, items):
    """Count each expected task once, using its latest attempt, including failures."""
    if task_ids is None:
        return None
    latest = {}
    for t in sorted(items, key=lambda row: row.get("started") or ""):
        latest[t["task"]] = t["score"]
    expected = set(task_ids)
    return dict(
        total=len(expected),
        scored=sum(latest.get(k) is not None for k in expected),
        errors=sum(k in latest and latest[k] is None for k in expected),
        missing=len(expected - latest.keys()),
    )


def summary(folder, details=False):
    m_path = folder / "manifest.json"
    s_path = folder / "state.json"
    t_path = folder / "trials.json"
    r_path = folder / "reviews.json"
    state = read(s_path)
    live = state["status"] in ACTIVE
    if live and (folder / "pid").exists():
        try:
            os.kill(int((folder / "pid").read_text()), 0)
        except (OSError, ValueError):
            state.update(
                status="error",
                ended=state.get("ended") or time.time(),
                message="运行进程已中断，请重新评测",
            )
            save(s_path, state)
            live = False
    if live and (folder / "stop").exists() and state["status"] in ACTIVE:
        state["status"] = "stopping"
    cache_key = None
    if not live and not details:
        cache_key = (
            str(folder),
            stat_stamp(m_path),
            stat_stamp(s_path),
            stat_stamp(t_path),
            stat_stamp(r_path),
        )
        cached = SUMMARY_CACHE.get(cache_key)
        if cached is not None:
            return cached
    manifest = read(m_path)
    items = trials(folder) if live else read(t_path)
    if items is None:
        items = trials(folder)
    scores = [t["score"] for t in items if t["score"] is not None]
    counts = {k: sum(t["status"] == k for t in items) for k in ("pass", "fail", "error")}
    total = len(manifest["tasks"]) * manifest["samples"]
    result = {
        **manifest,
        **state,
        "total": total,
        "count": len(items),
        "counts": counts,
        "rate": counts["pass"] / len(scores) if scores else None,
        "mean": sum(scores) / len(scores) if scores else None,
        "seconds": round((state.get("ended") or time.time()) - state["started"], 2)
        if state.get("started")
        else None,
        "tokens": sum((t.get("input") or 0) + (t.get("output") or 0) for t in items)
        if any(t.get("input") is not None for t in items)
        else None,
        "coverage": coverage(manifest["tasks"], items),
        "trials": items,
        "reviews": read(r_path, {}),
    }
    result.pop("account", None)
    result.setdefault("mode", "agent")
    result["live"] = []
    if live:
        finished = {t["id"] for t in items}
        for f in (folder / "jobs" / folder.name).glob("*/agent/live.json"):
            if f.parent.parent.name not in finished:
                live_state = read(f, {})
                result["live"].append(
                    dict(
                        trial=f.parent.parent.name,
                        phase=live_state.get("phase"),
                        at=live_state.get("at"),
                        characters=live_state.get("characters", 0),
                        first=live_state.get("first"),
                        started=live_state.get("started"),
                    )
                )
    result["group_size"] = manifest.get("group_size", 1)
    if not details:
        result.pop("instruction", None)
        result.pop("observations", None)
    if details:
        result["log"] = (
            tail(folder / "jobs" / folder.name / "job.log") + "\n" + tail(folder / "console.log")
        )
        result["path"] = str(folder)
        if manifest["provider"] == "submit":
            result["answers"] = read(folder / "answers.json", {})
    else:
        result["cases"] = [
            {k: t[k] for k in ("id", "title", "category", "version", "rule")}
            for t in manifest["cases"]
        ]
    if cache_key is not None:
        SUMMARY_CACHE.set(cache_key, result)
    return result


def history():
    result = []
    for p in RUNS.glob("*/manifest.json"):
        try:
            result.append(summary(p.parent))
        except FileNotFoundError:
            continue
    return sorted(result, key=lambda x: x["created"], reverse=True)


def trial_detail(job, trial):
    folder = locate(job)
    if "/" in trial or "\\" in trial or ".." in trial or not trial:
        raise ValueError("找不到此试验")
    path = folder / "jobs" / folder.name / trial
    raw = read(path / "result.json")
    if not raw or not raw.get("finished_at") or not raw.get("task_name"):
        raise ValueError("找不到此试验")
    check = path / "verifier/check.json"
    return dict(
        check=read(check) if not check.is_symlink() else None,
        trace=read(path / "agent/trajectory.json"),
        log=tail(path / "trial.log"),
        verifier=tail(path / "verifier/test-stdout.txt") + tail(path / "verifier/test-stderr.txt"),
        rewards=(raw.get("verifier_result") or {}).get("rewards"),
        checksum=raw.get("task_checksum"),
    )
