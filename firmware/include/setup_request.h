#pragma once

#include <ArduinoJson.h>
#include <cstring>

#include "device_settings.h"
#include "setup_portal.h"

namespace vistink {

constexpr size_t kMaxSetupBody = 8192;

inline size_t setupHostnameLength(const char* host) {
    const size_t length = std::strcspn(host, ":");
    if (host[length] && std::strcmp(host + length, ":80") != 0) return 0;
    if (length == sizeof(kSetupHost) - 1 && std::strncmp(host, kSetupHost, length) == 0) return length;

    constexpr size_t nameLength = sizeof(kSetupMdnsName) - 1;
    constexpr char domain[] = ".local";
    if (length < nameLength + sizeof(domain) - 1 ||
        std::strncmp(host, kSetupMdnsName, nameLength) != 0) return 0;
    const char* suffix = host + nameLength;
    if (*suffix == '-') {
        // ESP-IDF uses decimal suffixes beginning with -2 when a name collides.
        const char* digits = ++suffix;
        const size_t digitCount = std::strspn(digits, "0123456789");
        if (!digitCount || digitCount > 10 || *digits == '0' || (digitCount == 1 && *digits == '1')) return 0;
        suffix += digitCount;
    }
    return static_cast<size_t>(host + length - suffix) == sizeof(domain) - 1 &&
           std::strncmp(suffix, domain, sizeof(domain) - 1) == 0 ? length : 0;
}

inline bool isSetupOrigin(const char* host, const char* origin) {
    constexpr char scheme[] = "http://";
    constexpr size_t schemeLength = sizeof(scheme) - 1;
    const size_t length = setupHostnameLength(host);
    return length && std::strncmp(origin, scheme, schemeLength) == 0 &&
           std::strlen(origin + schemeLength) == length && std::strncmp(host, origin + schemeLength, length) == 0;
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

inline JsonObjectConst parseSettingsObject(JsonDocument& input, const char* body, size_t length) {
    if (!body || !length || length > kMaxSetupBody || std::memchr(body, '\0', length)) return {};
    if (deserializeJson(input, body, length, DeserializationOption::NestingLimit(4))) return {};
    return input.as<JsonObjectConst>();
}

inline bool parseSetupRequest(const char* body, size_t length, DeviceSettings& settings) {
    if (!validDeviceSettings(settings)) return false;
    JsonDocument input;
    const auto root = parseSettingsObject(input, body, length);
    const auto wifi = root["wifi"].as<JsonArrayConst>();
    if (!root || root.size() != 1 || !wifi || !wifi.size() || wifi.size() > kMaxWifiProfiles) return false;

    settings.wifiCount = static_cast<uint8_t>(wifi.size());
    uint8_t index = 0;
    for (auto& profile : settings.wifi) profile = WifiProfile{};
    for (const auto entry : wifi) {
        auto& profile = settings.wifi[index++];
        if (!jsonSettingsText(profile.ssid, entry["ssid"]) ||
            !jsonSettingsText(profile.password, entry["password"])) return false;
    }
    return validDeviceSettings(settings);
}

inline bool parseProvisionRequest(const char* body, size_t length, DeviceSettings& settings) {
    JsonDocument input;
    const auto root = parseSettingsObject(input, body, length);
    if (!root || !jsonSettingsText(settings.origin, root["origin"]) ||
        !jsonSettingsText(settings.deviceId, root["deviceId"]) ||
        !jsonSettingsText(settings.token, root["token"]) ||
        !jsonSettingsText(settings.ca, root["ca"])) return false;

    const auto update = root["updateMinutes"];
    if (!update.isNull()) {
        if (!update.is<uint16_t>()) return false;
        settings.updateMinutes = update.as<uint16_t>();
    }
    const auto quietStart = root["quietStart"];
    const auto quietEnd = root["quietEnd"];
    if (!quietStart.isNull() || !quietEnd.isNull()) {
        if (!quietStart.is<uint16_t>() || !quietEnd.is<uint16_t>()) return false;
        settings.quietStart = quietStart.as<uint16_t>();
        settings.quietEnd = quietEnd.as<uint16_t>();
    }
    return validDeviceSettings(settings);
}

}  // namespace vistink
