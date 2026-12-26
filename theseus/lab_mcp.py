"""Small MCP stdio client copied into the sandbox alongside a trusted server."""

import base64
import json
import subprocess
import sys


def main():
    proc = subprocess.Popen(
        [sys.executable, "/opt/theseus/mcp/server.py"],
        text=True,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )

    def rpc(method, params, seq=None):
        message = dict(jsonrpc="2.0", method=method, params=params)
        if seq is not None:
            message["id"] = seq
        print(json.dumps(message), file=proc.stdin, flush=True)
        if seq is None:
            return
        for line in proc.stdout:
            value = json.loads(line)
            if value.get("id") == seq:
                if "error" in value:
                    raise RuntimeError(str(value["error"]))
                return value["result"]
        raise RuntimeError("MCP server closed unexpectedly")

    try:
        rpc(
            "initialize",
            dict(
                protocolVersion="2025-06-18",
                capabilities={},
                clientInfo={"name": "theseus", "version": "1"},
            ),
            1,
        )
        rpc("notifications/initialized", {})
        if len(sys.argv) > 1:
            result = rpc("tools/call", json.loads(base64.b64decode(sys.argv[1])), 2)
        else:
            result = rpc("tools/list", {}, 2)
        print(json.dumps(result, ensure_ascii=False))
    finally:
        proc.terminate()
        proc.wait(5)


if __name__ == "__main__":
    main()
