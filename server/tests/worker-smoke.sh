#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
vistink_smoke_dir=$(mktemp -d "${TMPDIR:-/tmp}/vistink-smoke.XXXXXX")
vistink_renderer_pid=
vistink_worker_pid=
vistink_live_pid=
vistink_market_pid=
cleanup() {
    status=$?
    for pid in "$vistink_renderer_pid" "$vistink_worker_pid" "$vistink_live_pid" "$vistink_market_pid"; do
        if [ -n "$pid" ]; then kill -TERM "$pid" 2>/dev/null || true; fi
    done
    for pid in "$vistink_renderer_pid" "$vistink_worker_pid" "$vistink_live_pid" "$vistink_market_pid"; do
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
ota_key = secrets.token_urlsafe(32)
(path/"ota-token").write_text(ota_key)
location = secrets.token_urlsafe(32)
(path/"location-token").write_text(location)
base = (
    "VISTINK_RENDERER_PORT=8792\n"
    "VISTINK_DEVICE_TOKEN_SHA256S='" + json.dumps({
        "e1002-dev": hashlib.sha256(key.encode()).hexdigest(),
        "e1002-ota": hashlib.sha256(ota_key.encode()).hexdigest(),
    }) + "'\n"
    "VISTINK_RENDERER_TOKEN=" + secrets.token_urlsafe(32) + "\n"
    "VISTINK_LOCATION_TOKEN_SHA256=" + hashlib.sha256(location.encode()).hexdigest() + "\n"
    "VISTINK_CYCRIO_TOKEN=\n"
)
(path/"fixture.vars").write_text(
    "VISTINK_DATA_MODE=fixture\n"
    "VISTINK_TELEMETRY_STEPS='{\"temperatureC\":2}'\n" + base
)
(path/"live.vars").write_text("VISTINK_DATA_MODE=live\n" + base)
(path/"market.vars").write_text("VISTINK_DATA_MODE=live\nEODHD_API_TOKEN=vistink-smoke-token-invalid\n" + base)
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

const marketConfig = {
  ...config,
  main: resolve("tests/fixtures/market-worker.ts"),
  vars: {
    ...config.vars,
    VISTINK_DATA_MODE: "live",
    VISTINK_EODHD: "enabled",
    VISTINK_EODHD_HISTORY: "enabled",
  },
  secrets: { required: [...new Set([...config.secrets.required, "EODHD_API_TOKEN"])] },
};
delete marketConfig.assets;
delete marketConfig.env;
delete marketConfig.triggers;
writeFileSync(join(directory, "market.json"), JSON.stringify(marketConfig));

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
node node_modules/wrangler/bin/wrangler.js dev --config "$vistink_smoke_dir/market.json" --local --local-protocol https --ip 127.0.0.1 --port 8794 --inspector-port 0 \
    --https-key-path "$vistink_smoke_dir/key.pem" --https-cert-path "$vistink_smoke_dir/cert.pem" \
    --persist-to "$vistink_smoke_dir/market-state" --env-file "$vistink_smoke_dir/market.vars" \
    --show-interactive-dev-session=false > "$vistink_smoke_dir/market.log" 2>&1 &
vistink_market_pid=$!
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
                    and request("GET", "/healthz", port=8794)[0] == 200
                    and (staging or
                         "on 127.0.0.1" in (path/"renderer.log").read_text())):
                break
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.1)
    else:
        raise RuntimeError("Worker or renderer failed to reach readiness")
    brand = pathlib.Path("assets/brand")
    for url, file, mime in [
        ("/favicon.ico", "favicon.ico", "image/x-icon"),
        ("/brand/logo-240.png", "logo-240.png", "image/png"),
        ("/brand/icon-32.png", "icon-32.png", "image/png"),
        ("/brand/icon-192.png", "icon-192.png", "image/png"),
        ("/brand/icon-512.png", "icon-512.png", "image/png"),
        ("/brand/apple-touch-icon.png", "apple-touch-icon.png", "image/png"),
        ("/brand/og-image-1200x630.png", "og-image-1200x630.png", "image/png"),
    ]:
        status, headers, content = request("GET", url)
        assert status == 200, (url, status)
        assert headers["content-type"] == mime and headers["x-content-type-options"] == "nosniff"
        assert content == (brand/file).read_bytes(), url
    status, headers, content = request("GET", "/manifest.webmanifest")
    assert status == 200 and headers["content-type"].startswith("application/manifest+json")
    manifest = json.loads(content)
    assert {(icon["sizes"], icon["src"]) for icon in manifest["icons"]} == {
        ("192x192", "/brand/icon-192.png"), ("512x512", "/brand/icon-512.png"),
    }
    assert request("HEAD", "/favicon.ico")[0] == 200
    assert request("GET", "/brand/original.png")[0] == 404
    assert request("POST", "/brand/icon-192.png", "{}")[0] == 404
    print("Local Studio assets: official icon, logo, OG and touch image bytes plus manifest")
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
    assert "x-frame-page" not in headers and "x-vistink-page-order" not in headers
    status, headers, frame = request("POST", route + "?page=nikkei", data, token)
    detail_digest = hashlib.sha256(frame).hexdigest()
    assert status == 200 and headers["x-frame-format"] == "epd6-v1", (status, frame[:80])
    assert headers["x-frame-sha256"] == detail_digest and detail_digest != digest
    assert headers["x-frame-page"] == "nikkei"
    page_order = "home,nikkei,sp500,nasdaq,sox,vix,usdjpy"
    assert headers["x-vistink-page-order"] == page_order
    sample["last_frame_sha256"] = detail_digest
    status, headers, frame = request("POST", route + "?page=nikkei&displayed=nikkei", json.dumps(sample), token)
    assert status == 204 and not frame, status
    assert headers["x-frame-page"] == "nikkei" and headers["x-vistink-page-order"] == page_order
    status, headers, frame = request("POST", route + "?page=home&displayed=nikkei", data, token)
    assert status == 200 and hashlib.sha256(frame).hexdigest() == digest, (status, headers)
    assert headers["x-frame-page"] == "home" and headers["x-vistink-page-order"] == page_order
    print("Local workerd over certificate-verified HTTPS/1.0: 401, 403, 200 192016 bytes and verified SHA-256, 204 within the configured display step")
    print("Frame page selection: legacy compatibility, detail headers, same-page 204, cross-page 200")
    ota_token = (path/"ota-token").read_text()
    ota = "/v1/devices/e1002-ota/firmware/"
    assert request("GET", ota + "manifest")[0] == 401
    assert request("GET", "/v1/devices/e1002-dev/firmware/manifest", bearer=ota_token)[0] == 403
    assert request("GET", "/ota/manifest.txt")[0] == 404
    assert request("GET", "/ota/vistink-e1002-v0.1.1.bin", bearer=ota_token)[0] == 404
    status, headers, manifest = request("GET", ota + "manifest", bearer=ota_token)
    assert status == 200 and headers["content-type"] == "text/plain; charset=utf-8", (status, manifest[:80])
    assert int(headers["content-length"]) == len(manifest) and "no-store" in headers["cache-control"]
    fields = manifest.splitlines()
    assert fields[:5] == [b"VISTINK-OTA-1", b"lan", b"vistink", b"e1002", b"0.1.1"]
    assert request("GET", ota + "image/0.1.2", bearer=ota_token)[0] == 404
    status, headers, image = request("GET", ota + "image/0.1.1", bearer=ota_token)
    assert status == 200 and headers["content-type"] == "application/octet-stream", (status, image[:80])
    assert int(headers["content-length"]) == int(fields[5]) == len(image) == 1024, headers
    assert hashlib.sha256(image).hexdigest().encode() == fields[6] and "transfer-encoding" not in headers
    print("Local OTA: signed LAN fixture, authenticated manifest and image, private assets, fixed length and SHA-256")
    weather_route = "/v1/devices/e1002-ota/frame?page=weather&weather=1"
    status, headers, weather_frame = request("POST", weather_route, data, ota_token)
    assert status == 200 and len(weather_frame) == 192016, (status, weather_frame[:80])
    weather_digest = hashlib.sha256(weather_frame).hexdigest()
    assert headers["x-frame-sha256"] == weather_digest
    assert headers["x-vistink-page-order"] == "home,weather," + page_order.removeprefix("home,")
    assert headers["x-frame-page"] == "weather" and headers["x-vistink-weather-parts"].startswith("1/")
    status, headers, weather_frame = request("POST", weather_route + "&displayed=weather",
        json.dumps({**sample, "last_frame_sha256": weather_digest}), ota_token)
    assert status == 204 and not weather_frame and "x-vistink-weather-parts" in headers
    print("Local weather frame: negotiated order, page metadata and cached 204 using synthetic data")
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
    status, _, body = request("POST", "/__test/market-crons", port=8794)
    assert status == 200, (status, body[:120])
    market = json.loads(body)
    symbols = ["N225.INDX", "GSPC.INDX", "IXIC.INDX", "SOX.INDX", "VIX.INDX", "USDJPY.FOREX"]
    expected = {"/api/real-time/N225.INDX": 1, "/api/user": 1,
                **{"/api/eod/" + symbol: 1 for symbol in symbols}}
    assert market["counts"] == expected, market["counts"]
    assert market["budget"] == {"day": "2026-12-03", "normalUnits": 12, "reserveUnits": 0}
    assert market["prices"] == [200, 201, 202, 203, 204, 205], market["prices"]
    assert market["quoteTime"] == int(datetime(2026, 12, 3, 22, 45, tzinfo=timezone.utc).timestamp()) * 1000
    assert market["hasExpectedUsage"] and market["separated"]
    assert market["histories"] == [
        {"symbol": symbol, "status": "ready", "lastTradingDate": "2026-11-03", "closes": [180, 181]}
        for symbol in symbols
    ], market["histories"]
    assert b"not-a-response-field" not in body and b"vistink-smoke-token" not in body
    assert request("GET", "/healthz", port=8794)[2] == b'{"status":"ok"}'
    assert request("POST", route + "?page=nikkei", data, port=8794)[0] == 401
    status, _, repeat = request("POST", "/__test/market-crons?retry_publication=1", port=8794)
    assert status == 200 and json.loads(repeat) == market, repeat[:120]
    print("Local market Cron: duplicate 23:00 UTC delivery, one quote batch and six histories, isolated KV with publication recovery")
except Exception:
    for log in ("worker.log", "live.log", "market.log", "renderer.log"):
        if (path/log).exists():
            print(log, file=sys.stderr)
            print("\n".join((path/log).read_text().splitlines()[-20:]), file=sys.stderr)
    raise
PY
