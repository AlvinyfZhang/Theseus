import fcntl
import hashlib
import json
import os
import re
import shutil
import tempfile
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .check import matches
from .evidence import evidence_prompt, retrieve

ROOT = Path(__file__).resolve().parents[1]
HOME = Path(os.getenv("THESEUS_HOME", ROOT / ".theseus")).expanduser().resolve()
IMAGE = "python:3.12-slim"
ID = r"^[a-z][a-z0-9-]{0,47}$"
OUTPUT = "\n\n请将最终答案写入 /tmp/answer.txt，不要添加 Markdown 围栏或解释。"


def dump(data):
    return json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False)


def save(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    payload = dump(data)
    tmp_name = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
            tmp_name = f.name
            f.write(payload)
            f.flush()
        os.replace(tmp_name, path)
        tmp_name = None
    finally:
        if tmp_name:
            with suppress(OSError):
                os.unlink(tmp_name)


@contextmanager
def file_lock(name: str):
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (HOME / name).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def read(path, default=None):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


class Case(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    id: str = Field(pattern=ID)
    title: str = Field(min_length=1, max_length=90)
    category: str = Field(default="自定义", min_length=1, max_length=24)
    prompt: str = Field(min_length=1, max_length=32000)
    expected: str = Field(min_length=1, max_length=32000)
    rule: Literal["exact", "json", "number", "contains", "keywords", "set"] = "exact"
    documents: dict[str, str] = Field(default_factory=dict, max_length=200)
    relevant: list[str] = Field(default_factory=list, max_length=200)
    top_k: int = Field(default=3, ge=1, le=50)

    @model_validator(mode="after")
    def valid_expected(self):
        if any(
            not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", key) or not val or len(val) > 15000
            for key, val in self.documents.items()
        ):
            raise ValueError("资料编号仅限字母、数字、点号、下划线和短横线，每份资料限 15000 字")
        if not set(self.relevant).issubset(self.documents) or len(set(self.relevant)) != len(
            self.relevant
        ):
            raise ValueError("相关资料必须为不重复的资料编号")
        if not matches(self.expected, self.expected, self.rule):
            raise ValueError("标准答案与判分格式不匹配")
        return self

    def materialize(self, path):
        for name in ["environment", "tests", "solution"]:
            (path / name).mkdir(parents=True, exist_ok=True)
        (path / "instruction.md").write_text(evidence_prompt(self) + OUTPUT)
        (path / "task.toml").write_text(f'''schema_version = "1.4"

[metadata]
category = {json.dumps(self.category, ensure_ascii=False)}
title = {json.dumps(self.title, ensure_ascii=False)}
[agent]
timeout_sec = 240.0
[verifier]
timeout_sec = 30.0
[environment]
docker_image = "{IMAGE}"
cpus = 1
memory_mb = 512
''')
        (path / "environment/docker-compose.yaml").write_text(
            "services:\n  main:\n    network_mode: none\n    cap_drop: [NET_RAW]\n"
        )
        (path / "environment/Dockerfile").write_text(f"FROM {IMAGE}\n")
        save(
            path / "tests/spec.json",
            dict(expected=self.expected, rule=self.rule, evidence=bool(self.documents)),
        )
        if self.documents:
            save(
                path / "theseus-retrieval.json",
                dict(
                    documents=self.documents,
                    relevant=self.relevant,
                    top_k=self.top_k,
                    retrieved=retrieve(self.prompt, self.documents, self.top_k),
                ),
            )
        shutil.copyfile(ROOT / "theseus/check.py", path / "tests/check.py")
        (path / "tests/test.sh").write_text("#!/bin/bash\nset -eu\npython -I /tests/check.py\n")
        (path / "solution/answer.txt").write_text(self.expected)
        (path / "solution/solve.sh").write_text(
            "#!/bin/bash\nset -eu\ncp /solution/answer.txt /tmp/answer.txt\n"
        )
        for file in ("tests/test.sh", "solution/solve.sh"):
            (path / file).chmod(0o755)


def examples():
    return [
        Case.model_validate_json(line)
        for line in (ROOT / "examples/tasks.jsonl").read_text().splitlines()
        if line.strip()
    ]


def digest(path):
    h = hashlib.sha256()
    for f in sorted(path.rglob("*")):
        if f.is_file() and not f.is_symlink():
            h.update(f.relative_to(path).as_posix().encode() + b"\0")
            h.update(hashlib.sha256(f.read_bytes()).digest())
    return h.hexdigest()


def catalog():
    import re
    import tomllib

    table = {c.id: dict(c.model_dump(), source="builtin") for c in examples()}
    for c in read(HOME / "custom.json", []):
        table[c["id"]] = dict(c, source="custom")
    for base in (ROOT / "examples/harbor", HOME / "native"):
        for directory in sorted(base.glob("*")):
            name = directory.name
            if not re.fullmatch(ID, name) or name in table or directory.is_symlink():
                continue
            toml_path = directory / "task.toml"
            instr_path = directory / "instruction.md"
            test_path = directory / "tests/test.sh"
            if toml_path.is_symlink() or instr_path.is_symlink() or test_path.is_symlink():
                continue
            try:
                info = tomllib.loads(toml_path.read_text())
                meta = info.get("metadata", {})
                steps = info.get("steps") or []
                if instr_path.is_file():
                    prompt = instr_path.read_text()
                elif steps:
                    prompt = f"Harbor 多步骤任务（{len(steps)} 步）"
                else:
                    continue
                if not test_path.is_file() and not steps:
                    continue
            except (OSError, ValueError, AttributeError):
                continue
            info_path = directory / "theseus-retrieval.json"
            evidence = read(info_path, {}) if not info_path.is_symlink() else {}
            table[name] = dict(
                **{
                    k: evidence[k]
                    for k in ("documents", "relevant", "top_k", "retrieved")
                    if isinstance(evidence, dict) and k in evidence
                },
                id=name,
                title=str(meta.get("title") or name),
                prompt=prompt,
                category=str(meta.get("category") or "Harbor"),
                rule="native",
                multi_step=bool(steps),
                text_answer=prompt.rstrip().endswith(OUTPUT),
                source="builtin" if base.parent == ROOT / "examples" else "native",
            )
    return table


def import_cases(items, edit=False):
    if not 1 <= len(items) <= 2000 or len({c.id for c in items}) != len(items):
        raise ValueError("一次导入 1–2000 道题，编号不可重复")
    with file_lock("custom.lock"):
        table = catalog()
        custom = {k: v for k, v in table.items() if v["source"] == "custom"}
        for c in items:
            if (edit and c.id not in custom) or (not edit and c.id in table):
                raise ValueError(f"{c.id} 已存在或不能编辑，请更换编号")
            custom[c.id] = c.model_dump()
        save(
            HOME / "custom.json",
            [{k: v for k, v in c.items() if k != "source"} for c in custom.values()],
        )


def freeze(task, dest):
    if task["rule"] == "native":
        base = ROOT / "examples/harbor" if task["source"] == "builtin" else HOME / "native"
        src = base / task["id"]
        if src.is_symlink() or any(p.is_symlink() for p in src.rglob("*")):
            raise ValueError("原生任务中不应包含符号链接")
        shutil.copytree(
            src, dest, ignore=shutil.ignore_patterns(".git", ".env*", "__pycache__", ".DS_Store")
        )
    else:
        Case.model_validate({k: task[k] for k in Case.model_fields if k in task}).materialize(dest)
    return dict(task, version=digest(dest))
