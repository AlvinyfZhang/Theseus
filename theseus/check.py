"""This file is copied to /tests. It runs inside the task's Docker sandbox."""

import json
import re
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path

MAX_ANSWER_BYTES = 524288
REF_TAG_RE = re.compile(r"\s*\[ref:\s*[A-Za-z0-9_.-]+\s*\]\s*", re.I)
THOUSANDS_RE = re.compile(r"^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$")


def strip_refs(text):
    if not isinstance(text, str):
        return text
    lines = [REF_TAG_RE.sub(" ", line).strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line).strip()


def _unwrap_fence(text):
    s = text.strip()
    m = re.fullmatch(r"```(?:json|text|txt)?\s*\n(.*?)\n?```", s, re.S | re.I)
    return m.group(1).strip() if m else s


def strict_json(value):
    def reject(token):
        raise ValueError(token)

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


def _parse_decimal(raw):
    s = unicodedata.normalize("NFKC", raw).strip()
    if "_" in s:
        raise InvalidOperation("underscores rejected")
    if THOUSANDS_RE.fullmatch(s):
        s = s.replace(",", "")
    val = Decimal(s)
    if not val.is_finite():
        raise InvalidOperation("non-finite")
    return val


def matches(actual, expected, rule):
    if actual is None or expected is None:
        return False
    try:
        if rule == "contains":
            needle = expected.strip().casefold()
            return bool(needle) and needle in actual.casefold()
        if rule == "keywords":
            keys = [k.strip().casefold() for k in expected.splitlines() if k.strip()]
            return bool(keys) and all(k in actual.casefold() for k in keys)
        if rule == "set":
            exp = {k.strip() for k in expected.splitlines() if k.strip()}
            act = {k.strip() for k in actual.splitlines() if k.strip()}
            return bool(exp) and exp == act
        if rule == "json":
            try:
                parsed = strict_json(actual)
            except ValueError:
                parsed = strict_json(_unwrap_fence(actual))
            return same(parsed, strict_json(expected))
        if rule == "number":
            return _parse_decimal(actual) == _parse_decimal(expected)
        if rule == "exact":
            return actual.strip() == expected.strip()
        return False
    except (InvalidOperation, ValueError, RecursionError):
        return False


if __name__ == "__main__":
    spec = json.loads(Path("/tests/spec.json").read_text())
    answer = Path("/tmp/answer.txt")
    actual = None
    oversize = False
    if answer.is_file() and not answer.is_symlink():
        if answer.stat().st_size <= MAX_ANSWER_BYTES:
            actual = answer.read_text(errors="replace")
        else:
            oversize = True
    clean = strip_refs(actual) if actual and spec.get("evidence") else actual
    ok = matches(clean, spec["expected"], spec["rule"])
    log = Path("/logs/verifier")
    log.mkdir(parents=True, exist_ok=True)
    result = dict(spec, actual=actual, passed=ok, oversize=oversize)
    (log / "check.json").write_text(json.dumps(result, ensure_ascii=False))
    print(
        f"rule={spec['rule']} result={'PASS' if ok else 'FAIL'}"
        + (" (oversize)" if oversize else "")
    )
    (log / "reward.txt").write_text(str(int(ok)))
