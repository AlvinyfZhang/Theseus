"""Dynamic Harbor parity bridge: exposes all built-in agents, environments, and CLI utilities."""

import re
import subprocess
import sys
from contextlib import suppress
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import engine, runtime, tasks, upstream
from .cache import TTLCache

router = APIRouter(prefix="/api/harbor")
_CAPS_CACHE = TTLCache(ttl=60.0)


def _harbor_bin() -> str:
    py = upstream.selected()
    candidate = py.with_name("harbor")
    if candidate.is_file():
        return str(candidate)
    return str(Path(sys.executable).with_name("harbor"))


def _probe_capabilities() -> dict:
    cached = _CAPS_CACHE.get()
    if cached is not None:
        return cached
    py = str(upstream.selected())
    code = (
        "import json\n"
        "from importlib.metadata import version\n"
        "from harbor.agents.factory import AgentFactory\n"
        "from harbor.environments.factory import EnvironmentFactory\n"
        "print(json.dumps({\n"
        "  'version': version('harbor'),\n"
        "  'agents': AgentFactory.registered_names(),\n"
        "  'environments': EnvironmentFactory.registered_names(),\n"
        "}))\n"
    )
    try:
        res = subprocess.run(
            [py, "-c", code],
            cwd=tasks.ROOT,
            env=runtime.environment(),
            capture_output=True,
            text=True,
            timeout=25,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            import json

            data = json.loads(res.stdout.strip().splitlines()[-1])
            data["commands"] = [
                "run",
                "lint",
                "check",
                "analyze",
                "regrade",
                "resume",
                "view",
                "download",
                "sync",
                "traces",
                "sweeps",
            ]
            return _CAPS_CACHE.set(data)
    except Exception:
        pass
    from harbor.agents.factory import AgentFactory
    from harbor.environments.factory import EnvironmentFactory

    data = {
        "version": upstream.status().get("active", {}).get("version", ""),
        "agents": AgentFactory.registered_names(),
        "environments": EnvironmentFactory.registered_names(),
        "commands": ["run", "lint", "check", "analyze", "regrade", "resume", "view"],
    }
    return _CAPS_CACHE.set(data)


def valid_harbor_agent(name: str) -> bool:
    if not name:
        return False
    if name.startswith("acp:") and re.fullmatch(r"acp:[a-zA-Z0-9._/@:-]{1,120}", name):
        return True
    if ":" in name and re.fullmatch(r"[a-zA-Z_][\w.]*:[a-zA-Z_]\w*", name):
        return True
    return name in set(_probe_capabilities().get("agents", []))


def valid_harbor_env(name: str) -> bool:
    return bool(name) and name in set(_probe_capabilities().get("environments", []))


def invalidate():
    _CAPS_CACHE.invalidate()


class LintRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: str = Field(pattern=tasks.ID)


class JobAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job: str = Field(pattern=r"^[0-9a-f]{12}$")


@router.get("/capabilities")
def capabilities():
    return _probe_capabilities()


@router.post("/lint")
def lint_task(req: LintRequest):
    table = tasks.catalog()
    item = table.get(req.task_id)
    if not item:
        raise ValueError("找不到任务")
    import tempfile

    with tempfile.TemporaryDirectory(prefix="theseus-lint-") as tmp:
        dest = Path(tmp) / req.task_id
        tasks.freeze(item, dest)
        res = subprocess.run(
            [_harbor_bin(), "lint", str(dest)],
            cwd=tasks.ROOT,
            env=runtime.environment(),
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        return {
            "task_id": req.task_id,
            "ok": res.returncode == 0,
            "returncode": res.returncode,
            "output": (res.stdout + "\n" + res.stderr).strip()[-6000:],
        }


@router.post("/regrade")
def regrade_job(req: JobAction):
    import time

    folder = engine.locate(req.job)
    job_dir = folder / "jobs" / folder.name
    if not job_dir.is_dir():
        raise ValueError("该评测没有 Harbor 作业目录，无法重评")
    out_root = folder / "regrades"
    out_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    regrade_name = f"regrade-{int(time.time())}"
    args = [
        _harbor_bin(),
        "jobs",
        "regrade",
        str(job_dir),
        "-p",
        str(folder / "dataset"),
        "-o",
        str(out_root),
        "--job-name",
        regrade_name,
    ]
    res = subprocess.run(
        args,
        cwd=tasks.ROOT,
        env=runtime.environment(),
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    return {
        "job": req.job,
        "regrade_dir": str(out_root / regrade_name),
        "ok": res.returncode == 0,
        "returncode": res.returncode,
        "output": (res.stdout + "\n" + res.stderr).strip()[-6000:],
    }


@router.post("/resume")
def resume_job(req: JobAction):
    import time

    folder = engine.locate(req.job)
    job_dir = folder / "jobs" / folder.name
    if not job_dir.is_dir():
        raise ValueError("该评测没有 Harbor 作业目录，无法续跑")
    state = tasks.read(folder / "state.json", {}) or {}
    if state.get("status") in engine.ACTIVE:
        raise ValueError("该评测仍在运行中")
    spec = tasks.read(folder / "manifest.json", {}) or {}
    env = runtime.environment()
    env.update(
        THESEUS_PROVIDER=spec.get("provider", ""),
        THESEUS_MODEL=spec.get("model", ""),
        THESEUS_ACCOUNT=spec.get("account", ""),
        THESEUS_ANSWERS=str(folder / "answers.json"),
    )
    if (folder / "runtime/config.json").is_file():
        env["THESEUS_RUNTIME"] = str(folder / "runtime")
    res = subprocess.run(
        [_harbor_bin(), "jobs", "resume", "-p", str(job_dir)],
        cwd=tasks.ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    with suppress(Exception):
        items = engine.trials(folder)
        tasks.save(folder / "trials.json", items)
        expected_total = len(spec.get("tasks", [])) * int(spec.get("samples", 1))
        done_ok = (
            res.returncode == 0
            and len(items) == expected_total
            and all(t["score"] is not None for t in items)
        )
        state.update(
            status="done" if done_ok else "error",
            ended=time.time(),
            message="" if done_ok else "续跑未完全成功，请查看输出日志",
        )
        tasks.save(folder / "state.json", state)
    return {
        "job": req.job,
        "ok": res.returncode == 0,
        "returncode": res.returncode,
        "output": (res.stdout + "\n" + res.stderr).strip()[-6000:],
    }
