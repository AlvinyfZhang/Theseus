"""Public GitHub contributor snapshot. Equal counts share a rank."""

import json
import re
import subprocess
from datetime import UTC, datetime

import httpx


def ranking(rows, user):
    found = next((x for x in rows if x["login"].lower() == user.lower()), None)
    totals = [x["contributions"] for x in rows]
    counts = sorted(totals, reverse=True)
    cutoff = counts[99] if len(counts) >= 100 else None

    def interval(n):
        return [1 + sum(x > n for x in totals), sum(x >= n for x in totals)]

    return {
        "records": len(rows),
        "bots": sum(x.get("type") == "Bot" for x in rows),
        "account": user,
        "contributions": found["contributions"] if found else None,
        "positions": interval(found["contributions"]) if found else None,
        "position_100_count": cutoff,
        "same_count_positions": interval(cutoff) if cutoff else None,
    }


def snapshot(repo, user):
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or not re.fullmatch(r"[a-zA-Z0-9_-]+", user):
        raise ValueError("请提供 owner/repo 和有效的账号名")
    path = f"repos/{repo}/contributors?per_page=100"
    rows = []
    try:
        result = subprocess.run(
            ["gh", "api", path, "--paginate", "--slurp"], capture_output=True, timeout=60
        )
        if not result.returncode:
            rows = [row for page in json.loads(result.stdout) for row in page]
    except (OSError, subprocess.TimeoutExpired):
        pass
    if not rows:
        with httpx.Client(timeout=25, follow_redirects=True) as client:
            url = "https://api.github.com/" + path
            while url:
                res = client.get(url)
                res.raise_for_status()
                rows.extend(res.json())
                url = res.links.get("next", {}).get("url")
    return dict(
        repo=repo,
        as_of=datetime.now(UTC).isoformat(),
        contributors=f"https://github.com/{repo}/graphs/contributors",
        pull_requests=f"https://github.com/{repo}/pulls?q=is%3Apr+is%3Amerged+author%3A{user}",
        **ranking(rows, user),
    )
