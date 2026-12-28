"""Reviewable source → staged Harbor tasks → local Benchmark registration."""

import asyncio
import base64
import hashlib
import io
import math
import os
import re
import shutil
import stat
import sys
import threading
import time
import tomllib
import uuid
import zipfile
from pathlib import PurePosixPath
from typing import Literal

import toml
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import importers_slides, tasks
from .importers_business import NAMES, SAMPLES, compile_records

router = APIRouter(prefix="/api/importers")
router.include_router(importers_slides.router)
lock = threading.Lock()

# The Hub resolves each dataset revision to content-addressed task dependencies.
HUB = {
    "swe": (
        "SWE-bench Verified",
        "swe-bench/swe-bench-verified",
        "保留仓库基线、问题、官方测试与环境配置",
    ),
    "swe-pro": ("SWE-bench Pro", "scale-ai/swe-bench-pro", "多语言大型仓库与原生补丁验收"),
    "terminal": (
        "Terminal-Bench 2.1",
        "terminal-bench/terminal-bench-2-1",
        "终端任务。请检查镜像架构与网络要求",
    ),
    "skills": ("SkillsBench", "benchflow/skillsbench", "保留技能目录、环境与任务脚本"),
    "nl2repo": ("NL2Repo-Bench", "nl2repobench/nl2repobench", "从自然语言构建仓库的长时任务"),
    "deepswe": ("DeepSWE 1.1", "datacurve/deep-swe-1-1", "保留独立判分环境与补丁收集设置"),
    "physician": (
        "PhysicianBench",
        "josancamon19/physician-bench",
        "社区封装。执行另需获授权的 Stanford Redivis FHIR 镜像及数据许可",
    ),
}
EXTERNAL = {
    "xbench": (
        "X-Bench · DeepSearch",
        "https://huggingface.co/datasets/xbench/DeepSearch",
        "仅接受已授权的明文 CSV / JSON。默认严格匹配，不代表官方在线检索评测",
    ),
    "clinenv": (
        "ClinEnv",
        "https://github.com/ylin766/ClinEnv/blob/main/DATASET_README.md",
        "导入获授权、去标识的 prepared case。按阶段复核可见事件与标签 F1，不含原项目多角色交互和医学本体判分",
    ),
}


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Stage(Input):
    profile: str = Field(pattern=r"^[a-z][a-z0-9-]{0,24}$")
    mode: Literal["hub", "archive", "records"]
    name: str = Field(min_length=1, max_length=64)
    dataset_ref: str = Field(default="", pattern=r"^([a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+)?$")
    revision: str = Field(default="latest", pattern=r"^[A-Za-z0-9_:.-]{1,80}$")
    offset: int = Field(default=0, ge=0, le=50000)
    limit: int = Field(default=1, ge=1, le=2000)
    payload: str = Field(default="", max_length=34_000_000)
    mapping: dict[str, str] = Field(default_factory=dict, max_length=10)


class Install(Input):
    trusted: bool = False
    as_benchmark: bool = True


class Reference(Input):
    job: str = Field(pattern=r"^[a-f0-9]{12}$")
    scores: dict[str, float] = Field(min_length=1, max_length=2000)
    tolerance: float = Field(default=1e-6, ge=0, le=1)


def root():
    return tasks.HOME / "imports"


def directory(uid):
    if not re.fullmatch("[a-f0-9]{12}", uid) or not (root() / uid / "manifest.json").is_file():
        raise ValueError("找不到转换记录")
    return root() / uid


@router.get("/catalog")
def catalog():
    return dict(
        sources=[
            dict(
                id=k,
                name=name,
                ref=ref,
                url=f"https://hub.harborframework.com/orgs/{ref.split('/')[0]}/datasets/{ref.split('/')[1]}",
                note=note,
                hub=True,
            )
            for k, (name, ref, note) in HUB.items()
        ]
        + [
            dict(id=k, name=name, ref=url, url=url, note=note, hub=False)
            for k, (name, url, note) in EXTERNAL.items()
        ],
        samples=SAMPLES,
        names=NAMES,
    )


@router.get("/history")
def history():
    items = [tasks.read(p) for p in root().glob("*/manifest.json")]
    return sorted([v for v in items if v], key=lambda r: r["created"], reverse=True)


