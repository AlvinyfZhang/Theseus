"""Install the official default branch per commit, without mutating a running environment."""

import fcntl
import hashlib
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import tomllib
from contextlib import suppress
from pathlib import Path

from .tasks import HOME, ROOT, read, save

REMOTE = "https://github.com/harbor-framework/harbor.git"
CACHE = HOME / "upstream"
REPORT = "status.json"
_BG_LOCK = threading.Lock()
_BG_THREAD: threading.Thread | None = None


def _dep_hash() -> str:
    config = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    return hashlib.sha256(
        repr((config["dependencies"], config["optional-dependencies"])).encode()
    ).hexdigest()[:12]


def _pid_alive(pid) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def status():
    info = read(CACHE / REPORT, {}) or {}
    if info.get("state") in ("checking", "installing"):
        pid = info.get("pid")
        started = info.get("checked", 0)
        if (pid and not _pid_alive(pid)) or (not pid and time.time() - started > 900):
            info = dict(info, state="fallback", error=info.get("error") or "上次更新被中断，可重试")
    active = read(CACHE / "active.json", {}) or {}
    info.setdefault("active", active)
    info["active"] = active
    info["remote"] = REMOTE
    info["running_python"] = str(Path(sys.executable))
    info["restart_recommended"] = bool(
        active.get("directory") and Path(sys.executable) != selected()
    )
    return info


def current_revision() -> str | None:
    parent = Path(sys.executable).parent.parent.name
    m = re.fullmatch(r"([a-f0-9]{40})-[a-f0-9]{12}", parent)
    return m[1] if m else None


def selected():
    data = read(CACHE / "active.json", {}) or {}
    name = data.get("directory", "")
    if re.fullmatch(r"[a-f0-9]{40}-[a-f0-9]{12}", name) and name.endswith("-" + _dep_hash()):
        env_dir = CACHE / name
        python = env_dir / "bin/python"
        if python.is_file() and (env_dir / ".ready").is_file():
            return python
    return Path(sys.executable)


def run(args, timeout=30):
    env = {
        **os.environ,
        "GIT_TERMINAL_PROMPT": "0",
        "HARBOR_TELEMETRY": "0",
        "LITELLM_LOCAL_MODEL_COST_MAP": "True",
        "PYTHONPATH": str(ROOT),
        "UV_NO_PROGRESS": "1",
    }
    r = subprocess.run(
        args, cwd=ROOT, env=env, timeout=timeout, capture_output=True, text=True, check=False
    )
    if r.returncode:
        raise RuntimeError(
            f"{Path(args[0]).name} 退出码 {r.returncode} · "
            + r.stderr.strip().split("\n")[-1][:200]
        )
    return r.stdout.strip()


def head():
    value = run(
        ["git", "-c", "credential.helper=", "ls-remote", "--symref", REMOTE, "HEAD"], timeout=8
    )
    match = re.search(r"^([a-f0-9]{40})\s+HEAD$", value, re.M)
    if not match:
        raise ValueError("无法读取上游默认分支")
    return match[1]


def environment_key(sha):
    return sha + "-" + _dep_hash()


def install(sha):
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("无效上游提交")
    name = environment_key(sha)
    env = CACHE / name
    python = env / "bin/python"
    archive = CACHE / ("harbor-" + sha + ".tar.gz")
    if not archive.is_file():
        pending = archive.with_suffix(".part")
        run(
            [
                "curl",
                "-q",
                "--proto",
                "=https",
                "-fsSL",
                "--retry",
                "2",
                "--max-time",
                "180",
                "https://codeload.github.com/harbor-framework/harbor/tar.gz/" + sha,
                "-o",
                str(pending),
            ],
            timeout=580,
        )
        pending.replace(archive)
    # Never replace the environment currently used by an active trial.
    if env.exists() and not (env / ".ready").exists():
        if selected() == python:
            raise ValueError("正在使用的环境不完整")
        shutil.rmtree(env)
    if not (env / ".ready").exists():
        run(["uv", "venv", "--python", "3.12", str(env)], timeout=65)
        config = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
        deps = [d for d in config["dependencies"] if not d.startswith("harbor")]
        run(
            [
                "uv",
                "pip",
                "install",
                "--python",
                str(python),
                "harbor[modal,daytona,e2b,gke] @ " + archive.as_uri(),
                *deps,
            ],
            timeout=500,
        )
    run(["uv", "pip", "check", "--python", str(python)])
    info = run(
        [
            str(python),
            "-c",
            """from pathlib import Path
import inspect
from importlib.metadata import version
from theseus.agent import WorkbenchAgent
from harbor.agents.base import BaseAgent
from harbor.agents.factory import AgentFactory
from harbor.environments.factory import EnvironmentFactory
from harbor.models.task.task import Task
from harbor.tasks.client import TaskClient
from harbor.registry.client.package import PackageDatasetClient
from theseus.server import app
assert Task(Path('examples/harbor/order-rollup')).name=='order-rollup'
assert len(AgentFactory.registered_names()) >= 2
assert len(EnvironmentFactory.registered_names()) >= 2
assert 'environment' in inspect.signature(BaseAgent.run).parameters
print(version('harbor'))""",
        ],
        timeout=75,
    )
    help_text = run([str(env / "bin/harbor"), "run", "--help"], timeout=60)
    for flag in ("--no-force-build", "--delete", "--override-cpus"):
        if flag not in help_text:
            raise RuntimeError(f"上游 Harbor 缺少必需参数 {flag}")
    (env / ".ready").touch()
    return dict(sha=sha, directory=name, version=info.splitlines()[-1], installed=time.time())


