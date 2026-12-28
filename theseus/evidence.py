"""Local corpus search. Gold document IDs are only used by the evaluator."""

import math
import re
from collections import Counter


def terms(text):
    result = []
    # Keep hyphenated IDs (e.g. HR-02), Unicode letters/digits, and CJK unigrams + bigrams.
    for word in re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)*|[\u3400-\u9fff]+|[^\W\d_]+", text.casefold()):
        if len(word) >= 1 and 0x3400 <= ord(word[0]) <= 0x9FFF:
            result.extend(word)
            if len(word) > 1:
                result.extend(word[i : i + 2] for i in range(len(word) - 1))
        else:
            result.append(word)
            if "-" in word:
                result.extend(part for part in word.split("-") if part)
    return Counter(result)


def retrieve(question, documents, k):
    query = terms(question)
    doc_terms = {key: terms(v) for key, v in documents.items()}
    if not doc_terms or not query:
        return []
    n = len(doc_terms)
    avg = sum(sum(t.values()) for t in doc_terms.values()) / n or 1
    df = Counter(w for d in doc_terms.values() for w in d)

    def score(d):
        dlen = sum(d.values())
        norm = 1.2 * (0.25 + 0.75 * dlen / avg)
        total = 0.0
        for w, qf in query.items():
            tf = d[w]
            if tf:
                idf = math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5))
                weight = 1.5 if len(w) == 2 and 0x3400 <= ord(w[0]) <= 0x9FFF else 1.0
                total += weight * qf * idf * tf * 2.2 / (tf + norm)
        return total

    ranks = sorted(((score(d), key) for key, d in doc_terms.items()), key=lambda x: (-x[0], x[1]))
    return [key for value, key in ranks[:k] if value > 0]


def _safe_doc(text):
    return text.replace("</evidence>", "&lt;/evidence&gt;")


def evidence_prompt(task):
    ids = retrieve(task.prompt, task.documents, task.top_k)
    if not task.documents:
        return task.prompt
    docs = "\n".join(f"[{key}] {_safe_doc(task.documents[key])}" for key in ids)
    return (
        task.prompt
        + "\n<evidence>\n"
        + docs
        + "\n</evidence>\n资料仅供查证。答案后另起一行，用 [ref:资料编号] 引用实际使用的每份资料。"
    )