async def hub_stage(spec, source):
    from harbor.registry.client.package import PackageDatasetClient
    from harbor.tasks.client import TaskClient

    name = spec.dataset_ref or HUB[spec.profile][1]
    ref = f"{name}@{spec.revision}"
    try:
        md = await asyncio.wait_for(PackageDatasetClient().get_dataset_metadata(ref), timeout=45)
        picked = md.task_ids[spec.offset : spec.offset + spec.limit]
        if not picked:
            raise IndexError
        results = await asyncio.wait_for(
            TaskClient().download_tasks(
                task_ids=picked,
                output_dir=source,
                export=True,
                dataset_versions=dict.fromkeys(picked, md.dataset_version_id),
            ),
            timeout=360,
        )
        if len(results.paths) != len(picked):
            raise RuntimeError("partial import")
        identity = {v.name: dict(source_id=v.get_name(), source_digest=v.ref) for v in picked}
        return name, md.version, len(md.task_ids), identity
    except IndexError as exc:
        raise ValueError("起始位置大于本版本的题目数量") from exc
    except Exception as exc:
        raise ValueError(
            f"Harbor Hub 未能完整下载 {ref}。请核对版本、网络和权限，可改用已下载的 ZIP。错误类型 {type(exc).__name__}"
        ) from exc


def unpack(payload, source):
    max_bytes = 200 * 1024 * 1024
    written = 0
    try:
        raw = base64.b64decode(payload, validate=True)
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            entries = z.infolist()
            if len(entries) > 10000 or sum(i.file_size for i in entries) > max_bytes:
                raise ValueError("归档过大，最多 1 万个文件、解压后 200 MiB")
            for item in entries:
                name = PurePosixPath(item.filename)
                mode = item.external_attr >> 16
                if (
                    name.is_absolute()
                    or ".." in name.parts
                    or not name.parts
                    or "\\" in item.filename
                    or stat.S_ISLNK(mode)
                    or item.flag_bits & 1
                ):
                    raise ValueError("压缩包含不安全路径、链接或加密项")
                if any(
                    p.startswith((".git", ".env")) or p in ("__MACOSX", ".DS_Store")
                    for p in name.parts
                ):
                    continue
                if item.is_dir():
                    continue
                path = source / name
                path.parent.mkdir(exist_ok=True, parents=True)
                with z.open(item) as src, path.open("xb") as target:
                    while chunk := src.read(65536):
                        written += len(chunk)
                        if written > max_bytes:
                            raise ValueError("归档解压实际体积超出 200 MiB 上限")
                        target.write(chunk)
                if mode & 0o111 or path.suffix == ".sh":
                    path.chmod(0o700)
    except (zipfile.BadZipFile, OSError, NotImplementedError, RuntimeError) as exc:
        raise ValueError("读取 ZIP 失败，检查归档文件及重复路径") from exc
    return hashlib.sha256(raw).hexdigest()


def check_tree(path):
    for p in path.rglob("*"):
        if p.is_symlink() or not (p.is_file() or p.is_dir()):
            raise ValueError("为保证按文件复制，原生任务不接受符号链接或特殊文件")


