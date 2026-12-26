import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from .check import matches

ROOT = Path(__file__).resolve().parents[1]
HOME = Path(os.getenv("THESEUS_HOME", ROOT / ".theseus")).expanduser().resolve()
IMAGE = "python:3.12-slim"
ID = r"^[a-z][a-z0-9-]{0,47}$"
OUTPUT = "\n\n请将最终答案写入 /tmp/answer.txt，不要添加 Markdown 围栏或解释。"


def dump(data):
    return json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False)


def save(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
        f.write(dump(data))
    os.replace(f.name, path)


def read(path, default=None):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


class Case(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(pattern=ID)
    title: str = Field(min_length=1, max_length=90)
    category: str = Field(default='自定义', min_length=1, max_length=24)
    prompt: str = Field(min_length=1, max_length=32000)
    expected: str = Field(min_length=1, max_length=32000)
    rule: Literal['exact', 'json', 'number'] = 'exact'

    @model_validator(mode='after')
    def valid_expected(self):
        if not matches(self.expected, self.expected, self.rule):
            raise ValueError('标准答案与判分格式不匹配')
        return self

    def materialize(self, path):
        for name in ['environment', 'tests', 'solution']:
            (path / name).mkdir(parents=True, exist_ok=True)
        (path/'instruction.md').write_text(self.prompt + OUTPUT)
        (path/'task.toml').write_text(f'''schema_version = "1.4"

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
        (path/'environment/docker-compose.yaml').write_text("services:\n  main:\n    network_mode: none\n    cap_drop: [NET_RAW]\n")
        (path/'environment/Dockerfile').write_text(f"FROM {IMAGE}\n")
        save(path/'tests/spec.json', dict(expected=self.expected, rule=self.rule))
        shutil.copyfile(ROOT/'theseus/check.py', path/'tests/check.py')
        (path/'tests/test.sh').write_text('#!/bin/bash\nset -eu\npython -I /tests/check.py\n')
        (path/'solution/answer.txt').write_text(self.expected)
        (path/'solution/solve.sh').write_text('#!/bin/bash\nset -eu\ncp /solution/answer.txt /tmp/answer.txt\n')
        for file in ('tests/test.sh','solution/solve.sh'):
            (path/file).chmod(0o755)


def examples():
    return [Case.model_validate_json(line) for line in (ROOT/'examples/tasks.jsonl').read_text().splitlines() if line.strip()]


def digest(path):
    h = hashlib.sha256()
    for f in sorted(path.rglob('*')):
        if f.is_file():
            h.update(f.relative_to(path).as_posix().encode() + b'\0')
            h.update(hashlib.sha256(f.read_bytes()).digest())
    return h.hexdigest()
