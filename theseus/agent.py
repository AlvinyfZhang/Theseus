"""External Harbor agent. Local CLIs provide text, only Harbor executes task commands."""

import asyncio
import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities
from harbor.models.trajectories.trajectory import Trajectory

from .streaming import Timing, codex_stream, compatible
from .tasks import OUTPUT, read, save


def stamp():
    return datetime.now(UTC).isoformat()


def cli_command(provider, model):
    if provider == "claude":
        return [
            "claude",
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--tools",
            "",
            "--strict-mcp-config",
            "--no-session-persistence",
            "--permission-mode",
            "dontAsk",
        ] + (["--model", model] if model else [])
    args = [
        "codex",
        "exec",
        "--json",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "-c",
        'web_search="disabled"',
        "-c",
        'model_reasoning_effort="low"',
    ]
    if provider == "codex":
        args.append("--ignore-user-config")
    for flag in (
        "multi_agent",
        "shell_tool",
        "unified_exec",
        "apps",
        "plugins",
        "image_generation",
        "view_image",
    ):
        args.extend(["--disable", flag])
    return args + (["-m", model] if model else []) + ["-"]


def parse_cli(provider, raw):
    if provider == "claude":
        result = json.loads(raw)
        if result.get("is_error"):
            raise RuntimeError("Claude Code 请求失败，请检查 CC Switch 的供应商和可用额度")
        u = result.get("usage") or {}
        if "input_tokens" not in u or "output_tokens" not in u:
            return result["result"], None
        cache = int(u.get("cache_read_input_tokens") or 0)
        return result["result"], (
            int(u.get("input_tokens") or 0)
            + cache
            + int(u.get("cache_creation_input_tokens") or 0),
            int(u.get("output_tokens") or 0),
            cache,
        )
    response = None
    usage = None
    for line in raw.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        item = event.get("item", {})
        if event.get("type") == "item.completed" and item.get("type") == "agent_message":
            response = item["text"]
        if event.get("type") == "turn.completed":
            usage = event.get("usage") or {}
    if response is None or usage is None:
        raise RuntimeError("Codex 未返回完整答案，请检查登录状态和额度")
    if "input_tokens" not in usage or "output_tokens" not in usage:
        return response, None
    return response, (
        int(usage.get("input_tokens") or 0),
        int(usage.get("output_tokens") or 0),
        int(usage.get("cached_input_tokens") or 0),
    )


async def stream_claude(proc, prompt, timing):
    proc.stdin.write(prompt.encode())
    await proc.stdin.drain()
    proc.stdin.close()
    result = None
    async for line in proc.stdout:
        try:
            frame = json.loads(line)
        except ValueError:
            continue
        if frame.get("type") == "stream_event":
            delta = frame.get("event", {}).get("delta") or {}
            if delta.get("type") == "text_delta":
                timing.delta(delta.get("text"))
        if frame.get("type") == "system":
            timing.model = frame.get("model") or timing.model
        if frame.get("type") == "result":
            result = frame
    if await proc.wait() or not result:
        raise ValueError("Claude Code 未完整返回，请检查供应商配置")
    timing.cost = result.get("total_cost_usd")
    return parse_cli("claude", json.dumps(result))


async def ask_cli(provider, model, prompt, timing=None):
    with tempfile.TemporaryDirectory(prefix="theseus-") as cwd:
        env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith(
                (
                    "THESEUS_",
                    "HARBOR_",
                    "DOCKER_",
                    "CODEX_THREAD",
                    "CODEX_SANDBOX",
                    "CODEX_INTERNAL",
                )
            )
            and k not in ("PYTHONPATH", "CLAUDECODE", "CODEX_CI")
        }
        if provider == "codex":
            for key in ("OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"):
                env.pop(key, None)
        proc = await asyncio.create_subprocess_exec(
            *cli_command(provider, model),
            cwd=cwd,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL if provider == "claude" else asyncio.subprocess.PIPE,
            limit=4194304,
        )
        try:
            if provider == "claude":
                return await asyncio.wait_for(
                    stream_claude(proc, prompt, timing or Timing()), timeout=165
                )
            out, err = await asyncio.wait_for(proc.communicate(prompt.encode()), timeout=165)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode:
            # Raw provider errors can contain credentials or response headers.
            data = (out + err).lower()
            if b"limit" in data or b"quota" in data:
                raise RuntimeError("供应商额度不足或达到速率限制，请检查用量")
            raise RuntimeError(
                f"{provider} CLI 退出码 {proc.returncode}，请检查命令版本、登录和模型设置"
            )
        return parse_cli(provider, out.decode(errors="replace"))


