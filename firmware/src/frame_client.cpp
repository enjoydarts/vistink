#include "frame_client.h"
#include "frame_http.h"

#include <ArduinoJson.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_heap_caps.h>
#include <esp_sntp.h>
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
                   uint32_t batteryMillivolts, int8_t batteryPercent, const FrameDigest* lastDrawn) {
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
    telemetry["battery_percent"] = nullptr;
    if (batteryPercent >= 0 && batteryPercent <= 100) telemetry["battery_percent"] = batteryPercent;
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

constexpr uint32_t exchangeTimeoutMs = 25000;

bool writeRequest(WiFiClientSecure& connection, const char* text, size_t size, uint32_t started) {
    size_t offset = 0;
    while (offset < size && millis() - started < exchangeTimeoutMs) {
        const auto written = connection.write(reinterpret_cast<const uint8_t*>(text) + offset, size - offset);
        if (!written) return false;
        offset += written;
    }
    return offset == size && millis() - started < exchangeTimeoutMs;
}

bool credentialsConfigured(const FrameEndpoint& endpoint) {
    return identifier(endpoint.id, 1, 64) && identifier(endpoint.token, 43, 43) &&
           std::strncmp(endpoint.ca, "-----BEGIN CERTIFICATE-----", 27) == 0 &&
           endpoint.ntpServer[0] != '\0';
}

bool synchronizeTime(const char* server) {
    static bool synchronized = false;
    if (synchronized) return true;
    sntp_set_sync_status(SNTP_SYNC_STATUS_RESET);
    configTime(0, 0, server);
    const uint32_t started = millis();
    while (millis() - started < 10000) {
        if (sntp_get_sync_status() == SNTP_SYNC_STATUS_COMPLETED && time(nullptr) >= 1704067200) {
            synchronized = true;
            break;
        }
        delay(20);
    }
    esp_sntp_stop();
    return synchronized;
}
}  // namespace

void FrameBufferDeleter::operator()(uint8_t* buffer) const {
    heap_caps_free(buffer);
}

bool configured(const FrameEndpoint& endpoint) {
    HttpsOrigin origin{};
    return parseHttpsOrigin(endpoint.origin, origin) && credentialsConfigured(endpoint);
}

FrameDownload downloadFrame(const FrameEndpoint& endpoint, const IndoorReading* indoor,
                            uint32_t batteryMillivolts, int8_t batteryPercent,
                            const FrameDigest* lastDrawn) {
    FrameDownload result;
    HttpsOrigin origin{};
    if (!parseHttpsOrigin(endpoint.origin, origin) || !credentialsConfigured(endpoint)) return result;

    if (!synchronizeTime(endpoint.ntpServer)) return result;

    String body;
    if (!makeTelemetry(body, indoor, batteryMillivolts, batteryPercent, lastDrawn)) return result;
    char headers[640];
    const int length = snprintf(headers, sizeof(headers),
                                "POST /v1/devices/%s/frame HTTP/1.0\r\n"
                                "Host: %s\r\nUser-Agent: Vistink/0.1.0\r\nConnection: close\r\n"
                                "Content-Type: application/json\r\nContent-Length: %u\r\n"
                                "Authorization: Bearer %s\r\nAccept-Encoding: identity\r\n\r\n",
                                endpoint.id, endpoint.origin + 8, body.length(), endpoint.token);
    if (length < 0 || static_cast<size_t>(length) >= sizeof(headers)) return result;

    WiFiClientSecure tls;
    tls.setCACert(endpoint.ca);
    tls.setHandshakeTimeout(8);
    if (!tls.connect(origin.host, origin.port, 5000)) return result;
    const uint32_t started = millis();
    if (!writeRequest(tls, headers, length, started) ||
        !writeRequest(tls, body.c_str(), body.length(), started)) return result;
    auto read = [&](uint8_t* bytes, size_t capacity) -> size_t {
        while (millis() - started < exchangeTimeoutMs) {
            const int available = tls.available();
            if (available > 0) {
                const size_t count = std::min({capacity, static_cast<size_t>(available), size_t{2048}});
                const int received = tls.read(bytes, count);
                return received > 0 && millis() - started < exchangeTimeoutMs
                           ? static_cast<size_t>(received) : 0;
            }
            if (!tls.connected()) return 0;
            delay(10);
        }
        return 0;
    };
    FrameHttpReader<decltype(read)> reader(read);
    const auto response = reader.readHeaders(lastDrawn != nullptr);
    if (response.status == HttpFrameStatus::unchanged) {
        result.status = FrameDownload::Status::unchanged;
        return result;
    }
    if (response.status != HttpFrameStatus::body) return result;

    result.bytes.reset(static_cast<uint8_t*>(heap_caps_malloc(kFrameLength, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)));
    if (!result.bytes || !reader.readBody(result.bytes.get(), kFrameLength)) return {};
    result.advertised = response.advertised;
    result.status = FrameDownload::Status::downloaded;
    return result;
}

bool hashFrame(const uint8_t* bytes, size_t length, FrameDigest& digest) {
    return mbedtls_sha256_ret(bytes, length, digest.data(), 0) == 0;
}

}  // namespace vistink