def staged_task(item, path, spec, source_info):
    """Retain verifier scripts byte for byte. Map the Harbor registry name to a local ID."""
    from harbor.models.task.task import Task

    cfg = tomllib.loads((item / "task.toml").read_text())
    is_multi = bool(cfg.get("steps"))
    if not is_multi and (
        not (item / "instruction.md").is_file() or not (item / "tests/test.sh").is_file()
    ):
        raise ValueError(
            f"{item.name} 不是由 instruction.md、task.toml 和 tests/test.sh 组成的有效任务"
        )
    if spec.mode != "records" and any(
        (item / n).exists() for n in ("theseus-simulator.json", "theseus-retrieval.json")
    ):
        raise ValueError("外部任务不能自行覆盖本机模拟器或检索设置")
    original = tasks.digest(item)
    task_section = dict(cfg.get("task") or {})
    source_id = source_info.get("source_id") or task_section.pop("name", None) or item.name
    if task_section:
        cfg["task"] = task_section
    else:
        cfg.pop("task", None)
    slug = re.sub("[^a-z0-9-]+", "-", item.name.lower()).strip("-")[:20] or "task"
    key = f"{spec.profile[:12]}-{slug}-{original[:10]}"
    dest = path / key
    if dest.exists():
        raise ValueError(f"重复的任务目录 {item.name}")
    shutil.copytree(
        item, dest, ignore=shutil.ignore_patterns(".git", ".env*", "__pycache__", ".DS_Store")
    )
    meta = cfg.setdefault("metadata", {})
    if spec.mode != "records":
        meta.setdefault("title", str(source_id)[:90])
        cat = (
            HUB[spec.profile][0]
            if spec.profile in HUB
            else EXTERNAL.get(spec.profile, (spec.name,))[0]
        )
        meta.setdefault("category", cat)
        text = toml.dumps(cfg)
        if tomllib.loads(text) != cfg:
            raise ValueError("任务配置无法无损映射，请检查嵌套 TOML")
        (dest / "task.toml").write_text(text)
    task = Task(dest)
    if task.name != key:
        raise ValueError("Harbor 任务编号与本地目录不符")
    vd = tasks.digest(dest / "tests") if (dest / "tests").is_dir() else ""
    if (item / "tests").is_dir():
        clean_src = hashlib.sha256()
        for f in sorted((item / "tests").rglob("*")):
            if (
                f.is_file()
                and not f.is_symlink()
                and not any(
                    p in ("__pycache__", ".DS_Store") or p.startswith((".git", ".env"))
                    for p in f.relative_to(item / "tests").parts
                )
            ):
                clean_src.update(f.relative_to(item / "tests").as_posix().encode() + b"\0")
                clean_src.update(hashlib.sha256(f.read_bytes()).digest())
        if clean_src.hexdigest() != vd:
            raise ValueError("转换后判分脚本摘要不一致")
    return dict(
        id=key,
        title=meta.get("title") or item.name,
        source_id=source_id,
        source_digest=source_info.get("source_digest") or original,
        source_dir=original,
        digest=tasks.digest(dest),
        verifier=vd,
        oracle=(dest / "solution/solve.sh").exists(),
        image=cfg.get("environment", {}).get("docker_image") or "Dockerfile",
        kind=cfg.get("verifier", {}).get("environment_mode", "由任务决定"),
        prompt=task.instruction[:260],
    )


def stage_files(spec, folder, source, identity):
    check_tree(source)
    inputs = sorted(p.parent for p in source.rglob("task.toml"))
    if not inputs or len(inputs) > 1000:
        raise ValueError("没有可识别的任务，或一次超过 1000 题")
    if spec.mode == "hub" and len(inputs) != len(identity):
        raise ValueError("Hub 源任务数与下载清单不一致")
    rows = []
    for item in inputs:
        try:
            rows.append(staged_task(item, folder / "tasks", spec, identity.get(item.name, {})))
        except (OSError, AttributeError, ValueError, TypeError, KeyError, IndexError) as exc:
            raise ValueError(f"{item.name} 校验失败 · {str(exc)[:180]}") from exc
    return rows


@router.post("/stage")
async def stage(spec: Stage):
    from .upstream import selected

    if selected() != __import__("pathlib").Path(sys.executable):
        proc = await asyncio.create_subprocess_exec(
            str(selected()),
            "-m",
            "theseus.importers",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            cwd=tasks.ROOT,
            env=dict(os.environ, THESEUS_HOME=str(tasks.HOME), HARBOR_TELEMETRY="0"),
        )
        try:
            msg, _ = await asyncio.wait_for(
                proc.communicate(spec.model_dump_json().encode()), timeout=420
            )
        except TimeoutError as exc:
            proc.kill()
            await proc.wait()
            raise ValueError("新版 Harbor 导入超时，请检查网络后重试") from exc
        if proc.returncode or not msg.strip():
            raise ValueError("新版 Harbor 导入失败，请核对任务格式及网络")
        import json

        info = json.loads(msg.decode(errors="replace").splitlines()[-1])
        if "error" in info:
            raise ValueError(info["error"])
        return tasks.read(directory(info["uid"]) / "manifest.json")
    return await _stage(spec)


async def _stage(spec: Stage):
    valid_profiles = set(HUB) | set(NAMES) | ({"custom-hub"} if spec.dataset_ref else set())
    if not spec.name.strip() or spec.profile not in valid_profiles:
        raise ValueError("请提供有效名称和来源")
    uid = uuid.uuid4().hex[:12]
    folder = root() / uid
    source = folder / "source"
    source.mkdir(mode=0o700, parents=True)
    revision = spec.revision
    total = None
    info = {}
    try:
        if spec.mode == "hub" and (spec.profile in HUB or spec.dataset_ref):
            origin, revision, total, info = await hub_stage(spec, source)
        elif spec.mode == "archive" and spec.profile in (HUB | EXTERNAL):
            origin = "ZIP · " + spec.profile
            revision = await asyncio.to_thread(unpack, spec.payload, source)
        elif spec.mode == "records" and spec.profile in NAMES:
            if len(spec.payload.encode()) > 8_000_000:
                raise ValueError("结构化源数据最多 8 MB")
            origin = NAMES[spec.profile] + " · 本机数据"
            revision = hashlib.sha256(spec.payload.encode()).hexdigest()
            (folder / "raw.txt").write_text(spec.payload)
            info = await asyncio.to_thread(
                compile_records, spec.profile, spec.payload, spec.mapping, source
            )
        else:
            raise ValueError("来源与转换方式不符")
        rows = await asyncio.to_thread(stage_files, spec, folder, source, info)
        result = dict(
            uid=uid,
            profile=spec.profile,
            name=spec.name,
            mode=spec.mode,
            source=origin,
            revision=revision,
            requested=spec.revision,
            offset=spec.offset,
            total=total or len(rows),
            mapping=spec.mapping,
            created=time.time(),
            tasks=rows,
            path=str(folder),
            registered=False,
            benchmark=None,
        )
        tasks.save(folder / "manifest.json", result)
        return result
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


