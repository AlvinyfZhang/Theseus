"""Private loopback endpoints for runtime profiles and disposable replay sandboxes."""

import base64
import importlib.util
import re
import shlex
import time
import uuid
from pathlib import Path
from typing import Literal

from fastapi import APIRouter
from pydantic import Field

from . import engine
from .lab_runtime import CLOUD, Model, Profile, cloud_ready, docker, home, memfile, profiles, target
from .tasks import digest, read, save

router = APIRouter(prefix="/api/lab")


def locations(job, trial):
    folder = engine.locate(job)
    if not re.fullmatch("[A-Za-z0-9_.-]{1,150}", trial) or "__" not in trial:
        raise ValueError("试验编号无效")
    task = trial.split("__")[0]
    if task not in read(folder / "manifest.json")["tasks"]:
        raise ValueError("找不到原始任务")
    raw = folder / "jobs" / job / trial
    if not raw.is_dir() or raw.is_symlink():
        raise ValueError("试验尚未创建")
    return folder, raw, target(folder) / "states" / trial, task


def details(folder, task):
    item = next(c for c in read(folder / "manifest.json")["cases"] if c["id"] == task)
    if item["version"] != digest(folder / "dataset" / task):
        raise ValueError("任务快照校验失败")
    return item


@router.get("/overview")
def overview():
    activities = []
    for f in engine.RUNS.glob("*/runtime/states/*/current.json"):
        current = read(f, {})
        activities.append(
            dict(
                job=f.parents[3].name,
                trial=f.parent.name,
                status=current.get("status"),
                step=current.get("sequence"),
                updated=f.stat().st_mtime,
                deadline=current.get("deadline"),
            )
        )
    return dict(
        profiles=list(profiles().values()),
        storage=str(home()),
        ready=cloud_ready(),
        cloud={name: bool(importlib.util.find_spec(pkg)) for name, pkg in CLOUD.items()},
        activities=sorted(activities, key=lambda r: r["updated"], reverse=True),
    )


@router.post("/profiles")
def upsert(profile: Profile):
    if profile.id in ("debug", "dialog", "auto"):
        raise ValueError("请使用新的运行方案标识")
    save(home() / "profiles" / (profile.id + ".json"), profile.model_dump())
    return profile


@router.get("/memory/{profile_id}")
def notes(profile_id: str):
    p = profiles().get(profile_id)
    if not p:
        raise ValueError("找不到运行方案")
    return read(memfile(p), [])


@router.post("/memory/{profile_id}/clear")
def reset_memory(profile_id: str):
    p = profiles().get(profile_id)
    if not p:
        raise ValueError("找不到运行方案")
    from .extension import memory_lock, persist

    with memory_lock(p) as f:
        persist(f, [])
    return {"ok": True}


def points(state):
    return [
        read(f)
        for f in sorted(
            (f for f in state.glob("*.json") if f.stem.isdigit()),
            key=lambda f: int(f.stem),
        )
    ]


def trace_steps(raw):
    trace = read(raw / "agent/trajectory.json", {})
    return [s for s in trace.get("steps", []) if s.get("source") == "agent"]


def fake_point(raw, n):
    steps = trace_steps(raw)[:n]
    return dict(
        step=n,
        created=None,
        image=None,
        commands=[
            cmd
            for s in steps
            for t in s.get("tool_calls") or []
            if isinstance(t.get("arguments"), dict)
            and isinstance((cmd := t["arguments"].get("command")), str)
        ],
    )


@router.get("/trace/{job}/{trial}")
def trace(job: str, trial: str):
    folder, raw, state, task = locations(job, trial)
    saved = points(state)
    latest = read(state / "current.json")
    if saved:
        items = [dict(step=p["step"], created=p["created"], image=p["image"]) for p in saved]
    else:
        items = [fake_point(raw, n) for n in range(len(trace_steps(raw)) + 1)]
    return dict(
        checkpoints=items,
        current=latest,
        task=task,
        locks=read(target(folder) / "images.json", {}),
        profile=read(target(folder) / "config.json", {}).get("profile"),
        archived=bool(saved),
        steps=trace_steps(raw),
    )


class Prompt(Model):
    instruction: str = Field(default="", max_length=2000)


