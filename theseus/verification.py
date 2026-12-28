"""Offline evidence ledger. Never equate two crashes or two absent scores with parity."""

import json
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

from fastapi import APIRouter
from pydantic import Field

from . import extension, importers, runtime, tasks, upstream
from .tasks import read, save

router = APIRouter(prefix="/api/verification")


def root():
    return tasks.HOME / "official"


def scores(directory):
    files = list(directory.glob("*/result.json"))
    if len(files) != 1:
        result = read(directory / "result.json", {})
        return None, "无独立结果" if result.get("finished_at") else "待执行或运行中"
    data = read(files[0], {})
    error = data.get("exception_info")
    if error:
        return None, str(error.get("exception_message") or error.get("exception_type"))[-290:]
    rewards = (data.get("verifier_result") or {}).get("rewards")
    if not rewards or not data.get("reward_valid", True):
        return None, "无有效奖励"
    return rewards, json.dumps(rewards, ensure_ascii=False, sort_keys=True)


def _primary_reward(rewards):
    if not isinstance(rewards, dict) or not rewards:
        return None
    val = rewards.get("reward", next(iter(rewards.values())) if len(rewards) == 1 else None)
    return float(val) if isinstance(val, (int, float)) and not isinstance(val, bool) else None


def evidence(bundle, task, token):
    a, left = scores(root() / (token + "-source"))
    b, right = scores(root() / (token + "-tasks"))
    nop_rewards, _ = scores(root() / (token + "-nop"))
    actual = tasks.HOME / "imports" / bundle["uid"]
    files = [
        f
        for f in (actual / "source").rglob("task.toml")
        if tasks.digest(f.parent) == task["source_dir"]
    ]
    target = actual / "tasks" / task["id"]
    unchanged = (
        bool(files)
        and tasks.digest(target) == task["digest"]
        and tasks.digest(target / "tests") == task["verifier"]
    )
    pa = _primary_reward(a)
    pnop = _primary_reward(nop_rewards)
    nop_ok = pnop is None or pnop < 1
    matched = bool(unchanged and a and b and a == b and pa is not None and pa >= 1 and nop_ok)
    reason = "源快照、转换快照及脚本已核对" if unchanged else "原文件有变化或缺失"
    if token.endswith("with-skills") or (bundle["profile"] == "skills" and token != bundle["uid"]):
        reason += "。两端额外注入原包提供的 skills 目录，判分器和解答未改。"
    return dict(
        name=task["source_id"],
        source=left,
        target=right,
        match=matched,
        note=reason,
        task=task["source_id"],
        token=token,
    )


@router.get("/report")
def report():
    results = []
    history = importers.history()
    catalog = importers.catalog()
    for source in catalog["sources"]:
        key = source["id"]
        packs = [p for p in history if p["profile"] == key and p["mode"] in ("hub", "archive")]
        meta = read(root() / "registry" / (key + ".json"), {})
        rev = meta.get("revision") or (packs[0]["revision"] if packs else "")
        items = []
        counted = set()
        for bundle in packs:
            if bundle["revision"] != rev:
                continue
            for task in bundle["tasks"]:
                uid = bundle["uid"]
                names = [uid, uid + "-with-skills"] if len(bundle["tasks"]) == 1 else []
                names.append(uid + "-" + task["digest"][:12])
                for name in names:
                    if not (root() / (name + "-source")).is_dir():
                        continue
                    row = evidence(bundle, task, name)
                    items.append(row)
                    if row["match"]:
                        counted.add(task["source_id"])
        total = meta.get("total") or (packs[0]["total"] if packs else None)
        n = len(counted)
        status = "已全部对齐" if total and n == total else "部分题目通过" if n else "尚未验证"
        desc = "统计源包与转换版同时有效、正向通过且奖励向量一致的任务。不同版本分别统计。"
        limitation = read(root() / "constraints.json", {}).get(key)
        if limitation:
            desc = limitation
        if key == "xbench":
            partial = [read(f) for f in sorted(root().glob("xbench-*.json"))]
            if partial:
                desc = (
                    "；".join(
                        f"{d['dataset']} 的标准答案和空答案判分对照一致 {d['both_match']}/{d['total']}"
                        for d in partial
                    )
                    + "。未验证联网搜索和外部裁判，不计入端到端通过数。"
                )
                total = sum(d["total"] for d in partial)
                rev = partial[0]["upstream"]
        results.append(
            dict(
                name=source["name"],
                total=total,
                measured=n,
                status=status,
                summary=desc,
                revision=rev or "需提供已授权源数据",
                results=items,
            )
        )
    return results


