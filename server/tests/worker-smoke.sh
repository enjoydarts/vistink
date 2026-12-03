#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
vistink_smoke_dir=$(mktemp -d "${TMPDIR:-/tmp}/vistink-smoke.XXXXXX")
vistink_renderer_pid=
vistink_worker_pid=
vistink_live_pid=
cleanup() {
    status=$?
    for pid in "$vistink_renderer_pid" "$vistink_worker_pid" "$vistink_live_pid"; do
        if [ -n "$pid" ]; then kill -TERM "$pid" 2>/dev/null || true; fi
    done
    for pid in "$vistink_renderer_pid" "$vistink_worker_pid" "$vistink_live_pid"; do
        if [ -n "$pid" ]; then wait "$pid" 2>/dev/null || true; fi
    done
    rm -rf -- "$vistink_smoke_dir"
    exit "$status"
}
trap cleanup EXIT
export WRANGLER_SEND_METRICS=false
export WRANGLER_LOG_PATH="$vistink_smoke_dir/wrangler.log"
vistink_fixture_env=
if [ "${VISTINK_SMOKE_BROWSER_RUN:-0}" = 1 ]; then
    vistink_fixture_env=staging
fi
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
    -addext subjectAltName=IP:127.0.0.1 -keyout "$vistink_smoke_dir/key.pem" \
    -out "$vistink_smoke_dir/cert.pem" > "$vistink_smoke_dir/openssl.log" 2>&1
python3 - "$vistink_smoke_dir" <<'PY'
import hashlib, json, pathlib, secrets, sys
path = pathlib.Path(sys.argv[1])
key = secrets.token_urlsafe(32)
(path/"device-token").write_text(key)
location = secrets.token_urlsafe(32)
(path/"location-token").write_text(location)
base = (
    "VISTINK_RENDERER_PORT=8792\n"
    "VISTINK_DEVICE_TOKEN_SHA256S='" + json.dumps({"e1002-dev": hashlib.sha256(key.encode()).hexdigest()}) + "'\n"
    "VISTINK_RENDERER_TOKEN=" + secrets.token_urlsafe(32) + "\n"
    "VISTINK_LOCATION_TOKEN_SHA256=" + hashlib.sha256(location.encode()).hexdigest() + "\n"
    "VISTINK_CYCRIO_TOKEN=\n"
)
(path/"fixture.vars").write_text(
    "VISTINK_DATA_MODE=fixture\n"
    "VISTINK_TELEMETRY_STEPS='{\"temperatureC\":2}'\n" + base
)
(path/"live.vars").write_text("VISTINK_DATA_MODE=live\n" + base)
PY
node --input-type=module - "$vistink_smoke_dir" "$vistink_fixture_env" <<'JS'
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const [, , directory, environment] = process.argv;
const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8"));
if (parsed.error) throw new Error("Invalid Worker configuration");
const config = parsed.config;
delete config.$schema;
config.main = resolve(config.main);
const target = environment ? config.env[environment] : config;
target.assets = { directory: join(directory, "assets"), binding: "VISTINK_FIRMWARE", run_worker_first: true };
writeFileSync(join(directory, "fixture.json"), JSON.stringify(config));

const image = Buffer.alloc(1024);
image[0] = 0xe9;
image.writeUInt16LE(9, 12);
image.writeUInt32LE(0xabcd5432, 32);
for (const [offset, text] of [[288, "VSTKOTA"], [296, "vistink"], [304, "e1002"],
    [312, "0.1.1"], [330, "lan"], [342, "nvs"]]) image.write(text, offset);
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
image.write(pair.publicKey.export({ type: "spki", format: "pem" }), 400);
const fakeImage = join(directory, "fixture.bin");
const privateKey = join(directory, "fixture-key.pem");
writeFileSync(fakeImage, image);
writeFileSync(privateKey, pair.privateKey.export({ type: "pkcs8", format: "pem" }));
execFileSync(process.execPath, ["scripts/sign-firmware.ts", fakeImage, privateKey, target.assets.directory]);
JS
if [ -z "$vistink_fixture_env" ]; then
    node --env-file="$vistink_smoke_dir/fixture.vars" scripts/serve-renderer.ts > "$vistink_smoke_dir/renderer.log" 2>&1 &
    vistink_renderer_pid=$!
    set --
else
    set -- --env "$vistink_fixture_env"
fi
node node_modules/wrangler/bin/wrangler.js dev "$@" --config "$vistink_smoke_dir/fixture.json" --local --local-protocol https --ip 127.0.0.1 --port 8791 --inspector-port 0 \
    --https-key-path "$vistink_smoke_dir/key.pem" --https-cert-path "$vistink_smoke_dir/cert.pem" \
    --persist-to "$vistink_smoke_dir/state" --env-file "$vistink_smoke_dir/fixture.vars" \
    --show-interactive-dev-session=false > "$vistink_smoke_dir/worker.log" 2>&1 &
vistink_worker_pid=$!
node node_modules/wrangler/bin/wrangler.js dev --local --local-protocol https --ip 127.0.0.1 --port 8793 --inspector-port 0 \
    --https-key-path "$vistink_smoke_dir/key.pem" --https-cert-path "$vistink_smoke_dir/cert.pem" \
    --persist-to "$vistink_smoke_dir/live-state" --env-file "$vistink_smoke_dir/live.vars" \
    --show-interactive-dev-session=false > "$vistink_smoke_dir/live.log" 2>&1 &
