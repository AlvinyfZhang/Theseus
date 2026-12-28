"""Bound process count independently from the number of experiment participants."""

import os
import subprocess
import sys
import time
from collections import deque

from . import tasks
from .tasks import ROOT, read, save
from .upstream import selected


def run(key):
    HOME = tasks.HOME
    spec = read(HOME / "groups" / (key + ".json"))
    pending = deque(spec["ids"])
    children = {}
    while pending or children:
        for job, process in list(children.items()):
            if process.poll() is not None:
                del children[job]
                state = HOME / "runs" / job / "state.json"
                if (read(state, {}) or {}).get("status") in (
                    "queued",
                    "running",
                    "preparing",
                    "stopping",
                ):
                    save(state, dict(status="error", ended=time.time(), message="执行进程意外中断"))
        # Immediately cancel queued jobs whose stop marker was touched while waiting.
        if pending:
            kept = deque()
            for job in pending:
                folder = HOME / "runs" / job
                if (folder / "stop").exists():
                    save(folder / "state.json", dict(status="cancelled", ended=time.time()))
                else:
                    kept.append(job)
            pending = kept
        while pending and len(children) < spec["concurrency"]:
            job = pending.popleft()
            folder = HOME / "runs" / job
            if (folder / "stop").exists():
                save(folder / "state.json", dict(status="cancelled", ended=time.time()))
                continue
            try:
                with (folder / "console.log").open("ab") as log:
                    p = subprocess.Popen(
                        [str(selected()), "-m", "theseus.worker", job, "--batch"],
                        cwd=ROOT,
                        stdin=subprocess.DEVNULL,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        start_new_session=True,
                        env=dict(os.environ, THESEUS_HOME=str(HOME)),
                    )
                children[job] = p
                (folder / "pid").write_text(str(p.pid))
            except OSError:
                save(
                    folder / "state.json",
                    dict(status="error", ended=time.time(), message="系统资源不足，无法启动"),
                )
        if children:
            time.sleep(0.2)


def launch(key, ids, concurrency):
    HOME = tasks.HOME
    cap = int(os.getenv("THESEUS_MAX_TARGETS", "0"))
    concurrency = min(concurrency or len(ids), len(ids), cap if cap > 0 else len(ids))
    save(HOME / "groups" / (key + ".json"), dict(ids=ids, concurrency=concurrency))
    with (HOME / "groups" / (key + ".log")).open("ab") as log:
        p = subprocess.Popen(
            [str(selected()), "-m", "theseus.dispatch", key],
            cwd=ROOT,
            stdout=log,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            start_new_session=True,
            env=dict(os.environ, THESEUS_HOME=str(HOME)),
        )
    for job in ids:
        pid = HOME / "runs" / job / "pid"
        if not pid.exists():
            pid.write_text(str(p.pid))
    return concurrency


if __name__ == "__main__":
    run(sys.argv[1])
