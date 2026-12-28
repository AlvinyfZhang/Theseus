"""Versioned per-trial measurements, including live and user-supplied evidence."""

import math
import re
from collections import defaultdict
from statistics import fmean, median

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .cache import MEASURE_CACHE, stat_stamp
from .check import strip_refs
from .evidence import retrieve
from .tasks import read


class Price(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    input: float = Field(ge=0, le=1e7)
    output: float = Field(ge=0, le=1e7)
    cached: float | None = Field(default=None, ge=0, le=1e7)


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    latency_ms: float | None = Field(default=None, gt=0, le=86400000)
    first_token_ms: float | None = Field(default=None, ge=0, le=86400000)
    input_tokens: int | None = Field(default=None, ge=0, le=10**10)
    output_tokens: int | None = Field(default=None, ge=0, le=10**10)
    cached_tokens: int | None = Field(default=None, ge=0, le=10**10)
    cost_usd: float | None = Field(default=None, ge=0, le=1e8)
    retrieved: list[str] | None = Field(default=None, max_length=1000)
    citations: list[str] | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def validate_ranges(self):
        if (
            self.first_token_ms is not None
            and self.latency_ms is not None
            and self.first_token_ms > self.latency_ms
        ):
            raise ValueError("首 token 耗时超过回答总时长")
        if self.cached_tokens is not None and self.cached_tokens > (self.input_tokens or 0):
            raise ValueError("缓存 token 超过输入 token")
        return self


# Unit, optimization direction (0 = descriptive only), optional scoring reference.
DEFS = [
    ("accuracy", "回答准确率", "%", 1, 100, "有效回答类试验中达到验收标准的比例（不含异常）。"),
    (
        "effective_accuracy",
        "回答综合准确率",
        "%",
        1,
        100,
        "回答类题目通过数 / 计划回答试验数（异常与未完成计 0，消除幸存者偏差）。",
    ),
    (
        "answer_recall",
        "答案要点召回率",
        "%",
        1,
        100,
        "仅对关键词或行集合题，按每题答出的标准要点比例取均值（已剔除引用标记）。",
    ),
    (
        "unsupported",
        "人工核定幻觉率",
        "%",
        -1,
        2,
        "仅统计已完成人工事实核验的回答。标为含无依据陈述的数量 / 已核验数。未核验不计。",
    ),
    ("pass_rate", "任务通过率", "%", 1, 100, "全部有效试验中，奖励至少 1 的比例（不含异常）。"),
    (
        "effective_pass_rate",
        "任务综合通过率",
        "%",
        1,
        100,
        "通过试验数 / 计划试验总数（异常与缺失计 0，消除幸存者偏差）。",
    ),
    (
        "macro_pass_rate",
        "按题宏平均通过率",
        "%",
        1,
        100,
        "先按每道任务计算通过率，再跨任务等权平均，防止单题多采样失衡。",
    ),
    ("success", "执行成功率", "%", 1, 100, "有效判分试验占计划试验的比例，异常和缺失均计入分母。"),
    ("mean_reward", "平均奖励", "", 1, 1, "原始有效奖励的均值。不同奖励尺度不宜直接比较。"),
    (
        "recall",
        "资料召回率",
        "%",
        1,
        100,
        "每题检索到的相关资料数 / 标注相关数，再按试验取平均。需要标注相关资料。",
    ),
    ("precision", "检索精确率", "%", 1, 100, "检索列表中相关资料的占比。空检索列表按 0 计。"),
    ("f1", "检索 F1", "%", 1, 100, "逐题计算召回率和检索精确率的调和平均。"),
    ("mrr", "首条相关结果 MRR", "", 1, 1, "首条相关资料排名的倒数，未命中记为 0。"),
    ("citation_recall", "引用召回率", "%", 1, 100, "回答中命中的相关资料 ID 数 / 标注相关数。"),
    (
        "citation_precision",
        "引用准确率",
        "%",
        1,
        100,
        "有效相关资料 ID 占引用总数的比例，不判断资料能否支持具体句子。",
    ),
    (
        "refs",
        "平均引用资料总数",
        "份",
        0,
        0,
        "每份回答按资料 ID 和 URL 去重，识别 [ref:ID]、网址及导入引用。",
    ),
    ("retrieved", "平均检索资料数", "份", 0, 0, "来自内置检索或实测导入的资料 ID，按 ID 去重。"),
    (
        "latency",
        "平均回答耗时",
        "ms",
        -1,
        5000,
        "单次试验全部模型请求墙钟时间之和。旧模型记录采用 Agent 执行时间，单独标明来源。",
    ),
    ("p50", "回答耗时 P50", "ms", -1, 5000, "按近邻秩法计算，包含多轮请求。"),
    ("p95", "回答耗时 P95", "ms", -1, 12000, "按近邻秩法计算，包含多轮请求。"),
    (
        "ttft",
        "首 token 平均延迟",
        "ms",
        -1,
        1500,
        "从首个请求发起到首段非空可见文本，含客户端启动。非流式记录无法补算。",
    ),
    ("ttft95", "首 token P95", "ms", -1, 3500, "首个可见文本延迟的 95 分位数。"),
    (
        "tps",
        "平均回答速度",
        "token/s",
        1,
        35,
        "逐题输出 token / 模型请求总时长（端到端吞吐，含首段等待）。",
    ),
    (
        "decode_tps",
        "纯解码速度",
        "token/s",
        1,
        45,
        "剔除首段延迟后的纯输出生成速率（或 Ollama 服务端 eval_duration 速率）。",
    ),
    (
        "tpot",
        "单 Token 解码延迟",
        "ms",
        -1,
        35,
        "每输出一个 token 的平均解码间隔（TPOT，越小越流畅）。",
    ),
    ("cps", "平均文本速度", "字符/s", 1, 20, "实际回答字符数 / 请求总时长。"),
    (
        "length",
        "平均回答长度",
        "字符",
        0,
        0,
        "最终回答的 Unicode 码点数，含引用标记。终端任务使用最后一次模型输出。",
    ),
    (
        "tokens",
        "平均 token 消耗",
        "token",
        -1,
        5000,
        "每次试验输入与输出 token 之和，缓存只计一次。",
    ),
    ("input", "平均输入", "token", 0, 0, "包含已缓存输入。"),
    ("output", "平均输出", "token", 0, 0, "计入该试验所有轮次。"),
    ("cache", "平均缓存命中", "token", 0, 0, "仅使用提供方或导入记录返回的缓存量。"),
    (
        "cost",
        "平均成本",
        "USD",
        -1,
        0.05,
        "优先使用报告的成本，缺失时可按每百万 token 自定义价格估算。套餐消耗不自动折成美元。",
    ),
    ("total_cost", "总成本", "USD", 0, 0, "只有所选试验费用齐全时才计算。"),
    (
        "per_pass",
        "每次通过成本",
        "USD",
        -1,
        0.1,
        "同一范围的全部已知费用之和 / 通过试验数。需全部有费用且至少通过一次。",
    ),
    (
        "tokens_per_pass",
        "每次通过消耗",
        "token",
        -1,
        6000,
        "全部试验 token / 通过数。需全部有 token 且至少通过一次。",
    ),
    ("calls", "平均请求轮数", "次", 0, 0, "实际发起并收到结果的模型请求次数。"),
    ("tools", "平均工具调用", "次", 0, 0, "记录在 ATIF 中的外部工具调用次数。"),
    ("duration", "平均试验耗时", "s", -1, 30, "含沙箱启动、判分、回收和 Agent 执行。"),
    ("error_rate", "试验异常率", "%", -1, 1, "已完成试验中无法判分的比例。"),
]
DEFINITIONS = [
    dict(id=i, label=label, unit=u, direction=d, target=t, note=n) for i, label, u, d, t, n in DEFS
]


_URL_TRAIL = ".,;。，；、】」》”’`!?:)"


def _clean_url(raw: str) -> str:
    url = raw
    while url and url[-1] in _URL_TRAIL:
        if url[-1] == ")" and url.count("(") >= url.count(")"):
            break
        url = url[:-1]
    return url.rstrip("/")


def citations(text, known_ids=None):
    found = [m.strip() for m in re.findall(r"\[ref:\s*([A-Za-z0-9_.-]+)\s*\]", text, re.I)]
    if known_ids:
        known = {k.casefold(): k for k in known_ids}
        for m in re.findall(r"\[([A-Za-z0-9_.-]+)\]", text):
            if m.casefold() in known:
                found.append(known[m.casefold()])
    urls = [_clean_url(s) for s in re.findall(r'https?://[^\s<>\]"’\'、，。；】」》）]+', text)]
    return list(dict.fromkeys(x for x in [*found, *urls] if x))


def _step_text(message):
    if isinstance(message, str):
        return message
    if isinstance(message, list):
        parts = [
            str(p.get("text", ""))
            for p in message
            if isinstance(p, dict) and p.get("text") is not None
        ]
        return "\n".join(parts) if parts else None
    return None


def measurement(path, trial, case, spec, prices=None):
    eff_price = prices if prices is not None else spec.get("price")
    price_key = (
        prices is not None,
        tuple(sorted(eff_price.items())) if isinstance(eff_price, dict) else None,
    )
    cache_key = None
    if (path / "result.json").is_file() and spec.get("provider") != "submit":
        cache_key = (
            str(path),
            case["id"],
            case.get("version"),
            trial.get("score"),
            trial.get("status"),
            stat_stamp(path / "agent/telemetry.json"),
            stat_stamp(path / "agent/trajectory.json"),
            stat_stamp(path / "verifier/check.json"),
            price_key,
        )
        cached = MEASURE_CACHE.get(cache_key)
        if cached is not None:
            return dict(cached, values=dict(cached["values"]), meta=dict(cached["meta"]))
    events = read(path / "agent/telemetry.json", {}) or {}
    calls = events.get("calls", [])
    trace = read(path / "agent/trajectory.json", {}) or {}
    steps = [s for s in trace.get("steps", []) if s.get("source") == "agent"]
    reply = _step_text(steps[-1].get("message")) if steps else None
    check = read(path / "verifier/check.json", {}) or {}
    if isinstance(check.get("actual"), str):
        reply = check["actual"]
    elif check.get("oversize"):
        reply = None
    manual = spec.get("provider") == "submit"
    override = spec.get("observations", {}).get(case["id"], {}) if manual else {}
    external = spec.get("provider") == "service"
    if external:
        override = events.get("service", {})
    answer = case.get("rule") != "native" or case.get("text_answer")
    valid = trial["score"] is not None
    ok = trial["status"] == "pass"
    v = dict(
        pass_rate=100 * int(ok) if valid else None,
        mean_reward=trial.get("score"),
        accuracy=100 * int(ok) if answer and valid else None,
        duration=trial.get("seconds"),
        error_rate=0 if valid else 100,
        tools=sum(len(s.get("tool_calls") or []) for s in steps) if steps and not manual else None,
    )
    meta = dict(
        source="无计时",
        price="无价格",
        model=spec.get("model") or "",
        retrieval="未检索",
        answer_task=bool(answer),
    )
    if calls:
        v.update(
            latency=sum(c["elapsed_ms"] for c in calls),
            ttft=calls[0].get("first_token_ms"),
            calls=len(calls),
        )
        meta.update(
            source="无 Agent 直测" if spec.get("mode") == "direct" else "客户端实测",
            model=calls[0].get("model") or meta["model"],
            finish=(calls[-1].get("server") or {}).get("done_reason"),
            prompt_digest=calls[0].get("prompt_sha256"),
        )
    elif manual:
        v.update(latency=override.get("latency_ms"), ttft=override.get("first_token_ms"))
        if v["latency"] is not None or v["ttft"] is not None:
            meta["source"] = "导入观测"
    elif steps and (secs := trial.get("phases", {}).get("agent_execution")) is not None:
        v.update(latency=secs * 1000, calls=len(steps))
        meta["source"] = "历史执行阶段"
    for key in ("input", "output", "cache"):
        v[key] = (
            override.get(("cached" if key == "cache" else key) + "_tokens")
            if manual
            else trial.get(key)
        )
    if calls and any(c.get("usage") is None for c in calls):
        v.update(input=None, output=None, cache=None)
    if spec.get("provider") == "ollama":
        v["cache"] = None
    if v["input"] is not None and v["output"] is not None:
        v["tokens"] = v["input"] + v["output"]
    provider_cost = override.get("cost_usd") if manual else trial.get("cost")
    if provider_cost is None and calls and all(c.get("cost_usd") is not None for c in calls):
        provider_cost = sum(c["cost_usd"] for c in calls)
    # Explicit per-analysis user price override takes precedence; otherwise prefer provider cost.
    price = prices if prices is not None else spec.get("price")
    cost = None
    if prices is not None and v.get("tokens") is not None:
        cached = max(0, v.get("cache") or 0)
        uncached = max(0, v["input"] - cached)
        cprice = price.get("cached")
        cost = (
            uncached * price["input"]
            + cached * (price["input"] if cprice is None else cprice)
            + v["output"] * price["output"]
        ) / 1e6
        meta["price"] = "自定义估算"
    elif provider_cost is not None:
        cost = provider_cost
        meta["price"] = "导入费用" if manual else "提供方费用"
    elif price and v.get("tokens") is not None:
        cached = max(0, v.get("cache") or 0)
        uncached = max(0, v["input"] - cached)
        cprice = price.get("cached")
        cost = (
            uncached * price["input"]
            + cached * (price["input"] if cprice is None else cprice)
            + v["output"] * price["output"]
        ) / 1e6
        meta["price"] = "自定义估算"
    v["cost"] = cost
    refs = override.get("citations")
    known_doc_ids = list((case.get("documents") or {}).keys())
    if isinstance(reply, str):
        v["length"] = len(reply)
        if refs is None:
            refs = citations(reply, known_ids=known_doc_ids)
    if case.get("rule") in ("keywords", "set") and isinstance(reply, str):
        clean_reply = (
            strip_refs(reply) if (case.get("documents") or "[ref:" in reply.lower()) else reply
        )
        keys = {k.strip() for k in case["expected"].splitlines() if k.strip()}
        if case["rule"] == "keywords":
            hits = sum(k.casefold() in clean_reply.casefold() for k in keys)
        else:
            hits = len(keys & {k.strip() for k in clean_reply.splitlines() if k.strip()})
        if keys:
            v["answer_recall"] = 100 * hits / len(keys)
    if external:
        v["tools"] = len(override["tools"]) if override.get("tools") is not None else None
        v["calls"] = override.get("model_calls")
        rep_ttft = override.get("first_token_ms")
        if v.get("ttft") is None and rep_ttft is not None:
            if v.get("latency") is None or rep_ttft <= v["latency"]:
                v["ttft"] = rep_ttft
                meta["source"] = "总耗时实测 · 首段由 Agent 上报"
        meta["tools"] = override.get("tools")
    if refs is not None:
        refs = list(dict.fromkeys(refs))
        v["refs"] = len(refs)
        meta["citations"] = refs
    if v.get("latency") and v["latency"] > 0:
        for raw, out in (("length", "cps"), ("output", "tps")):
            if v.get(raw) is not None:
                v[out] = v[raw] * 1000 / v["latency"]
    # Pure decode speed & TPOT (excludes TTFT / cold setup).
    if v.get("output") and v["output"] > 0 and calls:
        eval_ns = sum(
            (c.get("server") or {}).get("eval_duration") or 0
            for c in calls
            if isinstance(c.get("server"), dict)
        )
        if eval_ns > 0 and all((c.get("server") or {}).get("eval_duration") for c in calls):
            gen_ms = eval_ns / 1e6
        else:
            spans = [
                c["last_text_ms"] - c["first_token_ms"]
                for c in calls
                if c.get("first_token_ms") is not None
                and c.get("last_text_ms") is not None
                and c["last_text_ms"] > c["first_token_ms"]
            ]
            gen_ms = sum(spans) if len(spans) == len(calls) else 0
        if gen_ms > 0:
            v["decode_tps"] = v["output"] * 1000 / gen_ms
            v["tpot"] = gen_ms / max(v["output"] - 1, 1)
    found = override.get("retrieved")
    if found is not None:
        meta["retrieval"] = "Agent 上报" if external else "导入检索"
    elif external:
        meta["retrieval"] = "Agent 未上报"
    elif case.get("retrieved") is not None and not manual:
        found = case["retrieved"]
        meta["retrieval"] = "任务冻结检索"
    elif case.get("documents") and calls and not manual and spec.get("provider") != "classifier":
        frozen_ret = read(
            path.parent.parent.parent / "dataset" / case["id"] / "theseus-retrieval.json", {}
        )
        if isinstance(frozen_ret, dict) and frozen_ret.get("retrieved") is not None:
            found = frozen_ret["retrieved"]
            meta["retrieval"] = "任务冻结检索"
        else:
            found = retrieve(case.get("prompt", ""), case["documents"], case.get("top_k", 3))
            meta["retrieval"] = "本地 BM25"
    gold = set(case.get("relevant") or [])
    if found is not None:
        found = list(dict.fromkeys(found))
        meta["retrieved"] = found
        v["retrieved"] = len(found)
        if gold:
            hit = len(set(found) & gold)
            v.update(
                recall=100 * hit / len(gold),
                precision=100 * hit / max(len(found), 1),
                f1=200 * hit / (len(found) + len(gold)),
                mrr=next((1 / i for i, k in enumerate(found, 1) if k in gold), 0),
            )
    if refs is not None and gold:
        gold_ci = {g.casefold() for g in gold}
        matched = sum(1 for r in refs if r.casefold() in gold_ci)
        v.update(
            citation_recall=100 * matched / len(gold),
            citation_precision=100 * matched / max(len(refs), 1),
        )
    out = dict(id=trial["id"], task=case["id"], values=v, meta=meta)
    if cache_key is not None:
        MEASURE_CACHE.set(cache_key, out)
        return dict(out, values=dict(v), meta=dict(meta))
    return out


def aggregate(rows, planned, planned_answer=None):
    def values(k):
        return [r["values"][k] for r in rows if r["values"].get(k) is not None]

    def metric(value, n):
        return dict(value=value, n=n)

    out = {}
    for key, *_ in DEFS:
        data = values(key)
        out[key] = metric(fmean(data) if data else None, len(data))
    lat_vs = sorted(values("latency"))
    out["p50"] = metric(median(lat_vs) if lat_vs else None, len(lat_vs))
    for key, raw, pct in [("p95", "latency", 0.95), ("ttft95", "ttft", 0.95)]:
        vs = sorted(values(raw))
        out[key] = metric(vs[math.ceil(len(vs) * pct) - 1] if vs else None, len(vs))
    passed = sum(x == 100 for x in values("pass_rate"))
    valid_count = len(values("pass_rate"))
    out["success"] = metric(min(100.0, 100 * valid_count / planned) if planned else None, planned)
    out["effective_pass_rate"] = metric(
        min(100.0, 100 * passed / planned) if planned else None, planned
    )
    ans_passed = sum(x == 100 for x in values("accuracy"))
    ans_total = (
        planned_answer
        if planned_answer is not None
        else (
            planned
            if any((r.get("meta") or {}).get("answer_task", True) for r in rows)
            and values("accuracy")
            else 0
        )
    )
    out["effective_accuracy"] = metric(
        min(100.0, 100 * ans_passed / ans_total) if ans_total else None, ans_total
    )
    by_task = defaultdict(list)
    for r in rows:
        pr = r["values"].get("pass_rate")
        if pr is not None and r.get("task"):
            by_task[r["task"]].append(pr)
    out["macro_pass_rate"] = metric(
        fmean(fmean(v) for v in by_task.values()) if by_task else None, len(by_task)
    )
    for key, raw in [("total_cost", "cost"), ("per_pass", "cost"), ("tokens_per_pass", "tokens")]:
        vals = values(raw)
        divisor = 1 if key == "total_cost" else passed
        out[key] = metric(
            sum(vals) / divisor if divisor and vals and len(vals) == planned else None, len(vals)
        )
    return out
