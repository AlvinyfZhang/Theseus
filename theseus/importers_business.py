"""Construct inspectable single-step Harbor packages for specialist and domain tests."""

import csv
import hashlib
import io
import json
import math
import re
import shutil
from pathlib import Path

from . import tasks
from .evidence import retrieve
from .importers_verifier import clinical_f1, slide_score, sql_case

SAMPLES = {
    "sql": {
        "title": "已付订单分组汇总",
        "prompt": "统计已支付订单，按地区汇总金额，依地区升序返回地区和总金额。",
        "ordered": True,
        "databases": [
            {
                "orders": {
                    "columns": ["region", "status", "amount"],
                    "rows": [["A", "paid", 12], ["A", "pending", 4], ["B", "paid", 21]],
                }
            },
            {
                "orders": {
                    "columns": ["region", "status", "amount"],
                    "rows": [
                        ["Z", "paid", 4],
                        ["A", "paid", 9],
                        ["Z", "pending", 100],
                        ["Z", "paid", 6],
                    ],
                }
            },
        ],
        "sql": "SELECT region, sum(amount) FROM orders WHERE status = 'paid' GROUP BY region ORDER BY region",
    },
    "code": {
        "title": "清洗工单编号",
        "prompt": "从标准输入读取一行空格分隔的工单号，按首次出现顺序去重。输出用英文逗号连接的编号。",
        "solution": "print(','.join(dict.fromkeys(input().split())))",
        "cases": [
            {"stdin": "A B A C\n", "stdout": "A,B,C\n"},
            {"stdin": "Z Z\n", "stdout": "Z\n"},
            {"stdin": "\n", "stdout": "\n"},
        ],
    },
    "ppt": {
        "title": "经营复盘一页稿",
        "prompt": "做一页经营复盘。标题为本月经营，正文说明本月收入为 26 万元。",
        "keywords": ["本月经营", "26 万元"],
        "pages": 1,
        "reference": {
            "slides": [
                {
                    "boxes": [
                        {
                            "role": "title",
                            "text": "本月经营",
                            "x": 80,
                            "y": 90,
                            "w": 1080,
                            "h": 110,
                            "size": 62,
                        },
                        {
                            "role": "body",
                            "text": "本月收入 26 万元",
                            "x": 80,
                            "y": 260,
                            "w": 1080,
                            "h": 100,
                            "size": 36,
                        },
                    ]
                }
            ]
        },
    },
    "skyline": {
        "title": "筛选订单",
        "seed": "订单 A 100 元，B 70 元，C 45 元，按我后续的条件筛选。",
        "personas": ["谨慎的数据分析师", "需要核对日报的运营专员"],
        "levels": [
            {"turns": ["列出超过 60 元的订单号，只输出英文逗号分隔的编号。"], "expected": "A,B"},
            {
                "turns": ["先筛选金额超过 60 元的订单。", "移除 A。只返回剩余订单号。"],
                "expected": "B",
            },
            {
                "turns": [
                    "只取金额超过 60 元的订单。",
                    "将其中每笔金额减去 10 元。",
                    "返回所选订单调整后的总金额，只输出数字。",
                ],
                "expected": "150",
                "rule": "number",
            },
        ],
    },
    "rag": {
        "title": "合同证据核对",
        "prompt": "根据合同条款，交付期限为几天？仅输出天数的数字。",
        "rule": "number",
        "expected": "15",
        "documents": {
            "contract": "合同条款第 2 条，交付期限为 15 天。",
            "appendix": "验收联系人为项目组。",
            "payment": "付款时间为验收后 30 天。",
        },
        "relevant": ["contract"],
        "top_k": 2,
    },
    "legal": {
        "title": "示例条款 · 交付延期依据",
        "prompt": "本题仅按给出的虚构项目合同判断。甲方要求延期 10 天，超过双方约定的最长延期期限多少天？只回答数字。",
        "documents": {
            "amendment": "项目合同最新补充条款：最长延期期限 4 天。原交付延期条款同时失效。",
            "old": "项目合同原交付延期条款：最长延期期限 9 天。",
            "other": "售后响应期限为 2 天。",
        },
        "relevant": ["amendment"],
        "top_k": 2,
        "expected": "6",
        "rule": "number",
    },
    "diff": {
        "title": "合同变更核对",
        "prompt": "旧稿：交付时间为周四，验收期三日，付款周期五日。新稿：交付时间为周五，验收期两日，付款周期五日。逐行输出所有发生变化的字段名。",
        "expected": "交付时间\n验收期",
        "rule": "set",
    },
    "ocr": {
        "title": "OCR 结果校正",
        "prompt": "识别初稿为 订单号 AB-l03。编号格式为 AB 加短横线和三个数字。请将 l 校正为 1 并返回完整一行。",
        "expected": "订单号 AB-103",
    },
    "xbench": {
        "id": "local-1",
        "prompt": "按材料回答，示例城市有 4 个园区，每个园区有 3 个站点，共有几个站点？仅返回数字。",
        "answer": "12",
    },
    "clinenv": {
        "subject_id": "synthetic",
        "hadm_id": "demo",
        "stages": [
            {
                "context_range": [0, 1],
                "visible_events": [{"text": "合成编码核对样例，记录标记为 TEST-A。"}],
                "gts": [{"type": "diagnosis", "icd_code": "TEST-A"}],
            }
        ],
    },
    "mapping": {
        "source_id": "demo-a",
        "question": "只返回两个十进制数 3 与 4 的和。",
        "answer": "7",
        "rule": "number",
    },
}

