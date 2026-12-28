"""On-device supervised fine-tuning. Jobs always use local, reviewed model weights."""

import json
import math
import os
import random
import re
import signal
import subprocess
import sys
import time
from typing import Literal

from fastapi import APIRouter
from pydantic import Field

from . import bench, tasks
from .extension import MODELS, PY, Contract, child, job_path, new_job
from .tasks import read, save

router = APIRouter(prefix="/api/finetune")


class Config(Contract):
    name: str = Field(min_length=1, max_length=80)
    model: str = Field(default="qwen-small", pattern=r"^[a-z0-9][a-z0-9._-]{0,60}$")
    method: Literal["lora", "dora"] = "lora"
    iters: int = Field(default=10, ge=1, le=50000)
    layers: int = Field(default=2, ge=1, le=128)
    batch: int = Field(default=1, ge=1, le=32)
    length: int = Field(default=512, ge=32, le=8192)
    rate: float = Field(default=0.0001, gt=0, le=0.1)
    cutoff: float = Field(default=10, ge=0, le=1000)
    source: Literal["approved", "local", "demo"] = "approved"
    data: str = Field(default="", max_length=8000000)
    minimum: int = Field(default=4, ge=1, le=5)
    category: str = Field(default="", max_length=50)
    allow: bool = False