class WorkbenchAgent(BaseAgent):
    capabilities = AgentCapabilities(atif=True)

    @staticmethod
    def name():
        return "theseus-" + os.getenv("THESEUS_PROVIDER", "codex")

    def version(self):
        return "0.4.0"

    async def setup(self, environment):
        pass

    async def run(self, instruction, environment, context):
        provider = os.getenv("THESEUS_PROVIDER", "codex")
        model = os.getenv("THESEUS_MODEL", "")
        task = self.logs_dir.parent.name.split("__")[0]
        managed = instruction.rstrip().endswith(OUTPUT)
        steps = [dict(step_id=1, source="user", timestamp=stamp(), message=instruction)]
        totals = [0, 0, 0]

        def record(reply, usage, command=None, observation=None):
            step = dict(step_id=len(steps) + 1, source="agent", timestamp=stamp(), message=reply)
            if usage is not None:
                for i, value in enumerate(usage):
                    totals[i] += int(value or 0)
                step["metrics"] = dict(
                    prompt_tokens=int(usage[0] or 0),
                    completion_tokens=int(usage[1] or 0),
                    cached_tokens=int(usage[2] or 0),
                )
                context.n_input_tokens, context.n_output_tokens, context.n_cache_tokens = totals
            if calls and all(c.get("cost_usd") is not None for c in calls):
                context.cost_usd = sum(float(c["cost_usd"]) for c in calls)
            if command:
                ref = f"shell-{len(steps)}"
                step["tool_calls"] = [
                    dict(tool_call_id=ref, function_name="shell", arguments=dict(command=command))
                ]
                step["observation"] = dict(results=[dict(source_call_id=ref, content=observation)])
            steps.append(step)
            trace = Trajectory(
                agent=dict(
                    name=self.name(),
                    version=self.version(),
                    model_name=(calls[-1].get("model") if calls else None) or model or None,
                ),
                session_id=self.session_id,
                steps=steps,
                final_metrics=dict(
                    total_prompt_tokens=context.n_input_tokens,
                    total_completion_tokens=context.n_output_tokens,
                    total_cached_tokens=context.n_cache_tokens,
                    total_steps=len(steps),
                ),
            )
            save(
                self.logs_dir / "trajectory.json",
                trace.model_dump(mode="json", exclude_none=True),
            )

        calls = []
        spec = read(Path(os.environ.get("THESEUS_ANSWERS", "not-set")).parent / "manifest.json", {})

        async def ask(prompt):
            if spec.get("instruction"):
                prompt = spec["instruction"] + "\n\n" + prompt
            timing = Timing(self.logs_dir / "live.json")
            if provider == "service":
                from .service import request

                case = next(c for c in spec["cases"] if c["id"] == task)
                result, usage = await request(
                    model, case, self.logs_dir.parent.name, spec.get("instruction", ""), timing
                )
                calls.append(timing.finish(usage))
                save(
                    self.logs_dir / "telemetry.json",
                    dict(calls=calls, service=result.model_dump(exclude={"answer"})),
                )
                return result.answer, usage
            if provider == "chatgpt":
                from .plan import infer

                reply, usage = await infer(
                    os.environ["THESEUS_ACCOUNT"], model, prompt, timing, spec.get("inference")
                )
            elif provider in ("codex-stream", "switch-codex"):
                reply, usage = await codex_stream(
                    prompt, model, timing, configured=provider == "switch-codex"
                )
            elif provider == "mlx":
                from .training import Prompt, generation

                output = await asyncio.to_thread(
                    generation,
                    model,
                    Prompt(
                        prompt=prompt,
                        limit=int((spec.get("inference") or {}).get("num_predict") or 512),
                    ),
                )
                reply = output["answer"]
                usage = (output["input"], output["output"], 0)
                timing.model = model
            elif provider == "classifier":
                from .quality import classify, model_data

                question = next(t["prompt"] for t in spec["cases"] if t["id"] == task)
                reply, usage = classify(model_data(model), question), None
                timing.model = model
            elif provider == "compatible":
                from .direct import connection

                reply, usage = await compatible(
                    prompt,
                    model,
                    timing,
                    connection(spec.get("connection", "")),
                    spec.get("inference"),
                )
            elif provider == "ollama":
                from .direct import ollama

                reply, usage = await ollama(prompt, model, timing, False, spec.get("inference"))
            else:
                reply, usage = await ask_cli(provider, model, prompt, timing)
            calls.append(dict(timing.finish(usage), server=getattr(timing, "server", {})))
            save(self.logs_dir / "telemetry.json", dict(calls=calls))
            return reply, usage

        if os.getenv("THESEUS_RUNTIME"):
            from .lab_runtime import execute_runtime

            if await execute_runtime(
                self, environment, instruction, ask, record, steps, managed, provider
            ):
                return

        if managed:
            if provider == "submit":
                reply = read(Path(os.environ["THESEUS_ANSWERS"]))[task]
                usage = None
            else:
                prompt = (
                    "请独立完成以下题目，直接输出最终答案的纯文本，不要使用工具、解释或 Markdown 围栏。平台负责保存文件。\n\n"
                    + instruction.rstrip().removesuffix(OUTPUT)
                )
                reply, usage = await ask(prompt)
            record(reply, usage)
            with tempfile.TemporaryDirectory() as d:
                path = Path(d) / "answer.txt"
                path.write_text(reply)
                await environment.upload_file(source_path=path, target_path="/tmp/answer.txt")
            return

        # Native single-step tasks can require a multi-turn session in the sandbox.
        import re

        max_turns = max(1, min(30, int(os.getenv("THESEUS_MAX_TURNS", "12"))))
        cmd_timeout = max(10, min(600, int(os.getenv("THESEUS_CMD_TIMEOUT", "90"))))
        history = ""
        for n in range(max_turns):
            prompt = (
                "You control a separate Linux container through JSON. Never call tools on the host. "
                'Reply only with {"command":"one shell command"} to run in the container, or {"done":true} '
                "when finished. You may combine shell commands with a script. No Markdown. "
                f"Complete all work within {max_turns} responses. Do not read or alter tests, solutions or logs.\nTask:\n"
                + instruction
                + f"\nResponse {n + 1} of {max_turns}. History:\n"
                + history
            )
            reply, usage = await ask(prompt)
            raw_json = reply.strip()
            m = re.search(r"```(?:json)?\s*\n(.*?)\n?```", raw_json, re.S | re.I)
            if m:
                raw_json = m.group(1).strip()
            try:
                action = json.loads(raw_json)
                if not isinstance(action, dict):
                    raise ValueError()
            except ValueError:
                action = {}
            if action.get("done") is True:
                record(reply, usage)
                return
            cmd = action.get("command")
            if not isinstance(cmd, str) or not cmd.strip() or len(cmd) > 20000:
                record(reply, usage)
                history += "Invalid format. Return one JSON object as instructed.\n"
                continue
            res = await environment.exec(command=cmd, timeout_sec=cmd_timeout)
            obs = f"Exit {res.return_code}\n{res.stdout or ''}\n{res.stderr or ''}"[:6000]
            record(reply, usage, cmd, obs)
            history = (history + f"$ {cmd}\n{obs}\n")[-24000:]
