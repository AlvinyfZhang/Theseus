"""Optional model assets live outside version control."""

import fcntl
import json
import os
import re
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import tasks
from .lab_runtime import memfile, profiles
from .tasks import ROOT, read, save

router = APIRouter(prefix="/api/ext")
EXT = ROOT / ".theseus/ext"
PY = EXT / "ai/bin/python"
MEM = EXT / "memory"
MODELS = EXT / "models"


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


def job_path(kind, key):
    if not re.fullmatch("[a-f0-9]{12}", key):
        raise ValueError("记录 ID 无效")
    return tasks.HOME / kind / key


def new_job(kind):
    p = job_path(kind, uuid.uuid4().hex[:12])
    p.mkdir(mode=0o700, parents=True)
    return p


def child(module, *args):
    return subprocess.Popen(
        [sys.executable, "-m", "theseus." + module, *args],
        cwd=ROOT,
        env={**os.environ, "THESEUS_HOME": str(tasks.HOME)},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )


@router.get("/status")
def capabilities():
    return dict(
        ready=PY.exists(),
        memory=(MEM / "model_quint8_avx2.onnx").is_file(),
        ocr=(EXT / "ocr").exists(),
        models=[
            p.name
            for p in MODELS.glob("*")
            if (p / "config.json").is_file() and list(p.glob("*.safetensors"))
        ],
        setup=read(EXT / "setup.json", {}),
    )


@router.post("/setup")
def setup():
    data = read(EXT / "setup.json", {})
    if data.get("running") and time.time() - data.get("at", 0) < 1200:
        return data
    save(EXT / "setup.json", dict(running=True, at=time.time()))
    child("extension")
    return {"running": True}


def provisions():
    EXT.mkdir(parents=True, exist_ok=True)

    def run(*args):
        with (EXT / "setup.log").open("ab") as f:
            subprocess.run(
                args, cwd=ROOT, stdout=f, stderr=subprocess.STDOUT, check=True, timeout=900
            )

    def get(repo, revision, src, dest):
        if dest.exists() and dest.stat().st_size:
            return
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".partial")
        run(
            "curl",
            "-q",
            "--proto",
            "=https",
            "-fsSL",
            "--retry",
            "2",
            f"https://huggingface.co/{repo}/resolve/{revision}/{src}",
            "-o",
            str(tmp),
        )
        tmp.replace(dest)

    if not PY.exists():
        run("uv", "venv", "--python", "3.12", str(EXT / "ai"))
    deps = [
        "onnxruntime==1.32.0",
        "numpy==2.5.5",
        "tokenizers==0.23.3",
        "Pillow==13.0.0",
        "pymupdf==2.3",
    ]
    if sys.platform == "darwin":
        deps.append("mlx-lm==0.32.2")
        run("swiftc", "-O", "tools/ocr.swift", "-o", str(EXT / "ocr"))
    run("uv", "pip", "install", "--python", str(PY), *deps)
    for name in ["onnx/model_quint8_avx2.onnx", "tokenizer.json", "README.md"]:
        get(
            "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
            "e8f8c211226b894fcb81acc59f3b34ba3efd5f42",
            name,
            MEM / Path(name).name,
        )
    if sys.platform == "darwin":
        for name in [
            "README.md",
            "added_tokens.json",
            "config.json",
            "merges.txt",
            "model.safetensors.index.json",
            "special_tokens_map.json",
            "tokenizer.json",
            "tokenizer_config.json",
            "vocab.json",
            "model.safetensors",
        ]:
            get(
                "mlx-community/Qwen2.5-0.5B-Instruct-4bit",
                "a5339a4131f135d0fdc6a5c8b5bbed2753bbe0f3",
                name,
                MODELS / "qwen-small" / name,
            )


def embed(texts):
    if not texts:
        return []
    if not PY.exists() or not (MEM / "model_quint8_avx2.onnx").is_file():
        raise ValueError("请先准备本地语义模型")
    p = subprocess.run(
        [str(PY), str(ROOT / "tools/embed.py"), str(MEM)],
        input=json.dumps(texts),
        text=True,
        capture_output=True,
        timeout=120,
    )
    if p.returncode:
        raise ValueError("本地语义向量生成失败，请检查扩展安装")
    return json.loads(p.stdout)


