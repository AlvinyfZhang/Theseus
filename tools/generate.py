import json
import sys

from mlx_lm import load, stream_generate

model, tok = load(sys.argv[1], adapter_path=sys.argv[2] or None)
prompt = tok.apply_chat_template(
    [dict(role="user", content=sys.stdin.read())], add_generation_prompt=True, tokenize=True
)
text = []
for r in stream_generate(model, tok, prompt=prompt, max_tokens=int(sys.argv[3])):
    text.append(r.text)
print(json.dumps(dict(answer="".join(text), input=r.prompt_tokens, output=r.generation_tokens)))
