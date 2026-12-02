#pragma once

#include <ArduinoJson.h>

#include "device_settings.h"
#include "setup_portal.h"

namespace vistink {

constexpr size_t kMaxSetupBody = 8192;

inline bool isSetupOrigin(const char* host, const char* origin) {
    return (std::strcmp(host, kSetupHost) == 0 || std::strcmp(host, "192.168.4.1:80") == 0) &&
           std::strcmp(origin, kSetupOrigin) == 0;
}

inline bool appendSetupNetwork(JsonArray choices, const char* ssid, size_t length) {
    if (!validSsid(ssid, length)) return false;
    const JsonString name(ssid, length);
    for (const auto choice : choices) {
        if (choice.as<JsonString>() == name) return false;
    }
    return choices.add(name);
}

template <size_t Capacity>
bool jsonSettingsText(char (&output)[Capacity], JsonVariantConst value) {
    const auto text = value.as<JsonString>();
    return copySettingsText(output, text.c_str(), text.size());
}

inline bool parseSetupRequest(const char* body, size_t length, DeviceSettings& settings) {
    if (!body || !length || length > kMaxSetupBody || std::memchr(body, '\0', length)) return false;
    JsonDocument input;
    if (deserializeJson(input, body, length, DeserializationOption::NestingLimit(4))) return false;
    const auto root = input.as<JsonObjectConst>();
    const auto wifi = root["wifi"].as<JsonArrayConst>();
    if (!root || !wifi || !wifi.size() || wifi.size() > kMaxWifiProfiles ||
        !root["updateMinutes"].is<uint16_t>() || !root["quietStart"].is<uint16_t>() ||
        !root["quietEnd"].is<uint16_t>()) return false;

    if (!jsonSettingsText(settings.origin, root["origin"]) ||
        !jsonSettingsText(settings.deviceId, root["deviceId"]) ||
        !jsonSettingsText(settings.token, root["token"]) ||
        !jsonSettingsText(settings.ca, root["ca"])) return false;
    settings.updateMinutes = root["updateMinutes"].as<uint16_t>();
    settings.quietStart = root["quietStart"].as<uint16_t>();
    settings.quietEnd = root["quietEnd"].as<uint16_t>();
    settings.wifiCount = static_cast<uint8_t>(wifi.size());
    uint8_t index = 0;
    for (const auto entry : wifi) {
        auto& profile = settings.wifi[index++];
        if (!jsonSettingsText(profile.ssid, entry["ssid"]) ||
            !jsonSettingsText(profile.password, entry["password"])) return false;
    }
    return validDeviceSettings(settings);
}

}  // namespace vistink
