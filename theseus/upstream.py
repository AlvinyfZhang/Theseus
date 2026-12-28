"""Install the official default branch per commit, without mutating a running environment."""

import fcntl
import hashlib
import os
import re
import shutil
import subprocess
import sys
import time
import tomllib
from pathlib import Path

from .tasks import ROOT, read, save

REMOTE = "https://github.com/harbor-framework/harbor.git"
CACHE = ROOT / ".theseus" / "upstream"
REPORT = "status.json"


def status():
    info = read(CACHE / REPORT, {})
    return {**info, "active": read(CACHE / "active.json", {}), "remote": REMOTE}


def selected():
    data = read(CACHE / "active.json", {})
    name = data.get("directory", "")
    if re.fullmatch(r"[a-f0-9]{40}-[a-f0-9]{12}", name):
        python = CACHE / name / "bin/python"
        if python.is_file():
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
        ["git", "-c", "credential.helper=", "ls-remote", "--symref", REMOTE, "HEAD"], timeout=18
    )
    match = re.search(r"^([a-f0-9]{40})\s+HEAD$", value, re.M)
    if not match:
        raise ValueError("无法读取上游默认分支")
    return match[1]


def environment_key(sha):
    config = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    return (
        sha
        + "-"
        + hashlib.sha256(
            repr((config["dependencies"], config["optional-dependencies"])).encode()
        ).hexdigest()[:12]
    )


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
from importlib.metadata import version
from theseus.agent import WorkbenchAgent
from harbor.models.task.task import Task
from harbor.tasks.client import TaskClient
from harbor.registry.client.package import PackageDatasetClient
from theseus.server import app
assert Task(Path('examples/harbor/order-rollup')).name=='order-rollup'
print(version('harbor'))""",
        ],
        timeout=75,
    )
    run([str(env / "bin/harbor"), "run", "--help"], timeout=60)
    (env / ".ready").touch()
    return dict(sha=sha, directory=name, version=info.splitlines()[-1], installed=time.time())


def check():
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (CACHE / "check.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return status()
        result = dict(checked=time.time(), state="checking")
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
                result.update(state="updated")
        except Exception as exc:
            result.update(state="fallback", error=str(exc).replace(str(Path.home()), "~")[:260])
        save(CACHE / REPORT, dict(result, finished=time.time()))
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
