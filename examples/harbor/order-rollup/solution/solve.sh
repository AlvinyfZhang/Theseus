#!/bin/bash
set -eu
cat >/tmp/rollup.py <<'SCRIPT'
import json
import sys

totals = {}
for row in json.load(sys.stdin):
    sign = {'paid': 1, 'refunded': -1}.get(row['status'])
    if sign:
        region = row['region'].strip().lower()
        totals[region] = totals.get(region, 0) + sign * row['amount']
print(json.dumps(totals))
SCRIPT