NAMES = {
    "sql": "DP / Text2SQL",
    "code": "Coding Agent",
    "ppt": "PPT 设计",
    "skyline": "Skyline 多轮",
    "rag": "RAG 与垂域问答",
    "ocr": "OCR 与文本校正",
    "legal": "合同证据核验",
    "diff": "条款文本比对",
    "xbench": "X-Bench · DeepSearch",
    "clinenv": "ClinEnv · 阶段复核",
    "mapping": "自定义字段映射",
}


def parse_rows(text):
    s = text.lstrip("\ufeff \t\n\r")
    if not s:
        raise ValueError("请先填入源数据")
    if s.startswith(("[", "{")):
        try:
            rows = json.loads(s)
            if isinstance(rows, dict):
                rows = [rows]
        except json.JSONDecodeError:
            rows = [json.loads(line) for line in s.splitlines() if line.strip()]
    else:
        rows = list(csv.DictReader(io.StringIO(s)))
    if (
        not isinstance(rows, list)
        or not 1 <= len(rows) <= 2000
        or not all(isinstance(r, dict) for r in rows)
    ):
        raise ValueError("每批需要 1～2000 个源对象")
    return rows


def label(value):
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def check_sql(row):
    dbs = row["databases"]
    if not isinstance(dbs, list) or not 2 <= len(dbs) <= 16:
        raise ValueError("需要一份样本数据库及至少一份同结构的隐藏数据库")
    schema = None
    for db in dbs:
        if not isinstance(db, dict) or not 1 <= len(db) <= 32:
            raise ValueError("每个数据库需要 1～32 张表")
        current = {}
        for name, spec in db.items():
            cols = spec["columns"]
            if (
                not isinstance(cols, list)
                or not 1 <= len(cols) <= 100
                or len(set(cols)) != len(cols)
                or any(not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,48}", n) for n in (name, *cols))
            ):
                raise ValueError("列名需唯一，表名与列名使用字母、数字或下划线")
            records = spec["rows"]
            if (
                not isinstance(records, list)
                or len(records) > 5000
                or any(
                    not isinstance(row, list)
                    or len(row) != len(cols)
                    or any(
                        val is not None
                        and (
                            isinstance(val, bool)
                            or not isinstance(val, (str, int, float))
                            or (isinstance(val, float) and not math.isfinite(val))
                        )
                        for val in row
                    )
                    for row in records
                )
            ):
                raise ValueError("数据列需与表结构匹配，每张表最多 5000 行")
            current[name] = cols
        if schema and current != schema:
            raise ValueError("所有数据库应具有相同的表结构")
        schema = current
    if not re.match(r"\s*(?:select|with)\b", row["sql"], re.I):
        raise ValueError("标准 SQL 必须是 SELECT 或 WITH 查询")
    return dbs


