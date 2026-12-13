#!/usr/bin/env bash
# Exercise the real Ollama image and baked model, not the fixture server used by frontend unit tests.
set -euo pipefail
image=${1:?usage: image-smoke.sh IMAGE}
container=$(docker run --detach --cpus=2 --memory=3g --publish 127.0.0.1::8080 "$image")
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then docker logs "$container" || true; fi
  docker rm --force "$container" >/dev/null
}
trap cleanup EXIT
address=$(docker port "$container" 8080/tcp)
python3 - "$address" <<'PY'
import json
import sys
import time
import urllib.error
import urllib.request

base = "http://" + sys.argv[1]
for attempt in range(60):
    try:
        with urllib.request.urlopen(base + "/api/tags", timeout=5) as response:
            models = json.load(response)["models"]
        assert any(model["name"] == "gemma3:1b" for model in models), models
        break
    except (OSError, urllib.error.URLError):
        if attempt == 59:
            raise
        time.sleep(2)

request = urllib.request.Request(
    base + "/api/chat",
    data=json.dumps({
        "model": "gemma3:1b",
        "messages": [{"role": "user", "content": "Say hello."}],
        "stream": False,
        "options": {"temperature": 0, "num_predict": 16},
    }).encode(),
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(request, timeout=120) as response:
    result = json.load(response)
assert result.get("done") is True, result
assert result.get("message", {}).get("content", "").strip(), result
print("Real llm image passed: baked model present and CPU inference completed.")
PY