class Request(extension.Contract):
    uid: str = Field(pattern="^[a-f0-9]{12}$")
    trusted: bool = False


@router.post("/start")
def start(body: Request):
    if not body.trusted:
        raise ValueError("需先审阅基准包与外部依赖")
    folder = importers.directory(body.uid)
    data = read(folder / "manifest.json")
    if data["mode"] not in ("hub", "archive"):
        raise ValueError("结构化转换请使用外部参考分核对")
    if not any(t["oracle"] for t in data["tasks"]):
        raise ValueError("没有参考解，请使用外部参考提交和官方授权环境")
    if not (Path.home() / ".colima/theseus-verify/docker.sock").is_socket():
        raise ValueError("核验需要已启动的独立 Colima theseus-verify 实例")
    out = root() / ("audit-" + body.uid + ".json")
    prior = read(out, {}) or {}
    if prior.get("running"):
        import os

        pid = prior.get("pid")
        alive = False
        if isinstance(pid, int) and pid > 0:
            try:
                os.kill(pid, 0)
                alive = True
            except OSError:
                alive = False
        elif time.time() - prior.get("started", 0) < 12000:
            alive = True
        if alive:
            raise ValueError("该批次仍在核验")
    save(out, dict(running=True, started=time.time()))
    extension.child("verification", body.uid)
    return dict(message="核验已启动，遇到同版本已有有效正向结果时跳过。只验证含参考解的单步任务。")


def execute(uid):
    folder = importers.directory(uid)
    data = read(folder / "manifest.json")
    log = root() / ("audit-" + uid + ".json")
    env = runtime.environment()
    env.pop("DOCKER_CONTEXT", None)
    env.update(DOCKER_HOST="unix://" + str(Path.home() / ".colima/theseus-verify/docker.sock"))
    if data["profile"] != "deepswe":
        env["DOCKER_DEFAULT_PLATFORM"] = "linux/amd64"
    errors = []
    try:
        for task in data["tasks"]:
            if not task["oracle"]:
                continue
            name = uid + "-" + task["digest"][:12]
            left = next(
                (
                    p.parent
                    for p in (folder / "source").rglob("task.toml")
                    if tasks.digest(p.parent) == task["source_dir"]
                ),
                None,
            )
            right = folder / "tasks" / task["id"]
            if not left or tasks.digest(right) != task["digest"]:
                raise ValueError("任务快照已变化")
            importers.check_tree(left)
            importers.check_tree(right)
            for side, taskdir in [("source", left), ("tasks", right)]:
                job = name + "-" + side
                target = root() / job
                rewards, _ = scores(target)
                if rewards and rewards.get("reward", 0) >= 1:
                    continue
                if target.exists():
                    archive = root() / "archive"
                    archive.mkdir(exist_ok=True)
                    target.rename(archive / (job + "-" + uuid.uuid4().hex[:10]))
                save(
                    log,
                    dict(running=True, pid=__import__("os").getpid(), current=job, errors=errors),
                )
                if data["profile"] == "skills" and (taskdir / "environment/skills").is_dir():
                    tmp = root() / "staged" / job
                    if tmp.exists():
                        shutil.rmtree(tmp)
                    shutil.copytree(taskdir, tmp / taskdir.name)
                    taskdir = tmp / taskdir.name
                    with (taskdir / "environment/Dockerfile").open("a") as f:
                        f.write("\nCOPY skills/ /skills/\n")
                args = [
                    str(upstream.selected().with_name("harbor")),
                    "run",
                    "-p",
                    str(taskdir),
                    "-a",
                    "oracle",
                    "-n",
                    "1",
                    "--no-force-build",
                    "--delete",
                    "-y",
                    "--job-name",
                    job,
                    "-o",
                    str(root()),
                ]
                with (root() / (job + ".log")).open("w") as stream:
                    res = subprocess.run(
                        args,
                        env=env,
                        cwd=tasks.ROOT,
                        stdout=stream,
                        stderr=subprocess.STDOUT,
                        check=False,
                        timeout=12000,
                    )
                if res.returncode or not scores(target)[0]:
                    errors.append(job)
    except Exception as err:
        errors.append(str(err)[:250])
    finally:
        save(log, dict(running=False, errors=errors, finished=time.time()))


if __name__ == "__main__":
    execute(sys.argv[1])
