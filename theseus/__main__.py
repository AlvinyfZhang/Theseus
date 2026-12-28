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
    for name in ("doctor", "prepare", "tasks", "history", "update"):
        sub.add_parser(name)
    run = sub.add_parser("run")
    run.add_argument("tasks", nargs="+", help="task ids, or all")
    run.add_argument("--agent", choices=engine.PROVIDERS, default="oracle")
    run.add_argument("--harbor-agent", default="")
    run.add_argument("--harbor-env", default="")
    run.add_argument("--mode", choices=("agent", "direct", "fixed"), default="agent")
    run.add_argument("--raw", action="store_true")
    run.add_argument("--connection", default="")
    run.add_argument("--name", default="CLI 评测")
    run.add_argument("--model", default="")
    run.add_argument("--account", default="")
    run.add_argument("--answers", type=Path)
    run.add_argument("-n", type=int, default=2)
    run.add_argument("-k", type=int, default=1)
    run.add_argument("--wait", action="store_true")
    run.add_argument("--runtime", default="")
    run.add_argument("--instruction", default="")
    run.add_argument("--observations", type=Path)
    analysis = sub.add_parser("metrics")
    analysis.add_argument("jobs", nargs="+")
    analysis.add_argument("--scope", choices=["common", "all"], default="common")
    analysis.add_argument("--category", default="")
    sub.add_parser("matrix").add_argument("config", type=Path)
    sub.add_parser("feedback").add_argument("records", type=Path)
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
            print(dump(runtime.health(force=True)))
        case "update":
            from . import upstream

            print(dump(upstream.check()))
        case "tasks":
            for t in catalog().values():
                print(t["id"], t["title"], t["rule"], sep="\t")
        case "history":
            for j in engine.history():
                print(j["id"], j["status"], j["name"], j["counts"], sep="\t")
        case "metrics":
            from .analysis_api import Analysis, analyze

            print(dump(analyze(Analysis(ids=args.jobs, scope=args.scope, category=args.category))))
        case "matrix":
            from .analysis_api import Matrix, matrix

            print(dump(matrix(Matrix.model_validate_json(args.config.read_text()))))
        case "feedback":
            import json

            from .bench import ingest_records

            print(
                dump(
                    ingest_records(
                        [json.loads(s) for s in args.records.read_text().splitlines() if s.strip()]
                    )
                )
            )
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
                    mode=args.mode,
                    raw=args.raw,
                    connection=args.connection,
                    provider=args.agent,
                    harbor_agent=args.harbor_agent,
                    harbor_env=args.harbor_env,
                    tasks=tasks,
                    samples=args.k,
                    parallel=args.n,
                    model=args.model,
                    account=args.account,
                    runtime=args.runtime,
                    instruction=args.instruction,
                    observations=read(args.observations) if args.observations else {},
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
