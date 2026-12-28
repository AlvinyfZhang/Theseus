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

SQL_COMMENT_RE = re.compile(r"^\s*(?:--[^\n]*\n|/\*[\s\S]*?\*/|\s)*", re.S)


def query(connection, sql):
    """Only a single, bounded, read-only query is allowed."""
    if not isinstance(sql, str):
        raise ValueError("请提交单条 SELECT 或 WITH 语句")
    stripped = SQL_COMMENT_RE.sub("", sql).lstrip("(").lstrip()
    if not re.match(r"^(?:select|with)\b", stripped, re.I):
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
            "zeroblob",
        ):
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    db.set_authorizer(authorize)
    db.set_progress_handler(bounded, 1000)
    try:
        cur = db.execute(sql)
        rows = []
        total_bytes = 0
        for _ in range(5001):
            row = cur.fetchone()
            if row is None:
                break
            if len(rows) >= 5000:
                raise ValueError("结果超过 5000 行")
            for cell in row:
                if isinstance(cell, (bytes, bytearray)):
                    total_bytes += len(cell)
                elif isinstance(cell, str):
                    total_bytes += len(cell)
            if total_bytes > 16_000_000:
                raise ValueError("结果体积超过 16 MB 限制")
            rows.append(row)
        return len(cur.description or ()), rows
    finally:
        db.set_authorizer(None)
        db.set_progress_handler(None, 0)


def _norm_cell(val):
    if isinstance(val, bool):
        return int(val)
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        f = float(val)
        return round(f, 6) if math.isfinite(f) else val
    return val


def _norm_rows(rows):
    return [tuple(_norm_cell(c) for c in r) for r in rows]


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
        nc, nr = _norm_rows(correct), _norm_rows(rows)
        ok = width == found and (
            nc == nr if ordered else collections.Counter(nc) == collections.Counter(nr)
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
                # Estimate wrapped visual height to catch gross text overflow deterministically.
                cpl = max(1.0, w / (s * 0.62))
                est_lines = sum(
                    max(1, math.ceil(sum(1.7 if ord(ch) > 127 else 1.0 for ch in para) / cpl))
                    for para in content.splitlines()
                )
                if est_lines * s * 1.15 > h * 1.25:
                    issues.append(f"第 {n} 页文本超出框体容量")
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
            raw_action = r.get("action") if r["type"] == "medication" else ""
            action = (
                ""
                if not raw_action or str(raw_action).strip().casefold() == "null"
                else str(raw_action).strip().casefold()
            )
            values.add((r["type"], str(key).strip().casefold(), action))
        return values

    gold = pairs(reference)
    try:
        predicted = pairs(json.loads(answer))
    except (KeyError, ValueError, TypeError, RecursionError):
        return 0.0
    return 2 * len(gold & predicted) / (len(gold) + len(predicted)) if gold or predicted else 1.0


def coding(cases, answer):
    import os
    import pwd
    import resource
    import signal
    import tempfile

    if not Path("/.dockerenv").is_file() and not Path("/run/.containerenv").is_file():
        raise RuntimeError("仅允许在容器内执行提交的代码")
    # The child has no read access to the reference solution or hidden tests.
    for p in (Path("/solution"), Path("/tests"), Path("/logs")):
        if p.is_dir():
            p.chmod(0o700)
    candidate = Path("/tmp/theseus_candidate.py")
    candidate.write_text(answer)
    candidate.chmod(0o644)
    nobody = pwd.getpwnam("nobody")

    def _limit():
        for lim, val in (
            (resource.RLIMIT_CPU, (4, 4)),
            (resource.RLIMIT_AS, (256 * 1024 * 1024, 256 * 1024 * 1024)),
            (resource.RLIMIT_FSIZE, (4 * 1024 * 1024, 4 * 1024 * 1024)),
            (resource.RLIMIT_NPROC, (32, 32)),
        ):
            try:
                resource.setrlimit(lim, val)
            except (ValueError, OSError):
                pass

    outcomes = []
    for i, item in enumerate(cases, 1):
        with tempfile.TemporaryDirectory(prefix="case-", dir="/tmp") as case_dir:
            os.chmod(case_dir, 0o777)
            proc = None
            try:
                proc = subprocess.Popen(
                    [sys.executable, "-I", str(candidate)],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    user=nobody.pw_uid,
                    group=nobody.pw_gid,
                    extra_groups=(),
                    cwd=case_dir,
                    env={"PATH": "/usr/local/bin:/usr/bin:/bin"},
                    start_new_session=True,
                    preexec_fn=_limit,
                )
                assert proc.stdin is not None and proc.stdout is not None
                proc.stdin.write(item["stdin"].encode())
                proc.stdin.close()
                raw_out = proc.stdout.read(262144)
                rc = proc.wait(timeout=3)
                actual_out = raw_out.decode("utf-8", errors="replace").replace("\r\n", "\n")
                expected_out = item["stdout"].replace("\r\n", "\n")
                ok = rc == 0 and actual_out.rstrip() == expected_out.rstrip()
            except (subprocess.TimeoutExpired, UnicodeError, OSError):
                ok = False
                if proc is not None and proc.poll() is None:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    proc.wait()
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
    if path.is_file() and not path.is_symlink() and path.stat().st_size <= 524288:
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
