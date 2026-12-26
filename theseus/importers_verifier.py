"""Scoring program copied into Harbor tasks. Never execute submissions on the host."""

import collections
import json
import math
import re
import sqlite3
import subprocess
import sys
import unicodedata
from pathlib import Path


def query(connection, sql):
    """Only a single, bounded, read-only query is allowed."""
    if not isinstance(sql, str) or not re.match(r"^\s*(?:select|with)\b", sql, re.I):
        raise ValueError("请提交单条 SELECT 或 WITH 语句")
    db = connection
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA trusted_schema=OFF")
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1_000_000)
    db.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 40_000)
    db.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
    budget = 5000

    def bounded():
        nonlocal budget
        budget -= 1
        return int(budget <= 0)

    def authorize(action, name, function, source, view):
        allowed = (
            sqlite3.SQLITE_READ,
            sqlite3.SQLITE_SELECT,
            sqlite3.SQLITE_FUNCTION,
            sqlite3.SQLITE_RECURSIVE,
        )
        if action not in allowed or (function or "").lower() in (
            "load_extension",
            "writefile",
            "readfile",
        ):
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    db.set_authorizer(authorize)
    db.set_progress_handler(bounded, 1000)
    try:
        cur = db.execute(sql)
        rows = cur.fetchmany(5001)
        if len(rows) > 5000:
            raise ValueError("结果超过 5000 行")
        return len(cur.description), rows
    finally:
        db.set_authorizer(None)
        db.set_progress_handler(None, 0)


def sql_case(tables, gold, actual, ordered=False):
    db = sqlite3.connect(":memory:")
    try:
        for table, obj in tables.items():
            cols = obj["columns"]
            if any(
                not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,48}", name) for name in (table, *cols)
            ):
                raise ValueError("表名和列名必须是标识符")
            names = ", ".join(f'"{n}"' for n in cols)
            db.execute(f'CREATE TABLE "{table}" ({names})')
            db.executemany(
                f'INSERT INTO "{table}" VALUES ({",".join("?" * len(cols))})', obj["rows"]
            )
        width, correct = query(db, gold)
        try:
            found, rows = query(db, actual)
        except (ValueError, sqlite3.Error) as exc:
            return False, str(exc)[:200]
        ok = width == found and (
            correct == rows
            if ordered
            else collections.Counter(correct) == collections.Counter(rows)
        )
        return ok, ("结果一致" if ok else "列数、行、重复次数或顺序不一致")
    finally:
        db.close()


def text_score(reference, actual):
    def normalize(s):
        return "".join(unicodedata.normalize("NFKC", s).split())

    a, b = normalize(reference), normalize(actual)
    if not a or len(a) * len(b) > 8_000_000:
        return 0.0
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        row = [i]
        for j, y in enumerate(b, 1):
            row.append(min(prev[j] + 1, row[-1] + 1, prev[j - 1] + (x != y)))
        prev = row
    return max(0, 1 - prev[-1] / len(a))


def slide_score(spec, answer):
    """Deterministic text and layout acceptance. Browser checks are an independent audit."""
    try:
        slides = json.loads(answer)["slides"]
        if not isinstance(slides, list) or not 1 <= len(slides) <= 20:
            raise ValueError
        issues = []
        text = []
        for n, slide in enumerate(slides, 1):
            boxes = slide["boxes"]
            if not isinstance(boxes, list) or not 1 <= len(boxes) <= 60:
                raise ValueError
            titles = []
            body = []
            rects = []
            for box in boxes:
                x, y, w, h, s = [float(box[k]) for k in ("x", "y", "w", "h", "size")]
                if not all(math.isfinite(v) for v in (x, y, w, h, s)) or min(w, h, s) <= 0:
                    raise ValueError
                content = box["text"]
                if not isinstance(content, str) or not content.strip():
                    raise ValueError
                text.append(content)
                if min(x, y) < 0 or x + w > 1280 or y + h > 720:
                    issues.append(f"第 {n} 页越界")
                if s < 16 or s > 100 or h < s:
                    issues.append(f"第 {n} 页字号或高度不合理")
                (titles if box.get("role") == "title" else body).append(s)
                for a, b, c, d in rects:
                    if min(x + w, c) > max(x, a) and min(y + h, d) > max(y, b):
                        issues.append(f"第 {n} 页文本框重叠")
                rects.append((x, y, x + w, y + h))
            if len(titles) != 1 or not body or titles[0] <= max(body):
                issues.append(f"第 {n} 页缺少清晰的标题和正文层级")
        if len(slides) != spec["pages"]:
            issues.append("页数不符")
        if any(k not in "\n".join(text) for k in spec["keywords"]):
            issues.append("缺少必需内容")
        return float(not issues), list(dict.fromkeys(issues)) or ["通过内容、边界、字号和层级规则"]
    except (ValueError, KeyError, TypeError, OverflowError, RecursionError):
        return 0.0, ["幻灯片 JSON 格式错误"]


