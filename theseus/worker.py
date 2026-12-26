"""A worker survives closing the dashboard. Only one job holds the queue lock."""

import fcntl
import os
import signal
import subprocess
import sys
import time
from importlib.metadata import version
from pathlib import Path

from .engine import locate, trials
from .lab_runtime import apply_runtime, prepare_runtime, queue_path
from .runtime import image_id
from .tasks import ROOT, read, save


def work(job):
    folder = locate(job)
    spec = read(folder / "manifest.json")
    state = dict(status="queued")

    def change(status, **fields):
        state.update(status=status, **fields)
        save(folder / "state.json", state)

    def stop():
        return (folder / "stop").exists()

    try:
        with queue_path(folder, spec).open("a") as lock:
            while not stop():
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    time.sleep(0.4)
            if stop():
                change("cancelled", ended=time.time())
                return
            change("preparing", started=time.time())
            env = prepare_runtime(folder, spec)
            if stop():
                change("cancelled", ended=time.time())
                return
            provider = spec["provider"]
            env.update(
                THESEUS_PROVIDER=provider,
                THESEUS_MODEL=spec["model"],
                THESEUS_ACCOUNT=spec["account"],
                THESEUS_ANSWERS=str(folder / "answers.json"),
            )
            agent = provider if provider in ("oracle", "nop") else "theseus.agent:WorkbenchAgent"
            args = [
                str(Path(sys.executable).with_name("harbor")),
                "run",
                "-p",
                str(folder / "dataset"),
                "-o",
                str(folder / "jobs"),
                "--job-name",
                job,
                "-e",
                "docker",
                "-a",
                agent,
                "--no-force-build",
                "-k",
                str(spec["samples"]),
                "-n",
                str(spec["parallel"]),
                "-r",
                "0",
                "--delete",
                "-y",
            ]
            apply_runtime(folder, spec, env, args)
            change(
                "running",
                harbor=version("harbor"),
                image=image_id(env)
                if spec.get("runtime_info", {}).get("backend", "docker") == "docker"
                else "",
            )
            proc = subprocess.Popen(args, cwd=ROOT, env=env, start_new_session=True)
            while proc.poll() is None:
                if stop():
                    os.killpg(proc.pid, signal.SIGINT)
                    try:
                        proc.wait(timeout=35)
                    except subprocess.TimeoutExpired:
                        os.killpg(proc.pid, signal.SIGKILL)
                        proc.wait()
                    break
                time.sleep(0.4)
            items = trials(folder)
            save(folder / "trials.json", items)
            if stop():
                change("cancelled", ended=time.time())
            elif (
                proc.returncode
                or len(items) != len(spec["tasks"]) * spec["samples"]
                or any(t["score"] is None for t in items)
            ):
                change("error", ended=time.time(), message="试验异常或结果不完整，请展开日志查看")
            else:
                change("done", ended=time.time())
    except Exception as exc:
        change("error", ended=time.time(), message=str(exc)[:400])
        raise


if __name__ == "__main__":
    work(sys.argv[1])
