"""Isolated, local-only multilingual sentence embeddings. JSON over stdio."""

import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

base = Path(sys.argv[1])
tok = Tokenizer.from_file(str(base / "tokenizer.json"))
tok.enable_padding(pad_id=1, pad_token="<pad>")
tok.enable_truncation(max_length=128)
opt = ort.SessionOptions()
opt.intra_op_num_threads = 2
model = ort.InferenceSession(
    str(base / "model_quint8_avx2.onnx"), sess_options=opt, providers=["CPUExecutionProvider"]
)
texts = json.load(sys.stdin)
out = []
for i in range(0, len(texts), 16):
    batch = tok.encode_batch(texts[i : i + 16])
    ids = np.array([e.ids for e in batch], dtype=np.int64)
    mask = np.array([e.attention_mask for e in batch], dtype=np.int64)
    vec = model.run(
        None, dict(input_ids=ids, attention_mask=mask, token_type_ids=np.zeros_like(ids))
    )[0]
    pooled = (vec * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1, keepdims=True).clip(min=1)
    norms = np.linalg.norm(pooled, axis=1, keepdims=True)
    out.extend((pooled / norms.clip(min=1e-12)).round(7).tolist())
json.dump(out, sys.stdout)
