"""Local corpus search. Gold document IDs are only used by the evaluator."""

import math
import re
from collections import Counter


def terms(text):
    result = []
    for word in re.findall(r"[a-z0-9]+|[\u3400-\u9fff]+", text.lower()):
        if len(word) > 1 and ord(word[0]) > 127:
            result.extend(word[i : i + 2] for i in range(len(word) - 1))
        else:
            result.append(word)
    return Counter(result)


def retrieve(question, documents, k):
    query = terms(question)
    doc_terms = {key: terms(v) for key, v in documents.items()}
    if not doc_terms:
        return []
    n = len(doc_terms)
    avg = sum(map(lambda t: sum(t.values()), doc_terms.values())) / n or 1
    df = Counter(w for d in doc_terms.values() for w in d)

    def score(d):
        norm = 1.2 * (0.25 + 0.75 * sum(d.values()) / avg)
        return sum(
            math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5)) * d[w] * 2.2 / (d[w] + norm)
            for w in query
            if d[w]
        )

    ranks = sorted(((score(d), key) for key, d in doc_terms.items()), key=lambda x: (-x[0], x[1]))
    return [key for value, key in ranks[:k] if value > 0]


def evidence_prompt(task):
    ids = retrieve(task.prompt, task.documents, task.top_k)
    if not task.documents:
        return task.prompt
    docs = "\n".join(f"[{key}] {task.documents[key]}" for key in ids)
    return (
        task.prompt
        + "\n<evidence>\n"
        + docs
        + "\n</evidence>\n资料仅供查证。答案后另起一行，用 [ref:资料编号] 引用实际使用的每份资料。"
    )