def prune():
    """Keep only active + previous upstream environments and tarballs to prevent disk leaks."""
    keep_dirs = set()
    keep_shas = set()
    for meta_file in ("active.json", "previous.json"):
        meta = read(CACHE / meta_file, {}) or {}
        if meta.get("directory"):
            keep_dirs.add(meta["directory"])
        if meta.get("sha"):
            keep_shas.add(meta["sha"])
    running_dir = Path(sys.executable).parent.parent.name
    keep_dirs.add(running_dir)
    if not CACHE.is_dir():
        return
    for entry in CACHE.iterdir():
        name = entry.name
        if entry.is_dir() and re.fullmatch(r"[a-f0-9]{40}-[a-f0-9]{12}", name):
            if name not in keep_dirs:
                shutil.rmtree(entry, ignore_errors=True)
        elif entry.is_file() and name.startswith("harbor-") and name.endswith((".tar.gz", ".part")):
            sha = name[len("harbor-") :].split(".")[0]
            if sha not in keep_shas:
                with suppress(OSError):
                    entry.unlink()


def check():
    os.umask(0o077)
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (CACHE / "check.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return status()
        result = dict(checked=time.time(), state="checking", pid=os.getpid())
        save(CACHE / REPORT, result)
        try:
            sha = head()
            result.update(latest=sha)
            old = status()["active"]
            if (
                old.get("directory") == environment_key(sha)
                and (CACHE / old["directory"] / ".ready").is_file()
                and (CACHE / old["directory"] / "bin/harbor").is_file()
            ):
                result.update(state="current")
            else:
                save(CACHE / REPORT, dict(result, state="installing"))
                active = install(sha)
                if old:
                    save(CACHE / "previous.json", old)
                save(CACHE / "active.json", active)
                prune()
                with suppress(Exception):
                    from .cache import HEALTH_CACHE
                    from .harbor_bridge import invalidate

                    HEALTH_CACHE.invalidate()
                    invalidate()
                result.update(state="updated")
        except BaseException as exc:
            result.update(
                state="fallback",
                error=str(exc).replace(str(Path.home()), "~")[:260] or type(exc).__name__,
            )
            if isinstance(exc, (KeyboardInterrupt, SystemExit)):
                save(CACHE / REPORT, dict(result, finished=time.time()))
                raise
        finally:
            result.pop("pid", None)
            save(CACHE / REPORT, dict(result, finished=time.time()))
        return status()


def check_async():
    """Start an upstream check in a daemon thread if one is not already running."""
    global _BG_THREAD
    with _BG_LOCK:
        if _BG_THREAD is not None and _BG_THREAD.is_alive():
            return status()
        CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
        prev = read(CACHE / REPORT, {}) or {}
        save(
            CACHE / REPORT,
            dict(prev, checked=time.time(), state="checking", pid=os.getpid()),
        )
        t = threading.Thread(target=check, name="theseus-upstream", daemon=True)
        _BG_THREAD = t
        t.start()
    return status()


if __name__ == "__main__":
    if "--check" in sys.argv:
        response = check()
        print(
            "Harbor",
            response["state"],
            response.get("active", {}).get("sha", "bootstrap")[:12],
            response.get("error", ""),
            file=sys.stderr,
        )
    print(selected())