@contextmanager
def memory_lock(p):
    f = memfile(p)
    f.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with f.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield f


def records(f, days):
    rows = read(f.with_suffix(".vectors.json"), [])
    old = {r["text"]: r for r in rows}
    now = time.time()
    return [
        old.get(t, dict(id=uuid.uuid4().hex[:12], text=t, at=now, source="manual"))
        for t in read(f, [])
        if t and now - old.get(t, {}).get("at", now) < days * 86400
    ]


def persist(f, rows):
    save(f.with_suffix(".vectors.json"), rows)
    save(f, [r["text"] for r in rows])


def similarity(a, b):
    return sum(x * y for x, y in zip(a, b, strict=True))


def remember(p, text, source="manual"):
    note = re.sub(r"(?i)(?:bearer\s+|sk-|github_pat_|ghp_)\S{8,}", "[redacted]", text.strip())[
        :1000
    ]
    if not note:
        return
    with memory_lock(p) as f:
        rows = records(f, p.ttl_days)
        match = next((r for r in rows if r["text"] == note), None)
        vector = embed([note])[0] if p.semantic else None
        if vector and not match:
            match = next(
                (r for r in rows if r.get("vector") and similarity(vector, r["vector"]) > 0.985),
                None,
            )
        if match:
            rows.remove(match)
        rows.append(
            dict(
                id=match["id"] if match else uuid.uuid4().hex[:12],
                text=note,
                vector=vector,
                source=source,
                at=time.time(),
            )
        )
        persist(f, rows[-p.max_notes :])


def hybrid(query, content, cosine):
    from .evidence import terms

    q = set(terms(query))
    overlap = q & set(terms(content))
    # Saturate the lexical bonus so exact matches keep a score of one.
    return round(min(1.0, cosine + 0.21 * len(overlap) / max(1, len(q) ** 0.5)), 5)


def search_batch(p, questions, limit=None):
    with memory_lock(p) as f:
        rows = records(f, p.ttl_days)
        if not rows:
            persist(f, [])
            return [[] for _ in questions]
        missing = [r for r in rows if not r.get("vector")]
        vectors = embed([r["text"] for r in missing] + questions)
        for r, v in zip(missing, vectors[: len(missing)], strict=True):
            r["vector"] = v
        persist(f, rows)
    result = []
    for query, vector in zip(questions, vectors[len(missing) :], strict=True):
        matches = [
            dict(
                id=r["id"],
                source=r["source"],
                text=r["text"],
                at=r["at"],
                score=hybrid(query, r["text"], similarity(vector, r["vector"])),
            )
            for r in rows
        ]
        result.append(
            [
                r
                for r in sorted(matches, key=lambda r: -r["score"])
                if r["score"] >= p.min_relevance
            ][: limit or p.recall_k]
        )
    return result


class Memo(Contract):
    text: str = Field(default="", max_length=1000)
    action: str = Field(pattern=r"^(save|search|delete|list)$")
    key: str = ""


@router.post("/memory/{profile}")
def memory(profile: str, body: Memo):
    p = profiles().get(profile)
    if not p:
        raise ValueError("运行方案不存在")
    if body.action in ("search", "save") and not body.text:
        raise ValueError("请填写内容")
    if body.action == "search":
        return search_batch(p, [body.text])[0]
    if body.action == "save":
        remember(p, body.text)
    with memory_lock(p) as f:
        rows = records(f, p.ttl_days)
        if body.action == "delete":
            rows = [r for r in rows if r["id"] != body.key]
        persist(f, rows)
        return [{k: v for k, v in r.items() if k != "vector"} for r in rows[::-1]]


if __name__ == "__main__":
    try:
        provisions()
        save(EXT / "setup.json", dict(running=False, at=time.time()))
    except Exception as e:
        save(
            EXT / "setup.json",
            dict(
                running=False,
                error="安装异常，查看本机 .theseus/ext/setup.log · " + type(e).__name__,
                at=time.time(),
            ),
        )
        raise
