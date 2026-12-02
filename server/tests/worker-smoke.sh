#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
vistink_smoke_dir=$(mktemp -d "${TMPDIR:-/tmp}/vistink-smoke.XXXXXX")
vistink_renderer_pid=
vistink_worker_pid=
cleanup() {
    status=$?
    for pid in "$vistink_renderer_pid" "$vistink_worker_pid"; do
        if [ -n "$pid" ]; then kill -TERM "$pid" 2>/dev/null || true; fi
    done
    for pid in "$vistink_renderer_pid" "$vistink_worker_pid"; do
        if [ -n "$pid" ]; then wait "$pid" 2>/dev/null || true; fi
    done
    rm -rf -- "$vistink_smoke_dir"
    exit "$status"
}
trap cleanup EXIT
export WRANGLER_SEND_METRICS=false
export WRANGLER_LOG_PATH="$vistink_smoke_dir/wrangler.log"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
    -addext subjectAltName=IP:127.0.0.1 -keyout "$vistink_smoke_dir/key.pem" \
    -out "$vistink_smoke_dir/cert.pem" > "$vistink_smoke_dir/openssl.log" 2>&1
python3 - "$vistink_smoke_dir" <<'PY'
import hashlib, json, pathlib, secrets, sys
path = pathlib.Path(sys.argv[1])
key = secrets.token_urlsafe(32)
(path/"device-token").write_text(key)
(path/"fixture.vars").write_text(
    "VISTINK_DATA_MODE=fixture\nVISTINK_RENDERER_PORT=8792\n"
    "VISTINK_DEVICE_TOKEN_SHA256S='" + json.dumps({"e1002-dev": hashlib.sha256(key.encode()).hexdigest()}) + "'\n"
    "VISTINK_RENDERER_TOKEN=" + secrets.token_urlsafe(32) + "\n"
)
PY
node --env-file="$vistink_smoke_dir/fixture.vars" scripts/serve-renderer.ts > "$vistink_smoke_dir/renderer.log" 2>&1 &
vistink_renderer_pid=$!
node node_modules/wrangler/bin/wrangler.js dev --local --local-protocol https --ip 127.0.0.1 --port 8791 \
    --https-key-path "$vistink_smoke_dir/key.pem" --https-cert-path "$vistink_smoke_dir/cert.pem" \
    --persist-to "$vistink_smoke_dir/state" --env-file "$vistink_smoke_dir/fixture.vars" \
    --show-interactive-dev-session=false > "$vistink_smoke_dir/worker.log" 2>&1 &
vistink_worker_pid=$!
python3 - "$vistink_smoke_dir" <<'PY'
import hashlib, http.client, json, pathlib, ssl, sys, time
path = pathlib.Path(sys.argv[1])
context = ssl.create_default_context(cafile=str(path/"cert.pem"))
token = (path/"device-token").read_text()
def request(method, route, body=None, bearer=None):
    connection = http.client.HTTPSConnection("127.0.0.1", 8791, context=context, timeout=20)
    headers = {"Accept-Encoding": "identity"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if bearer is not None:
        headers["Authorization"] = "Bearer " + bearer
    # The firmware currently requests HTTP/1.0 to avoid transfer encoding.
    connection._http_vsn = 10
    connection._http_vsn_str = "HTTP/1.0"
    headers["Host"] = "127.0.0.1:8791"
    connection.request(method, route, body, headers)
    response = connection.getresponse()
    result = response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
    connection.close()
    return result
try:
    for _ in range(200):
        try:
            if request("GET", "/healthz")[0] == 200 and "on 127.0.0.1" in (path/"renderer.log").read_text(): break
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.1)
    else:
        raise RuntimeError("Worker or renderer failed to reach readiness")
    sample = {"schema_version":1, "firmware_version":"0.1.0", "temperature_c":22.4,
              "humidity_percent":48.2, "battery_voltage":3.91, "battery_percent":86,
              "wifi":{"ssid":"synthetic", "ipv4":"192.0.2.5", "rssi_dbm":-48},
              "last_frame_sha256":None}
    data = json.dumps(sample)
    route = "/v1/devices/e1002-dev/frame"
    assert request("POST", route, data)[0] == 401
    assert request("POST", "/v1/devices/other/frame", data, token)[0] == 403
    status, headers, frame = request("POST", route, data, token)
    assert status == 200, (status, frame[:80])
    assert headers["content-length"] == "192016" and "transfer-encoding" not in headers
    assert headers["x-frame-format"] == "epd6-v1" and headers["content-type"] == "application/octet-stream"
    assert len(frame) == 192016 and frame[:4] == b"EPD6"
    digest = hashlib.sha256(frame).hexdigest()
    assert headers["x-frame-sha256"] == digest
    assert "no-store" in headers["cache-control"]
    sample["last_frame_sha256"] = digest
    data = json.dumps(sample)
    status, headers, frame = request("POST", route, data, token)
    assert status == 204 and not frame, status
    print("Local workerd over certificate-verified HTTPS/1.0: 401, 403, 200 192016 bytes and verified SHA-256, 204")
except Exception:
    for log in ("worker.log", "renderer.log"):
        print(log, file=sys.stderr)
        print("\n".join((path/log).read_text().splitlines()[-20:]), file=sys.stderr)
    raise
PY