def clinical_f1(reference, answer):
    def pairs(rows):
        if not isinstance(rows, list):
            raise ValueError
        values = set()
        for r in rows:
            if r["type"] not in {"procedure", "diagnosis", "medication"}:
                raise ValueError
            key = r.get("icd_code") or r.get("drug_name") or r["description"]
            action = r.get("action") if r["type"] == "medication" else ""
            values.add((r["type"], str(key).strip().casefold(), action or ""))
        return values

    gold = pairs(reference)
    try:
        predicted = pairs(json.loads(answer))
    except (KeyError, ValueError, TypeError, RecursionError):
        return 0.0
    return 2 * len(gold & predicted) / (len(gold) + len(predicted)) if gold or predicted else 1.0


def coding(cases, answer):
    if not Path("/.dockerenv").is_file() and not Path("/run/.containerenv").is_file():
        raise RuntimeError("仅允许在容器内执行提交的代码")
    # The child has no read access to the reference solution or hidden tests.
    for p in (Path("/solution"), Path("/tests"), Path("/logs")):
        if p.is_dir():
            p.chmod(0o700)
    candidate = Path("/tmp/theseus_candidate.py")
    candidate.write_text(answer)
    candidate.chmod(0o644)
    outcomes = []
    for i, item in enumerate(cases, 1):
        try:
            result = subprocess.run(
                [sys.executable, "-I", str(candidate)],
                input=item["stdin"],
                text=True,
                user="nobody",
                group="nogroup",
                extra_groups=(),
                cwd="/tmp",
                env={"PATH": "/usr/local/bin:/usr/bin:/bin"},
                capture_output=True,
                timeout=3,
                check=False,
            )
            ok = result.returncode == 0 and result.stdout.rstrip() == item["stdout"].rstrip()
        except (subprocess.TimeoutExpired, UnicodeError):
            ok = False
        outcomes.append(ok)
        print(f"测试 {i} {'通过' if ok else '未通过'}")
    return sum(outcomes) / len(outcomes)


def grade(spec, answer):
    kind = spec["kind"]
    if kind == "sql":
        results = [
            sql_case(case, spec["expected"], answer, spec.get("ordered", False))
            for case in spec["databases"]
        ]
        return sum(ok for ok, _ in results) / len(results), [
            f"数据库 {n + 1} · {msg}" for n, (_, msg) in enumerate(results)
        ]
    if kind == "code":
        return coding(spec["cases"], answer), [f"已执行 {len(spec['cases'])} 组标准输入输出测试"]
    if kind == "ppt":
        return slide_score(spec, answer)
    if kind == "ocr":
        score = text_score(spec["expected"], answer)
        return score, [f"归一化字符准确度 {score:.3f}"]
    if kind == "clinenv":
        score = clinical_f1(json.loads(spec["expected"]), answer)
        return score, [f"阶段标签集合 F1 {score:.3f}"]
    raise ValueError("不支持该判分方式")


def main():
    spec = json.loads(Path("/tests/special.json").read_text())
    path = Path("/tmp/answer.txt")
    answer = None
    if path.is_file() and not path.is_symlink() and path.stat().st_size <= 65536:
        answer = path.read_text(errors="replace")
    score, notes = grade(spec, answer) if answer is not None else (0.0, ["未提交有效答案"])
    out = Path("/logs/verifier")
    out.mkdir(exist_ok=True, parents=True)
    check = dict(
        rule=spec["kind"], actual=answer, expected=spec["expected"], passed=score >= 1, notes=notes
    )
    (out / "check.json").write_text(json.dumps(check, ensure_ascii=False))
    print(*notes, sep="\n")
    (out / "reward.txt").write_text(str(score))


if __name__ == "__main__":
    main()
