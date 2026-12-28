"""Resolve Docker for child processes without changing the user's default context."""

import os
import platform
import shutil
import subprocess
import tempfile
import threading
from importlib.metadata import version
from pathlib import Path

from .tasks import HOME, IMAGE, ROOT

_lock = threading.Lock()


def output(args, env=None, timeout=7):
    try:
        result = subprocess.run(args, env=env, capture_output=True, text=True, timeout=timeout)
        return (result.stdout + result.stderr).strip() if result.returncode == 0 else ""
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
        plugin = HOME / "docker/cli-plugins/docker-compose"
        plugin.parent.mkdir(parents=True, exist_ok=True)
        if not plugin.exists():
            try:
                plugin.symlink_to(compose)
            except FileExistsError:
                pass
        if not env.get("DOCKER_HOST"):
            url = output(
                ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], env
            )
            if url.startswith("unix://"):
                env["DOCKER_HOST"] = url
                env.pop("DOCKER_CONTEXT", None)
        env["DOCKER_CONFIG"] = str(HOME / "docker")
    return env


def docker_info(env):
    return output(["docker", "info", "--format", "{{.ServerVersion}}"], env)


def image_id(env):
    return output(["docker", "image", "inspect", IMAGE, "--format", "{{.Id}}"], env)


def health():
    from . import upstream

    env = environment()
    status = output(["codex", "login", "status"])
    return dict(
        docker=docker_info(env),
        compose=output(["docker", "compose", "version"], env),
        image=image_id(env),
        harbor=upstream.status()["active"].get("version") or version("harbor"),
        codex=output(["codex", "--version"]),
        chatgpt="using ChatGPT" in status,
        claude=output(["claude", "--version"]),
        switch=Path("/Applications/CC Switch.app").exists(),
        colima=colima_profile() if shutil.which("colima") else "",
        folder=str(HOME),
    )


def prepare():
    with _lock:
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
        return env