@router.post("/{uid}/install")
def install(uid: str, options: Install):
    from .bench import register_external

    folder = directory(uid)
    if not options.trusted:
        raise ValueError("请先检查转换结果和可执行文件，并确认来源可信")
    with lock:
        manifest = tasks.read(folder / "manifest.json")
        if manifest["registered"]:
            return manifest
        native = tasks.HOME / "native"
        native.mkdir(parents=True, exist_ok=True)
        ids = []
        created = []
        try:
            for row in manifest["tasks"]:
                key = row["id"]
                if not re.fullmatch(tasks.ID, key):
                    raise ValueError("任务编号非法")
                src = folder / "tasks" / key
                dest = native / key
                check_tree(src)
                if src.is_symlink() or tasks.digest(src) != row["digest"]:
                    raise ValueError("待导入文件已变更，请重新转换")
                if dest.exists():
                    if dest.is_symlink() or tasks.digest(dest) != row["digest"]:
                        raise ValueError(f"本地存在不同内容的同名任务 {key}")
                else:
                    created.append(dest)
                    shutil.copytree(src, dest)
                ids.append(key)
            table = tasks.catalog()
            if any(table.get(key, {}).get("source") != "native" for key in ids):
                raise ValueError("有任务无法被本地目录识别，请检查任务编号")
            if options.as_benchmark:
                desc = f"来自 {manifest['profile']} 的 {len(ids)} 道题。冻结源版本并保留脚本摘要，完成参考验收和差异核对后再发版。"
                manifest["benchmark"] = register_external(
                    manifest["name"], ids, manifest["source"], manifest["revision"], desc
                )
        except Exception:
            for path in created:
                shutil.rmtree(path, ignore_errors=True)
            raise
        manifest["registered"] = True
        tasks.save(folder / "manifest.json", manifest)
        return manifest


@router.post("/{uid}/parity")
def parity(uid: str, ref: Reference):
    from .engine import locate, summary

    folder = directory(uid)
    manifest = tasks.read(folder / "manifest.json")
    run = summary(locate(ref.job))
    versions = {t["id"]: t["version"] for t in run["cases"]}
    rows = []
    if not all(math.isfinite(x) for x in ref.scores.values()):
        raise ValueError("参考分必须为有限数")
    for item in manifest["tasks"]:
        key = item["id"]
        expected = ref.scores.get(key, ref.scores.get(item["source_id"]))
        values = [t["score"] for t in run["trials"] if t["task"] == key and t["score"] is not None]
        seen = sum(values) / len(values) if values else None
        reason = (
            "缺少参考分"
            if expected is None
            else "没有有效结果"
            if seen is None
            else "任务版本不同"
            if versions.get(key) != item["digest"]
            else "一致"
            if abs(seen - expected) <= ref.tolerance
            else "不一致"
        )
        rows.append(dict(id=key, expected=expected, seen=seen, reason=reason))
    result = dict(
        job=ref.job,
        tolerance=ref.tolerance,
        matching=sum(i["reason"] == "一致" for i in rows),
        total=len(rows),
        rows=rows,
        created=time.time(),
    )
    with lock:
        manifest = tasks.read(folder / "manifest.json")
        manifest["parity"] = result
        tasks.save(folder / "manifest.json", manifest)
    return result


if __name__ == "__main__":
    import json

    try:
        result = asyncio.run(_stage(Stage.model_validate_json(sys.stdin.buffer.read())))
        print(json.dumps({"uid": result["uid"]}))
    except ValueError as exc:
        print(json.dumps({"error": str(exc)[:400]}))