vistink_live_pid=$!
python3 - "$vistink_smoke_dir" "$vistink_fixture_env" <<'PY'
import hashlib, http.client, json, pathlib, ssl, sys, time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
path = pathlib.Path(sys.argv[1])
staging = sys.argv[2] == "staging"
context = ssl.create_default_context(cafile=str(path/"cert.pem"))
token = (path/"device-token").read_text()
def request(method, route, body=None, bearer=None, port=8791, timeout=20):
    connection = http.client.HTTPSConnection("127.0.0.1", port, context=context, timeout=timeout)
    headers = {"Accept-Encoding": "identity"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if bearer is not None:
        headers["Authorization"] = "Bearer " + bearer
    # The firmware currently requests HTTP/1.0 to avoid transfer encoding.
    connection._http_vsn = 10
    connection._http_vsn_str = "HTTP/1.0"
    headers["Host"] = f"127.0.0.1:{port}"
    connection.request(method, route, body, headers)
    response = connection.getresponse()
    result = response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
    connection.close()
    return result
try:
    for _ in range(200):
        try:
            if (request("GET", "/healthz")[0] == 200 and request("GET", "/healthz", port=8793)[0] == 200
                    and (staging or
                         "on 127.0.0.1" in (path/"renderer.log").read_text())):
                break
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
    status, headers, frame = request("POST", route, data, token, timeout=180 if staging else 20)
    # The first local Browser Run request may need Wrangler's Chromium download.
    if staging and status == 503 and "Downloading browser..." in (path/"worker.log").read_text():
        status, headers, frame = request("POST", route, data, token)
    assert status == 200, (status, frame[:80])
    assert headers["content-length"] == "192016" and "transfer-encoding" not in headers
    assert headers["x-frame-format"] == "epd6-v1" and headers["content-type"] == "application/octet-stream"
    assert len(frame) == 192016 and frame[:4] == b"EPD6"
    digest = hashlib.sha256(frame).hexdigest()
    assert headers["x-frame-sha256"] == digest
    assert "no-store" in headers["cache-control"]
    sample["last_frame_sha256"] = digest
    sample["temperature_c"] = 22.9  # Same two-degree display bin as 22.4.
    data = json.dumps(sample)
    status, headers, frame = request("POST", route, data, token)
    assert status == 204 and not frame, status
    print("Local workerd over certificate-verified HTTPS/1.0: 401, 403, 200 192016 bytes and verified SHA-256, 204 within the configured display step")
    ota = "/v1/devices/e1002-dev/firmware/"
    assert request("GET", ota + "manifest")[0] == 401
    assert request("GET", "/v1/devices/other/firmware/manifest", bearer=token)[0] == 403
    assert request("GET", "/ota/manifest.txt")[0] == 404
    assert request("GET", "/ota/vistink-e1002-v0.1.1.bin", bearer=token)[0] == 404
    status, headers, manifest = request("GET", ota + "manifest", bearer=token)
    assert status == 200 and headers["content-type"] == "text/plain; charset=utf-8", (status, manifest[:80])
    assert int(headers["content-length"]) == len(manifest) and "no-store" in headers["cache-control"]
    fields = manifest.splitlines()
    assert fields[:5] == [b"VISTINK-OTA-1", b"lan", b"vistink", b"e1002", b"0.1.1"]
    assert request("GET", ota + "image/0.1.2", bearer=token)[0] == 404
    status, headers, image = request("GET", ota + "image/0.1.1", bearer=token)
    assert status == 200 and headers["content-type"] == "application/octet-stream", (status, image[:80])
    assert int(headers["content-length"]) == int(fields[5]) == len(image) == 1024, headers
    assert hashlib.sha256(image).hexdigest().encode() == fields[6] and "transfer-encoding" not in headers
    print("Local OTA: signed LAN fixture, authenticated manifest and image, private assets, fixed length and SHA-256")
    location_token = (path/"location-token").read_text()
    now = datetime.now(timezone.utc).replace(microsecond=0)
    def location_body(lat, seconds):
        return json.dumps({"latitude": lat, "longitude": 140.371,
                           "observed_at": (now - timedelta(seconds=seconds)).isoformat()})
    older, newer = location_body(35.370, 20), location_body(36.400, 10)
    assert request("POST", "/v1/location", older, location_token)[0] == 404
    assert request("POST", "/v1/location", older, token, port=8793)[0] == 401
    def location(body):
        status, _, payload = request("POST", "/v1/location", body, location_token, port=8793)
        assert b"latitude" not in payload
        return status
    assert location(location_body(91, 30)) == 422
    with ThreadPoolExecutor(max_workers=2) as executor:
        first, second = [future.result() for future in (executor.submit(location, older), executor.submit(location, newer))]
    assert first in (204, 409) and second == 204, (first, second)
    assert location(newer) == 204
    assert location(older) == 409
    assert location(location_body(37, 10)) == 409
    print("Local SQLite Durable Object: distinct authorization, validation, concurrent movement and stale-event rejection")
except Exception:
    for log in ("worker.log", "live.log", "renderer.log"):
        if (path/log).exists():
            print(log, file=sys.stderr)
            print("\n".join((path/log).read_text().splitlines()[-20:]), file=sys.stderr)
    raise
PY