def expand(profile, row, mapping):
    """Return artifacts as (Case fields, optional dedicated verifier, optional simulator)."""
    category = NAMES[profile]
    title = row.get("title") or f"{category} · {row.get('id') or '样题'}"
    base = dict(title=title, category=category, prompt=row.get("prompt", ""))
    if profile == "skyline":
        roles = row["personas"]
        levels = row["levels"]
        if (
            not isinstance(roles, list)
            or not isinstance(levels, list)
            or not 1 <= len(roles) <= 40
            or not 1 <= len(levels) <= 3
        ):
            raise ValueError("需要 1～40 个 Persona 和 1～3 个难度等级")
        for i, persona in enumerate(roles, 1):
            for j, d in enumerate(levels, 1):
                turns = d["turns"]
                if (
                    not isinstance(turns, list)
                    or not 1 <= len(turns) <= 8
                    or any(
                        not isinstance(s, str) or not s.strip() or len(s) > 2000
                        for s in [persona, *turns]
                    )
                ):
                    raise ValueError("每个等级需要 1～8 轮非空状态推进消息")
                case = dict(
                    base,
                    title=f"{title} · P{i} L{j}",
                    prompt=row["seed"],
                    expected=label(d["expected"]),
                    rule=d.get("rule", "exact"),
                )
                yield case, None, dict(persona=persona, turns=turns, mode="chat")
        return
    if profile == "clinenv":
        if not isinstance(row["stages"], list) or not row["stages"]:
            raise ValueError("ClinEnv 需要已授权、去标识的 prepared case 和 stages")
        for i, stage in enumerate(row["stages"], 1):
            views = stage.get("visible_events") or stage.get("readviews")
            if not views or not isinstance(stage.get("gts"), list):
                raise ValueError("阶段中需包含 visible_events 或 readviews 以及 gts")
            gt = []
            for item in stage["gts"]:
                key = next(key for key in ("icd_code", "drug_name", "description") if item.get(key))
                record = {"type": item["type"], key: item[key]}
                if item.get("action") and item.get("action") != "null":
                    record["action"] = item["action"]
                gt.append(record)
            expected = label(gt)
            if clinical_f1(gt, expected) != 1:
                raise ValueError("阶段参考标签无效")
            prompt = (
                "仅用于离线评测。依据阶段记录复原已有编码，输出 JSON 数组。每项含 type（diagnosis、procedure 或 medication）与 icd_code、drug_name 或 description 之一。药物动作已知时含 action。不要提出诊疗建议。\n"
                + label(views)
            )
            yield (
                dict(base, title=f"{title} · 阶段 {i}", prompt=prompt, expected=expected),
                {"kind": "clinenv", "expected": expected},
                None,
            )
        return
    if profile == "xbench":
        expected = label(row["answer"])
        if not isinstance(row["prompt"], str) or not expected.strip():
            raise ValueError("请导入获授权的明文 prompt 和 answer")
        yield dict(base, expected=expected, rule=row.get("rule", "exact")), None, None
        return
    if profile in {"rag", "mapping", "legal", "diff"}:
        fields = (
            "title",
            "prompt",
            "category",
            "expected",
            "documents",
            "relevant",
            "top_k",
            "rule",
        )
        for k in fields:
            col = mapping.get(
                k, "question" if k == "prompt" and "prompt" not in row and "question" in row else k
            )
            if col in row:
                base[k] = row[col]
        base.setdefault("expected", row.get("answer"))
        if base["expected"] is None:
            raise ValueError("没有找到标准答案字段")
        base["expected"] = label(base["expected"])
        if profile in {"rag", "legal"} and (not base.get("documents") or not base.get("relevant")):
            raise ValueError("需要 documents 和 relevant 标注")
        yield base, None, None
        return
    extra = {"kind": profile}
    if profile == "sql":
        dbs = check_sql(row)
        expected = row["sql"]
        ordered = bool(row.get("ordered", False))
        # Validate that gold SQL executes cleanly on every database at import time.
        for idx, db in enumerate(dbs, 1):
            ok, msg = sql_case(db, expected, expected, ordered)
            if not ok:
                raise ValueError(f"标准 SQL 在数据库 {idx} 上执行失败: {msg}")
        extra.update(databases=dbs, ordered=ordered)
        base["prompt"] += (
            "\n数据库是 SQLite。仅返回一条 SELECT 或 WITH 语句。"
            + ("区分返回行顺序。" if ordered else "结果按行多重集合核对。")
            + "\n表结构及公开样本如下，另有同结构隐藏数据。\n"
            + label(dbs[0])
        )
    elif profile == "code":
        cases = row["cases"]
        if (
            not isinstance(cases, list)
            or not 1 <= len(cases) <= 8
            or any(
                not isinstance(i[k], str) or len(i[k]) > 20000
                for i in cases
                for k in ("stdin", "stdout")
            )
        ):
            raise ValueError("需要 1～8 组 stdin / stdout 文本测试")
        base["prompt"] += (
            "\n仅提交 Python 3.12 程序源码。标准输入输出，每例时限 3 秒，无网络。不使用第三方库。"
        )
        extra.update(cases=cases)
        expected = row["solution"]
    elif profile == "ppt":
        expected = label(row["reference"])
        keywords = row["keywords"]
        if (
            not isinstance(keywords, list)
            or not keywords
            or not all(isinstance(k, str) and k for k in keywords)
        ):
            raise ValueError("请提供必需内容关键词")
        extra.update(pages=int(row["pages"]), keywords=keywords)
        if not slide_score(extra, expected)[0]:
            raise ValueError("参考布局未通过内容、边界或层级检查")
        base["prompt"] += (
            f"\n仅返回 JSON 对象，slides 为 {extra['pages']} 页数组，每页有 boxes 文本框数组。每框字段为 role (title/body)、text、x、y、w、h、size (16–100)。画布 1280×720。每页一个标题，标题大于正文，禁止重叠、越界。必需内容为 {label(keywords)}。"
        )
    elif profile == "ocr":
        expected = row["expected"]
    else:
        raise ValueError("未知转换模板")
    yield dict(base, expected=expected), dict(extra, expected=expected), None


