"""Resolve Docker for child processes without changing the user's default context."""

import fcntl
import os
import platform
import shutil
import subprocess
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from importlib.metadata import version
from pathlib import Path

from .cache import HEALTH_CACHE
from .tasks import HOME, IMAGE, ROOT

_lock = threading.Lock()


def output(args, env=None, timeout=7, merge_stderr=False):
    try:
        result = subprocess.run(args, env=env, capture_output=True, text=True, timeout=timeout)
        if result.returncode != 0:
            return ""
        text = (result.stdout + "\n" + result.stderr) if merge_stderr else result.stdout
        return text.strip() or (result.stderr.strip() if not merge_stderr else "")
    except (OSError, subprocess.TimeoutExpired):
        return ""


def colima_profile():
    base = Path.home() / ".colima"
    for name in (os.getenv("THESEUS_COLIMA", ""), "agent-bench", "default", "theseus"):
        if name and (base / name / "colima.yaml").is_file():
            return name
    return "theseus"


def environment():
    env = dict(os.environ)
    env.update(
        HARBOR_TELEMETRY="0",
        LITELLM_LOCAL_MODEL_COST_MAP="True",
        PYTHONPATH=str(ROOT),
        PYTHONUNBUFFERED="1",
        NO_COLOR="1",
        PYTHONUTF8="1",
    )
    if not (env.get("DOCKER_HOST") or env.get("DOCKER_CONTEXT")):
        sock = Path.home() / ".colima" / colima_profile() / "docker.sock"
        if sock.is_socket() and not Path("/var/run/docker.sock").is_socket():
            env["DOCKER_HOST"] = "unix://" + str(sock)
    compose = shutil.which("docker-compose")
    if compose and not output(["docker", "compose", "version"], env):
        docker_dir = HOME / "docker"
        plugin = docker_dir / "cli-plugins/docker-compose"
        plugin.parent.mkdir(parents=True, exist_ok=True)
        if not plugin.exists():
            with suppress(FileExistsError):
                plugin.symlink_to(compose)
        # Preserve existing Docker registry auth config when pointing DOCKER_CONFIG to HOME/docker.
        user_cfg = Path.home() / ".docker" / "config.json"
        local_cfg = docker_dir / "config.json"
        if user_cfg.is_file() and not local_cfg.exists():
            with suppress(OSError):
                local_cfg.symlink_to(user_cfg)
        if not env.get("DOCKER_HOST"):
            url = output(
                ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], env
            )
            if url.startswith("unix://"):
                env["DOCKER_HOST"] = url
                env.pop("DOCKER_CONTEXT", None)
        env["DOCKER_CONFIG"] = str(docker_dir)
    return env


def docker_info(env):
    return output(["docker", "info", "--format", "{{.ServerVersion}}"], env)


def image_id(env):
    return output(["docker", "image", "inspect", IMAGE, "--format", "{{.Id}}"], env)


def health(force: bool = False):
    if not force:
        cached = HEALTH_CACHE.get()
        if cached is not None:
            return cached
    from . import upstream

    env = environment()
    probes = {
        "docker": lambda: docker_info(env),
        "compose": lambda: output(["docker", "compose", "version"], env),
        "image": lambda: image_id(env),
        "codex": lambda: output(["codex", "--version"]),
        "status": lambda: output(["codex", "login", "status"], merge_stderr=True),
        "claude": lambda: output(["claude", "--version"]),
    }
    results = {}
    with ThreadPoolExecutor(max_workers=len(probes)) as pool:
        futs = {k: pool.submit(fn) for k, fn in probes.items()}
        for k, fut in futs.items():
            try:
                results[k] = fut.result(timeout=8)
            except Exception:
                results[k] = ""
    up = upstream.status()
    data = dict(
        docker=results["docker"],
        compose=results["compose"],
        image=results["image"],
        harbor=up["active"].get("version") or version("harbor"),
        harbor_state=up.get("state") or "",
        harbor_sha=(up["active"].get("sha") or "")[:12],
        harbor_restart=up.get("restart_recommended", False),
        codex=results["codex"],
        chatgpt="using ChatGPT" in results["status"],
        claude=results["claude"],
        switch=Path("/Applications/CC Switch.app").exists(),
        colima=colima_profile() if shutil.which("colima") else "",
        folder=str(HOME),
    )
    return HEALTH_CACHE.set(data)


def prepare():
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    with _lock, (HOME / "prepare.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        env = environment()
        if (
            not docker_info(env)
            and shutil.which("colima")
            and not (os.getenv("DOCKER_HOST") or os.getenv("DOCKER_CONTEXT"))
        ):
            name = colima_profile()
            cmd = ["colima", "start", name, "--activate=false", "--ssh-config=false"]
            if (Path.home() / ".colima" / name / "colima.yaml").exists():
                cmd += ["--save-config=false"]
            output(cmd, timeout=180)
            env = environment()
        if not docker_info(env) or not output(["docker", "compose", "version"], env):
            raise ValueError("请启动 Docker 并安装 Docker Compose，再试一次")
        if not image_id(env):
            output(["docker", "pull", IMAGE], env, 120)
        if not image_id(env) and shutil.which("crane"):
            with tempfile.TemporaryDirectory() as scratch:
                arch = "arm64" if platform.machine() in ("arm64", "aarch64") else "amd64"
                archive = str(Path(scratch) / "python.tar")
                output(["crane", "pull", "--platform", "linux/" + arch, IMAGE, archive], env, 180)
                output(["docker", "load", "-i", archive], env, 120)
        if not image_id(env):
            raise ValueError(f"无法获取 {IMAGE}，请检查 Docker 网络后重试")
        HEALTH_CACHE.invalidate()
        return env
