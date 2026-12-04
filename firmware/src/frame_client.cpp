#include "frame_client.h"
#include "device_settings.h"
#include "firmware_version.h"
#include "operation_timeouts.h"

#include <ArduinoJson.h>
#include <WiFi.h>
#include <esp_heap_caps.h>
#include <mbedtls/sha256.h>

namespace vistink {
namespace {

bool makeTelemetry(String& body, const IndoorReading* indoor,
                   uint32_t batteryMillivolts, int8_t batteryPercent, const FrameDigest* lastDrawn) {
    JsonDocument telemetry;
    telemetry["schema_version"] = 1;
    telemetry["firmware_version"] = VISTINK_FW_VERSION;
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
    if (validSsid(ssid.c_str(), ssid.length())) wifi["ssid"] = ssid;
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

}  // namespace

void FrameBufferDeleter::operator()(uint8_t* buffer) const {
    heap_caps_free(buffer);
}

FrameDownload downloadFrame(const FrameEndpoint& endpoint, const IndoorReading* indoor,
                            uint32_t batteryMillivolts, int8_t batteryPercent,
                            const FramePageRequest& request, const FrameDigest* lastDrawn) {
    FrameDownload result;
    String body;
    char suffix[kFrameRequestSuffixSize];
    if (!frameRequestSuffix(request, suffix)) return result;
    if (!makeTelemetry(body, indoor, batteryMillivolts, batteryPercent, lastDrawn)) return result;
    DeviceHttps connection;
    if (!connection.request(endpoint, suffix, kFrameTimeoutMs, &body)) return result;
    FrameHttpReader<DeviceHttps&> reader(connection);
    const auto response = reader.readHeaders(request);
    result.page = response.page;
    if (response.status == HttpFrameStatus::unsupportedPage) {
        result.status = FrameDownload::Status::unsupportedPage;
        return result;
    }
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
