import json
import sys

from mlx_lm import load, stream_generate

model, tok = load(sys.argv[1], adapter_path=sys.argv[2] or None)
prompt = tok.apply_chat_template(
    [dict(role="user", content=sys.stdin.read())], add_generation_prompt=True, tokenize=True
)
text = []
last = None
for last in stream_generate(model, tok, prompt=prompt, max_tokens=int(sys.argv[3])):
    text.append(last.text)
in_toks = getattr(last, "prompt_tokens", len(prompt) if isinstance(prompt, list) else 0)
out_toks = getattr(last, "generation_tokens", 0)
print(json.dumps(dict(answer="".join(text), input=in_toks, output=out_toks)))
