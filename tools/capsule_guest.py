"""Linux helper for one single-user Colima VM. Workload runs inside a netless OCI bundle."""

import base64
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

base = Path("/var/lib/docker/theseus-bundles")
base.mkdir(mode=0o700, parents=True, exist_ok=True)
body = json.loads(base64.urlsafe_b64decode(sys.argv[1]))
key = body["id"]
if not re.fullmatch("[0-9a-f]{12}", key):
    sys.exit("invalid id")
identity = "theseus-" + key
root = base / key
op = body["op"]


def cmd(*args, timeout=60, check=True):
    p = subprocess.run(args, cwd=root, capture_output=True, timeout=timeout, check=False)
    if check and p.returncode:
        raise RuntimeError(p.stderr.decode(errors="replace")[-1200:])
    return p.stdout.decode(errors="replace")[-16000:]


def state():
    return json.loads(cmd("runc", "state", identity, check=False) or "{}").get("status", "stopped")


def prepare():
    root.mkdir(mode=0o700)
    template = base / "python"
    if not template.exists():
        image = cmd("docker", "create", "--network", "none", "python:3.12-slim").strip()
        try:
            staging = base / ("unpack-" + key)
            staging.mkdir()
            subprocess.run(["docker", "export", image, "-o", str(root / "fs.tar")], check=True)
            cmd("tar", "-xf", "fs.tar", "-C", str(staging))
            (root / "fs.tar").unlink()
            staging.rename(template)
        finally:
            cmd("docker", "rm", image)
    cmd("cp", "-a", "--reflink=auto", str(template), "rootfs")
    cmd("runc", "spec")
    cfg = json.loads((root / "config.json").read_text())
    cfg["root"]["readonly"] = False
    cfg["hostname"] = "theseus"
    cfg["process"].update(
        terminal=False,
        cwd="/workspace",
        user={"uid": 1001, "gid": 1001},
        capabilities={},
        noNewPrivileges=True,
        args=[
            "/bin/sh",
            "-c",
            "exec /usr/local/bin/python -u /program.py >>/workspace/console.log 2>&1",
        ],
    )
    cfg["linux"]["resources"].update(
        memory={"limit": 536870912}, pids={"limit": 64}, cpu={"quota": 100000, "period": 100000}
    )
    assert any(ns["type"] == "network" for ns in cfg["linux"]["namespaces"])
    cfg["mounts"] = [m for m in cfg["mounts"] if m["destination"] not in ("/dev/shm",)]
    data = root / "data"
    data.mkdir()
    cmd("chown", "1001:1001", str(data))
    (root / "rootfs/workspace").mkdir()
    cfg["mounts"].append(
        {
            "destination": "/workspace",
            "type": "bind",
            "source": str(data),
            "options": ["rbind", "rw", "nodev", "nosuid"],
        }
    )
    (root / "config.json").write_text(json.dumps(cfg))
    (root / "rootfs/program.py").write_text(body["script"])
    cmd("sh", "-c", f"runc run -d {identity} </dev/null >/dev/null 2>error.log")
    time.sleep(0.25)


def perform():
    if op == "create":
        prepare()
    if op == "snapshot":
        snap = root / ("snap-" + str(time.time_ns()))
        snap.mkdir()
        cmd(
            "runc",
            "checkpoint",
            "--file-locks",
            "--image-path",
            str(snap),
            "--work-path",
            str(snap),
            identity,
        )
        cmd("runc", "delete", identity, check=False)
        cmd("cp", "-a", "--reflink=auto", "data", str(snap / "data"))
        cmd("cp", "-a", "--reflink=auto", "rootfs", str(snap / "rootfs"))
        (snap / "complete").touch()
    if op == "restore":
        token = body["point"]
        if not re.fullmatch("snap-[0-9]+", token):
            raise ValueError("invalid snapshot")
        snap = root / token
        if not (snap / "complete").exists():
            raise ValueError("incomplete snapshot")
        if state() == "running":
            raise ValueError("请先保存当前进程检查点再切换")
        cmd("runc", "delete", identity, check=False)
        for name in ("data", "rootfs"):
            shutil.rmtree(root / name)
            cmd("cp", "-a", "--reflink=auto", str(snap / name), name)
        cmd(
            "runc",
            "restore",
            "-d",
            "--file-locks",
            "--image-path",
            str(snap),
            "--work-path",
            str(snap),
            identity,
        )
        time.sleep(0.3)
    if op == "stop":
        cmd("runc", "delete", "--force", identity, check=False)
    output = ""
    if op == "exec":
        output = cmd(
            "runc",
            "exec",
            "--user",
            "1001:1001",
            identity,
            "/bin/sh",
            "-c",
            "timeout 15 sh -c "
            + __import__("shlex").quote(body["command"])
            + " 2>&1 | head -c 12000",
            timeout=22,
        )
    log_path = root / "data/console.log"
    try:
        fd = os.open(log_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        try:
            st = os.fstat(fd)
            if stat.S_ISREG(st.st_mode):
                if st.st_size > 6000:
                    os.lseek(fd, st.st_size - 6000, os.SEEK_SET)
                tail_txt = os.read(fd, 6000).decode("utf-8", errors="replace")
                if tail_txt:
                    output = (output + "\n" + tail_txt) if output else tail_txt
        finally:
            os.close(fd)
    except OSError:
        pass
    return dict(
        status=state(),
        log=output,
        points=sorted(f.parent.name for f in root.glob("snap-*/complete")),
    )


try:
    print(json.dumps(perform()))
except Exception as exc:
    extra = ""
    for f in [root / "error.log", *root.glob("snap-*/*.log")]:
        if f.exists():
            extra += f.read_text(errors="replace")[-550:]
    print(json.dumps(dict(error=str(exc) + "\n" + extra[-1100:])))
