"""Check the CLI contract under independent inputs."""

import json
import subprocess
from pathlib import Path

cases = [
    ([], {}),
    ([("East ", "paid", 9), (" east", "refunded", 9), ("West", "pending", 40)], {"east": 0}),
    ([("北", "refunded", 2), ("北", "paid", 42), ("X", "paid", 33)], {"北": 40, "x": 33}),
    ([("H", "cancelled", 6), ("SOUTH", "refunded", 17)], {"south": -17}),
]
passed = 0
for i, (rows, expected) in enumerate(cases):
    inputs = [dict(region=r, status=s, amount=a) for r, s, a in rows]
    try:
        result = subprocess.run(
            ["python", "/tmp/rollup.py"],
            input=json.dumps(inputs),
            text=True,
            capture_output=True,
            timeout=4,
            user="nobody",
        )
        output = json.loads(result.stdout)
        ok = (
            result.returncode == 0
            and output == expected
            and all(type(v) is int for v in output.values())
        )
    except (ValueError, subprocess.TimeoutExpired):
        ok = False
    print("case", i + 1, "PASS" if ok else "FAIL", "expected", expected)
    passed += ok
Path("/logs/verifier/reward.txt").write_text(str(passed / len(cases)))
