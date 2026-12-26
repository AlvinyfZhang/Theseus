import argparse
import os
import threading
import time
import webbrowser
from pathlib import Path

from . import engine, runtime
from .tasks import HOME, Case, catalog, dump, import_cases, read


def main():
    os.umask(0o077)
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    parser = argparse.ArgumentParser(prog="theseusctl")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--port", type=int, default=8765)
    serve.add_argument("--open", action="store_true")
    for name in ("doctor", "prepare", "tasks", "history"):
        sub.add_parser(name)
    run = sub.add_parser("run")
    run.add_argument("tasks", nargs="+", help="task ids, or all")
    run.add_argument("--agent", choices=engine.PROVIDERS, default="oracle")
    run.add_argument("--name", default="CLI 评测")
    run.add_argument("--model", default="")
    run.add_argument("--account", default="")
    run.add_argument("--answers", type=Path)
    run.add_argument("-n", type=int, default=2)
    run.add_argument("-k", type=int, default=1)
    run.add_argument("--wait", action="store_true")
    sub.add_parser("import").add_argument("path", type=Path)
    rank = sub.add_parser("rank")
    rank.add_argument("user")
    rank.add_argument("--repo", default="harbor-framework/harbor")
    sub.add_parser("show").add_argument("job")
    args = parser.parse_args()
    match args.command:
        case "serve":
            import uvicorn

            if args.open:
                url = f"http://127.0.0.1:{args.port}"
                threading.Timer(1.1, webbrowser.open, args=[url]).start()
            uvicorn.run(
                "theseus.server:app",
                host="127.0.0.1",
                port=args.port,
                access_log=False,
                proxy_headers=False,
            )
        case "doctor" | "prepare":
            if args.command == "prepare":
                runtime.prepare()
            print(dump(runtime.health()))
        case "tasks":
            for t in catalog().values():
                print(t["id"], t["title"], t["rule"], sep="\t")
        case "history":
            for j in engine.history():
                print(j["id"], j["status"], j["name"], j["counts"], sep="\t")
        case "import":
            import_cases(
                [
                    Case.model_validate_json(s)
                    for s in args.path.read_text().splitlines()
                    if s.strip()
                ]
            )
        case "rank":
            from .rank import snapshot

            print(dump(snapshot(args.repo, args.user)))
        case "show":
            print(dump(engine.summary(engine.locate(args.job), True)))
        case "run":
            tasks = list(catalog()) if args.tasks == ["all"] else args.tasks
            job = engine.enqueue(
                engine.Request(
                    name=args.name,
                    provider=args.agent,
                    tasks=tasks,
                    samples=args.k,
                    parallel=args.n,
                    model=args.model,
                    account=args.account,
                    answers=read(args.answers) if args.answers else {},
                )
            )
            print(job, flush=True)
            if args.wait:
                while (result := engine.summary(engine.locate(job)))["status"] in engine.ACTIVE:
                    time.sleep(1)
                print(dump(result["counts"]))
                raise SystemExit(0 if result["status"] == "done" else 1)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as e:
        raise SystemExit(str(e)) from e
