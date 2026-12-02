#include "frame_client.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_heap_caps.h>
#include <mbedtls/sha256.h>
#include <time.h>

namespace vistink {
namespace {

bool identifier(const char* value, size_t minimum, size_t maximum) {
    const size_t length = std::strlen(value);
    if (length < minimum || length > maximum) return false;
    for (const char* cursor = value; *cursor; ++cursor) {
        const char letter = *cursor;
        const bool valid = (letter >= 'a' && letter <= 'z') ||
                           (letter >= 'A' && letter <= 'Z') ||
                           (letter >= '0' && letter <= '9') || letter == '-' || letter == '_';
        if (!valid) return false;
    }
    return true;
}

bool displayableSsid(const String& ssid) {
    if (ssid.isEmpty() || ssid.length() > 32) return false;
    const auto* bytes = reinterpret_cast<const uint8_t*>(ssid.c_str());
    for (size_t index = 0; index < ssid.length();) {
        const uint8_t lead = bytes[index++];
        if (lead < 0x20 || lead == 0x7f) return false;
        if (lead < 0x80) continue;
        if (lead < 0xc2 || lead > 0xf4) return false;
        const size_t trailing = lead < 0xe0 ? 1 : (lead < 0xf0 ? 2 : 3);
        if (index + trailing > ssid.length()) return false;
        const uint8_t second = bytes[index];
        if ((lead == 0xe0 && second < 0xa0) || (lead == 0xed && second >= 0xa0) ||
            (lead == 0xf0 && second < 0x90) || (lead == 0xf4 && second >= 0x90)) return false;
        for (size_t tail = 0; tail < trailing; ++tail) {
            if ((bytes[index++] & 0xc0) != 0x80) return false;
        }
    }
    return true;
}

bool makeTelemetry(String& body, const IndoorReading* indoor,
                   uint32_t batteryMillivolts, const FrameDigest* lastDrawn) {
    JsonDocument telemetry;
    telemetry["schema_version"] = 1;
    telemetry["firmware_version"] = "0.1.0";
    telemetry["temperature_c"] = nullptr;
    telemetry["humidity_percent"] = nullptr;
    if (indoor) {
        telemetry["temperature_c"] = indoor->temperatureC;
        telemetry["humidity_percent"] = indoor->humidityPercent;
    }
    telemetry["battery_voltage"] = nullptr;
    if (batteryMillivolts >= 2500 && batteryMillivolts <= 4500) {
        telemetry["battery_voltage"] = batteryMillivolts / 1000.0;
    }
    // The discharge curve requires hardware calibration.
    telemetry["battery_percent"] = nullptr;
    JsonObject wifi = telemetry["wifi"].to<JsonObject>();
    const String ssid = WiFi.SSID();
    const IPAddress ip = WiFi.localIP();
    const int32_t rssi = WiFi.RSSI();
    wifi["ssid"] = nullptr;
    wifi["ipv4"] = nullptr;
    wifi["rssi_dbm"] = nullptr;
    if (displayableSsid(ssid)) wifi["ssid"] = ssid;
    if (ip != IPAddress()) wifi["ipv4"] = ip.toString();
    if (rssi >= -127 && rssi <= 0) wifi["rssi_dbm"] = rssi;
    telemetry["last_frame_sha256"] = nullptr;
    char hex[65];
    if (lastDrawn) {
        frameSha256Text(*lastDrawn, hex);
        telemetry["last_frame_sha256"] = static_cast<const char*>(hex);
    }
    return !telemetry.overflowed() && serializeJson(telemetry, body) != 0;
}

bool readFrame(WiFiClient& stream, uint8_t* bytes) {
    size_t offset = 0;
    const uint32_t started = millis();
    while (offset < kFrameLength) {
        if (millis() - started >= 15000) return false;
        const int available = stream.available();
        if (available <= 0) {
            if (!stream.connected()) return false;
            delay(10);
            continue;
        }
        size_t count = static_cast<size_t>(available);
        if (count > kFrameLength - offset) count = kFrameLength - offset;
        if (count > 2048) count = 2048;
        const int read = stream.read(bytes + offset, count);
        if (read <= 0) return false;
        offset += static_cast<size_t>(read);
    }
    return true;
}
}  // namespace

void FrameBufferDeleter::operator()(uint8_t* buffer) const {
    heap_caps_free(buffer);
}

bool configured(const FrameEndpoint& endpoint) {
    const String origin(endpoint.origin);
    return origin.startsWith("https://") && origin.length() > 8 &&
           origin.indexOf('/', 8) == -1 && origin.indexOf('?') == -1 &&
           origin.indexOf('#') == -1 && origin.indexOf('@') == -1 &&
           identifier(endpoint.id, 1, 64) && identifier(endpoint.token, 43, 43) &&
           std::strncmp(endpoint.ca, "-----BEGIN CERTIFICATE-----", 27) == 0 &&
           endpoint.ntpServer[0] != '\0';
}

FrameDownload downloadFrame(const FrameEndpoint& endpoint, const IndoorReading* indoor,
                            uint32_t batteryMillivolts, const FrameDigest* lastDrawn) {
    FrameDownload result;
    if (!configured(endpoint)) return result;

    configTime(0, 0, endpoint.ntpServer);
    tm time{};
    if (!getLocalTime(&time, 10000)) return result;

    WiFiClientSecure tls;
    tls.setCACert(endpoint.ca);
    tls.setHandshakeTimeout(8);
    HTTPClient http;
    http.setConnectTimeout(5000);
    http.setTimeout(18000);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    http.useHTTP10(true);

    const String url = String(endpoint.origin) + "/v1/devices/" + endpoint.id + "/frame";
    if (!http.begin(tls, url)) return result;
    const char* headers[] = {"Content-Length", "Content-Type", "Transfer-Encoding",
                             "Content-Encoding", "X-Frame-Format", "X-Frame-SHA256"};
    http.collectHeaders(headers, sizeof(headers) / sizeof(headers[0]));
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + endpoint.token);
    http.addHeader("Accept-Encoding", "identity");
    String body;
    if (!makeTelemetry(body, indoor, batteryMillivolts, lastDrawn)) return result;
    const int status = http.POST(body);
    if (status == 204 && lastDrawn) {
        result.status = FrameDownload::Status::unchanged;
        return result;
    }
    const String contentEncoding = http.header("Content-Encoding");
    if (status != 200 || http.getSize() != static_cast<int>(kFrameLength) ||
        http.header("Content-Length") != "192016" ||
        http.header("Content-Type") != "application/octet-stream" ||
        http.header("X-Frame-Format") != kFrameFormat ||
        !http.header("Transfer-Encoding").isEmpty() ||
        (!contentEncoding.isEmpty() && contentEncoding != "identity") ||
        !parseFrameSha256(http.header("X-Frame-SHA256").c_str(), result.advertised)) {
        return result;
    }
    result.bytes.reset(static_cast<uint8_t*>(heap_caps_malloc(kFrameLength, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)));
    WiFiClient* stream = http.getStreamPtr();
    if (!result.bytes || !stream || !readFrame(*stream, result.bytes.get())) return result;
    result.status = FrameDownload::Status::downloaded;
    return result;
}

bool hashFrame(const uint8_t* bytes, size_t length, FrameDigest& digest) {
    return mbedtls_sha256_ret(bytes, length, digest.data(), 0) == 0;
}

}  // namespace vistink