@router.post("/trace/{job}/{trial}/continue")
def proceed(job: str, trial: str, body: Prompt):
    _, _, state, _ = locations(job, trial)
    current = read(state / "current.json", {})
    if current.get("status") != "paused" or current["deadline"] <= time.time():
        raise ValueError("当前没有等待中的断点")
    save(state / "continue.json", body.model_dump())
    return dict(ok=True)


class Open(Model):
    job: str
    trial: str
    step: int = Field(ge=0, le=100)
    accept_commands: bool = False


def lookup(identity):
    if not re.fullmatch("[a-f0-9]{32}", identity):
        raise ValueError("会话编号无效")
    return home() / "sessions" / (identity + ".json")


def active(identity):
    session = read(lookup(identity))
    if not session or session["expires"] < time.time():
        raise ValueError("回放沙箱已过期，请重新打开")
    cid = session["container"]
    if (
        not re.fullmatch("[a-f0-9]{64}", cid)
        or docker("inspect", "--format", '{{index .Config.Labels "theseus.session"}}', cid)
        != identity
    ):
        raise ValueError("回放沙箱已关闭")
    return session


def shell(session, command, as_root=False):
    # The container has no host mounts, network, Docker socket, or runner credentials.
    uid = "0" if as_root else str(session["uid"]) + ":" + str(session["uid"])
    inner = "timeout -k 1 20 sh -c " + shlex.quote(command) + " 2>&1 | head -c 16000; echo"
    return docker("exec", "-u", uid, session["container"], "sh", "-c", inner, timeout=26)


@router.post("/sessions")
def start(body: Open):
    folder, raw, state, task = locations(body.job, body.trial)
    meta = details(folder, task)
    saved = points(state)
    if saved:
        point = next((p for p in saved if p["step"] == body.step), None)
        if not point:
            raise ValueError("检查点不存在")
        image = point["image"]
        agent_state = point["state"]
    else:
        if not body.accept_commands:
            raise ValueError("此试验没有检查点，请确认是否按记录重建")
        if body.step > len(trace_steps(raw)):
            raise ValueError("指定步骤不存在")
        import tomllib

        cfg = tomllib.loads((folder / "dataset" / task / "task.toml").read_text())
        image = read(target(folder) / "images.json", {}).get(task)
        if not image and cfg.get("environment", {}).get("docker_image") == "python:3.12-slim":
            image = read(folder / "state.json", {}).get("image")
        agent_state = dict(
            sequence=body.step, variables={}, events=[], history="", dialogue=[], notes=[], uid=1001
        )
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image or ""):
        raise ValueError("本机没有记录可重建的镜像，请选用检查点方案重新评测")
    identity = uuid.uuid4().hex
    uid = agent_state["uid"]
    cid = docker(
        "run",
        "-d",
        "--rm",
        "--pull=never",
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "SETUID",
        "--cap-add",
        "SETGID",
        "--cap-add",
        "CHOWN",
        "--security-opt",
        "no-new-privileges",
        "--memory",
        "512m",
        "--cpus",
        "1",
        "--pids-limit",
        "96",
        "--label",
        "theseus.session=" + identity,
        "--user",
        "0",
        "--entrypoint",
        "/bin/sh",
        image,
        "-c",
        "sleep 900",
    )
    session = dict(
        id=identity,
        container=cid,
        uid=uid,
        created=time.time(),
        expires=time.time() + 899,
        verified=False,
        **body.model_dump(),
        state=agent_state,
        initialized=bool(saved),
        task=task,
        log=[],
    )
    try:
        shell(
            session,
            f'for f in /tmp/answer.txt /tmp/dialogue.json; do if [ -f "$f" ]; then chown -h {uid}:{uid} "$f"; fi; done',
            True,
        )
        if not saved:
            for cmd in fake_point(raw, body.step)["commands"]:
                out = shell(session, cmd)
                agent_state["history"] += f"\n$ {cmd}\n{out}"
                session["log"].append(dict(command=cmd, output=out))
            if (meta["rule"] != "native" or meta.get("text_answer")) and body.step:
                answer = trace_steps(raw)[body.step - 1]["message"]
                payload = base64.b64encode(answer.encode()).decode()
                shell(session, "echo " + payload + " | base64 -d > /tmp/answer.txt")
        save(lookup(identity), session)
        return dict(id=identity, expires=session["expires"], log=session["log"])
    except Exception:
        docker("rm", "-f", cid)
        raise


class Command(Model):
    command: str = Field(min_length=1, max_length=16000)


