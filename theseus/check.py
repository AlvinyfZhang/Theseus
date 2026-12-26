"""This file is copied to /tests. It runs inside the task's Docker sandbox."""

import json
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path


def strict_json(value):
    def reject(value):
        raise ValueError(value)

    def unique(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError("duplicate key")
        return dict(pairs)

    return json.loads(
        value,
        parse_constant=reject,
        object_pairs_hook=unique,
        parse_int=Decimal,
        parse_float=Decimal,
    )


def same(a, b):
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b, strict=True))
    return a == b


def matches(actual, expected, rule):
    if actual is None:
        return False
    try:
        if rule == "contains":
            return expected.strip().casefold() in actual.casefold()
        if rule == "keywords":
            return all(
                k.strip().casefold() in actual.casefold()
                for k in expected.splitlines()
                if k.strip()
            )
        if rule == "set":
            return {k.strip() for k in expected.splitlines() if k.strip()} == {
                k.strip() for k in actual.splitlines() if k.strip()
            }
        if rule == "json":
            return same(strict_json(actual), strict_json(expected))
        if rule == "number":
            x, y = Decimal(actual), Decimal(expected)
            return x.is_finite() and y.is_finite() and x == y
        return actual.strip() == expected.strip()
    except (InvalidOperation, ValueError, RecursionError):
        return False


if __name__ == "__main__":
    spec = json.loads(Path("/tests/spec.json").read_text())
    answer = Path("/tmp/answer.txt")
    actual = None
    if answer.is_file() and not answer.is_symlink() and answer.stat().st_size <= 65536:
        actual = answer.read_text(errors="replace")
    clean = (
        re.sub(r"\[ref:[A-Za-z0-9_.-]+\]", "", actual).strip()
        if actual and spec.get("evidence")
        else actual
    )
    ok = matches(clean, spec["expected"], spec["rule"])
    log = Path("/logs/verifier")
    log.mkdir(parents=True, exist_ok=True)
    result = dict(spec, actual=actual, passed=ok)
    (log / "check.json").write_text(json.dumps(result, ensure_ascii=False))
    print(f"rule={spec['rule']} result={'PASS' if ok else 'FAIL'}")
    (log / "reward.txt").write_text(str(int(ok)))
