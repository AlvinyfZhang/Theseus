#!/bin/bash
set -eu
cd "$(dirname "$0")"
if curl -sf --max-time 2 http://127.0.0.1:8765/ | grep -q '<title>Theseus'; then
  ./theseusctl update
  open http://127.0.0.1:8765/
else
  exec ./theseusctl serve --open
fi