@router.post("/sessions/{identity}/exec")
def run(identity: str, body: Command):
    session = active(identity)
    out = shell(session, body.command)
    session["log"].append(dict(command=body.command, output=out))
    session["log"] = session["log"][-30:]
    session["state"]["history"] += f"\n人工调试\n$ {body.command}\n{out}\n"
    save(lookup(identity), session)
    return dict(output=out)


@router.post("/sessions/{identity}/verify")
def verify(identity: str):
    session = active(identity)
    path = engine.locate(session["job"]) / "dataset" / session["task"] / "tests"
    details(engine.locate(session["job"]), session["task"])
    cid = session["container"]
    if not (path / "test.sh").exists():
        raise ValueError("原始任务缺少 tests/test.sh")
    session["verified"] = True
    save(lookup(identity), session)
    shell(session, "mkdir -p /logs/verifier /tests; rm -f /logs/verifier/reward.{txt,json}", True)
    import shutil
    import tempfile

    with tempfile.TemporaryDirectory() as scratch:
        source = Path(scratch) / "tests"
        shutil.copytree(path, source)
        for f in source.rglob("*"):
            f.chmod(0o755 if f.is_dir() or f.stat().st_mode & 0o111 else 0o644)
        docker("cp", str(source) + "/.", cid + ":/tests")
    result = shell(
        session,
        "rm -f /logs/verifier/reward.txt /logs/verifier/reward.json; bash /tests/test.sh",
        True,
    )
    value = shell(
        session,
        "cat /logs/verifier/reward.txt 2>/dev/null || cat /logs/verifier/reward.json 2>/dev/null || true",
        True,
    )
    save(
        lookup(identity).with_suffix(".review.json"),
        dict(
            trial=session["trial"],
            job=session["job"],
            step=session["step"],
            log=session["log"],
            result=result,
            reward=value,
            created=time.time(),
        ),
    )
    return dict(output=result, reward=value or "未生成奖励")


class Branch(Prompt):
    provider: Literal[
        "codex-stream",
        "codex",
        "switch-codex",
        "claude",
        "compatible",
        "ollama",
        "chatgpt",
        "mlx",
        "harbor",
    ] = "codex-stream"
    model: str = Field(default="", max_length=100)
    harbor_agent: str = Field(default="", max_length=120)
    harbor_env: str = Field(default="", max_length=40)
    account: str = Field(default="", max_length=32)
    connection: str = Field(default="", max_length=64)


@router.post("/sessions/{identity}/resume")
def branch(identity: str, body: Branch):
    session = active(identity)
    if session["verified"]:
        raise ValueError("已载入判分脚本，避免答案泄露，请重新打开干净检查点再分支")
    folder = engine.locate(session["job"])
    orig = read(folder / "manifest.json", {}) or {}
    cfg = read(target(folder) / "config.json", {})
    profile = cfg.get("selected") or "debug"
    identifier = uuid.uuid4().hex
    spec = engine.Request(
        name="检查点续跑 · " + session["task"],
        provider=body.provider,
        harbor_agent=body.harbor_agent or orig.get("harbor_agent", ""),
        harbor_env=body.harbor_env or orig.get("harbor_env", ""),
        account=body.account or orig.get("account", ""),
        connection=body.connection or orig.get("connection", ""),
        model=body.model,
        source=session["job"],
        tasks=[session["task"]],
        runtime=profile,
        branch=identifier,
        parallel=1,
    )
    engine.validate(spec)
    tag = "theseus-branch:" + identifier
    image = docker(
        "commit",
        "--change",
        "ENTRYPOINT []",
        "--change",
        "LABEL theseus.session=closed",
        session["container"],
        tag,
    )
    session["state"]["history"] += "\n继续执行：" + body.instruction
    branch_file = home() / "branches" / (identifier + ".json")
    save(
        branch_file,
        dict(
            job=session["job"],
            task=session["task"],
            image=image,
            tag=tag,
            state=session["state"],
            initialized=session["initialized"],
        ),
    )
    try:
        return dict(id=engine.enqueue(spec))
    except Exception:
        branch_file.unlink(missing_ok=True)
        try:
            docker("rmi", "-f", tag)
        except ValueError:
            pass
        raise


@router.post("/sessions/{identity}/close")
def close(identity: str):
    session = active(identity)
    docker("rm", "-f", session["container"])
    lookup(identity).unlink(missing_ok=True)
    return dict(ok=True)