def prepare(spec):
    if spec.source == "demo":
        data = [
            dict(
                messages=[
                    dict(role="user", content=f"仅返回 {x} 加 {y} 的和"),
                    dict(role="assistant", content=str(x + y)),
                ]
            )
            for x in range(3, 7)
            for y in range(1, 5)
        ]
    elif spec.source == "approved":
        data = list(bench._training("sft", spec.minimum, spec.category))
    else:
        if not spec.allow:
            raise ValueError("请确认训练数据有使用授权且已脱敏")
        data = [json.loads(row) for row in spec.data.splitlines() if row.strip()]
    unique = {}
    for entry in data:
        m = entry.get("messages") if isinstance(entry, dict) else None
        if (
            not isinstance(m, list)
            or len(m) < 2
            or not all(
                isinstance(x, dict)
                and x.get("role") in ("user", "assistant", "system")
                and isinstance(x.get("content"), str)
                and x["content"].strip()
                for x in m
            )
            or m[-1]["role"] != "assistant"
        ):
            raise ValueError("需提供含 messages 的 SFT JSONL，末条应为 assistant")
        key = json.dumps(m[:-1], ensure_ascii=False, sort_keys=True)
        if key in unique and unique[key]["messages"][-1] != m[-1]:
            raise ValueError("同一输入有冲突标签，请先仲裁")
        if re.search(r"(?i)(?:sk-|bearer |ghp_)[a-z0-9_-]{12,}", json.dumps(m)):
            raise ValueError("发现疑似凭据，已停止")
        unique[key] = dict(messages=[dict(role=x["role"], content=x["content"]) for x in m])
    rows = list(unique.values())
    if len(rows) < 5:
        raise ValueError("去重后至少需要 5 条授权样本")
    random.Random(42).shuffle(rows)
    test = max(1, len(rows) // 5)
    if spec.batch > min(test, len(rows) - test):
        raise ValueError("批大小不能超过验证集样本数")
    return rows[test:], rows[:test]


def get_job(key):
    p = job_path("finetune", key)
    if not (p / "status.json").is_file():
        raise ValueError("未找到训练版本")
    return p


def base(name):
    p = MODELS / name
    if (
        not p.is_dir()
        or p.is_symlink()
        or not (p / "config.json").is_file()
        or not list(p.glob("*.safetensors"))
        or any(x.is_symlink() or x.suffix in (".py", ".pkl", ".bin") for x in p.rglob("*"))
    ):
        raise ValueError("未找到可信的本地 MLX safetensors 模型")
    return p


@router.post("/jobs")
def start(body: Config):
    base(body.model)
    if not PY.is_file() or sys.platform != "darwin":
        raise ValueError("MLX 需在 Apple 芯片 Mac 上准备本地扩展")
    train, valid = prepare(body)
    folder = new_job("finetune")
    for name, rows in [("train", train), ("valid", valid)]:
        (folder / (name + ".jsonl")).write_text(
            "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in rows)
        )
    save(
        folder / "status.json",
        dict(
            id=folder.name,
            config=body.model_dump(exclude={"data", "allow"}),
            status="queued",
            train=len(train),
            valid=len(valid),
            created=time.time(),
        ),
    )
    child("training", folder.name)
    return dict(id=folder.name)


def series(folder):
    log = folder / "training.log"
    if not log.exists():
        return []
    rows = []
    text = re.sub(r"\x1b\[[\d;]*[A-Za-z]", "", log.read_text(errors="replace"))
    for step, kind, loss in re.findall(
        r"(?m)^[ \t]*(\d+)[ \t]+(val[ \t]+)?([0-9]+\.[0-9]+)(?:\s|$)", text
    ):
        rows.append(dict(step=int(step), kind="valid" if kind else "train", loss=float(loss)))
    for k, metric, v in re.findall(
        r"Iter\s+(\d+):\s+(Train loss|Val loss|Validation loss)\s+([\d\.e+-]+)",
        log.read_text(errors="replace"),
    ):
        if math.isfinite(float(v)):
            rows.append(
                dict(
                    step=int(k),
                    kind="train" if metric.startswith("Train") else "valid",
                    loss=float(v),
                )
            )
    return rows[-1000:]


def details(folder):
    log = folder / "training.log"
    state = read(folder / "status.json")
    return dict(
        state,
        points=series(folder),
        path=str(folder / "adapters"),
        log=re.sub(r"\x1b\[[\d;]*[A-Za-z]", "", log.read_text(errors="replace")[-2500:])
        if log.exists()
        else "",
    )


@router.get("/jobs")
def versions():
    return sorted(
        [details(p.parent) for p in (tasks.HOME / "finetune").glob("*/status.json")],
        key=lambda x: x["created"],
        reverse=True,
    )


@router.post("/jobs/{key}/stop")
def stop(key: str):
    (get_job(key) / "stop").touch()
    return dict(ok=True)


class Prompt(Contract):
    prompt: str = Field(min_length=1, max_length=8000)
    limit: int = Field(default=128, ge=1, le=1024)
    adapter: bool = True


def generation(key, prompt):
    folder = get_job(key)
    spec = read(folder / "status.json")
    if prompt.adapter and spec["status"] != "passed":
        raise ValueError("仅可加载通过验证的适配器")
    args = [
        str(PY),
        str(tasks.ROOT / "tools/generate.py"),
        str(base(spec["config"]["model"])),
        str(folder / "adapters") if prompt.adapter else "",
        str(prompt.limit),
    ]
    p = subprocess.run(
        args,
        input=prompt.prompt,
        capture_output=True,
        text=True,
        timeout=240,
        env=dict(os.environ, HF_HUB_OFFLINE="1"),
    )
    if p.returncode:
        raise ValueError("推理失败，请检查本地模型和内存")
    return json.loads(p.stdout.strip().splitlines()[-1])


@router.post("/jobs/{key}/generate")
def generate(key: str, body: Prompt):
    return generation(key, body)


def execute(folder):
    import fcntl

    row = read(folder / "status.json")

    def update(status, **data):
        row.update(status=status, **data)
        save(folder / "status.json", row)

    try:
        spec = Config(**row["config"])
        with (tasks.HOME / "finetune/queue.lock").open("a") as f:
            while not (folder / "stop").exists():
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    time.sleep(0.5)
            if (folder / "stop").exists():
                return update("cancelled")
            args = [
                str(PY),
                "-u",
                "-m",
                "mlx_lm",
                "lora",
                "--train",
                "--model",
                str(base(spec.model)),
                "--data",
                str(folder),
                "--adapter-path",
                str(folder / "adapters"),
                "--mask-prompt",
                "--fine-tune-type",
                spec.method,
                "--num-layers",
                str(spec.layers),
                "--batch-size",
                str(spec.batch),
                "--max-seq-length",
                str(spec.length),
                "--iters",
                str(spec.iters),
                "--learning-rate",
                str(spec.rate),
                "--steps-per-report",
                "1",
                "--steps-per-eval",
                str(max(1, min(50, spec.iters // 4))),
                "--save-every",
                str(min(spec.iters, 100)),
                "--val-batches",
                str(max(1, min(row["valid"] // spec.batch, 20))),
            ]
            with (folder / "training.log").open("ab") as out:
                p = subprocess.Popen(
                    args,
                    stdout=out,
                    stderr=subprocess.STDOUT,
                    env=dict(os.environ, HF_HUB_OFFLINE="1"),
                    start_new_session=True,
                )
                update("running", started=time.time())
                while p.poll() is None:
                    if (folder / "stop").exists():
                        os.killpg(p.pid, signal.SIGTERM)
                        p.wait(30)
                        return update("cancelled", ended=time.time())
                    time.sleep(0.5)
            vals = [p for p in series(folder) if p["kind"] == "valid"]
            if p.returncode or not vals or not (folder / "adapters/adapters.safetensors").exists():
                raise ValueError("训练未正常结束，请检查损失和日志")
            loss = vals[-1]["loss"]
            update("passed" if loss <= spec.cutoff else "blocked", loss=loss, ended=time.time())
    except Exception as exc:
        update("error", error=str(exc)[:300], ended=time.time())


if __name__ == "__main__":
    execute(get_job(sys.argv[1]))