def compile_records(profile, text, mapping, path):
    count = 0
    provenance = {}
    try:
        parsed = parse_rows(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"源数据 JSON 格式错误: {exc.msg}") from exc
    for index, row in enumerate(parsed, 1):
        try:
            for fields, special, sim in expand(profile, row, mapping):
                count += 1
                if count > 2000:
                    raise ValueError("单批最多生成 2000 题，请拆分")
                tid = f"{profile}-{count}"
                task = tasks.Case(id=tid, **fields)
                target = path / tid
                task.materialize(target)
                if sim:
                    tasks.save(target / "theseus-simulator.json", sim)
                if task.documents:
                    tasks.save(
                        target / "theseus-retrieval.json",
                        dict(
                            documents=task.documents,
                            relevant=task.relevant,
                            top_k=task.top_k,
                            retrieved=retrieve(task.prompt, task.documents, task.top_k),
                        ),
                    )
                if special:
                    tasks.save(target / "tests/special.json", special)
                    shutil.copyfile(
                        Path(__file__).with_name("importers_verifier.py"), target / "tests/check.py"
                    )
                provenance[tid] = {
                    "row": index,
                    "source_id": str(row.get("id") or row.get("source_id") or index)[:120],
                    "source_digest": hashlib.sha256(tasks.dump(row).encode()).hexdigest(),
                }
        except (
            KeyError,
            ValueError,
            TypeError,
            AttributeError,
            OverflowError,
            StopIteration,
        ) as exc:
            raise ValueError(
                f"源数据第 {index} 行无效，请按模板检查字段。{str(exc)[:115]}"
            ) from exc
    if count == 0:
        raise ValueError("没有生成任何任务")
    return provenance
