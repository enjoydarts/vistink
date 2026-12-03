#pragma once

#include "frame_http.h"
#include "power_policy.h"

namespace vistink {

constexpr char kSettingsNamespace[] = "vistink";
constexpr uint16_t kSettingsVersion = 1;
constexpr uint8_t kMaxWifiProfiles = 5;
constexpr uint8_t kNoWifiPreference = UINT8_MAX;

struct WifiProfile {
    char ssid[33]{};
    char password[65]{};
};

struct DeviceSettings {
    uint32_t revision = 0;
    uint16_t version = kSettingsVersion;
    uint16_t updateMinutes = kDefaultUpdateMinutes;
    uint16_t quietStart = 0;
    uint16_t quietEnd = 0;
    uint8_t wifiCount = 0;
    char origin[268]{};
    char deviceId[65]{};
    char token[44]{};
    char ca[4097]{};
    WifiProfile wifi[kMaxWifiProfiles]{};
};

enum class SettingsLoad { absent, loaded, unavailable };
SettingsLoad loadDeviceSettings(DeviceSettings& settings);
bool saveDeviceSettings(const DeviceSettings& settings);
bool provisionDeviceOverUsb();
uint8_t readPreferredWifi(const DeviceSettings& settings);
void rememberPreferredWifi(const DeviceSettings& settings, uint8_t profile);

template <size_t Capacity>
bool terminated(const char (&buffer)[Capacity]) {
    return std::memchr(buffer, '\0', Capacity) != nullptr;
}

template <size_t Capacity>
bool copySettingsText(char (&output)[Capacity], const char* value, size_t length) {
    if (!value || length >= Capacity || std::memchr(value, '\0', length)) return false;
    std::memcpy(output, value, length);
    output[length] = '\0';
    return true;
}

inline bool validIdentifier(const char* value, size_t minimum, size_t maximum) {
    if (!value) return false;
    const size_t length = std::strlen(value);
    if (length < minimum || length > maximum) return false;
    for (const char* cursor = value; *cursor; ++cursor) {
        const char ch = *cursor;
        if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
              (ch >= '0' && ch <= '9') || ch == '-' || ch == '_')) return false;
    }
    return true;
}

inline bool validSsid(const char* text, size_t length) {
    if (!text || !length || length > 32) return false;
    const auto* bytes = reinterpret_cast<const uint8_t*>(text);
    for (size_t index = 0; index < length;) {
        const uint8_t lead = bytes[index++];
        if (lead < 0x20 || lead == 0x7f) return false;
        if (lead < 0x80) continue;
        if (lead < 0xc2 || lead > 0xf4) return false;
        const size_t trailing = lead < 0xe0 ? 1 : (lead < 0xf0 ? 2 : 3);
        if (index + trailing > length) return false;
        const uint8_t second = bytes[index];
        if ((lead == 0xe0 && second < 0xa0) || (lead == 0xed && second >= 0xa0) ||
            (lead == 0xf0 && second < 0x90) || (lead == 0xf4 && second >= 0x90)) return false;
        for (size_t tail = 0; tail < trailing; ++tail) {
            if ((bytes[index++] & 0xc0) != 0x80) return false;
        }
    }
    return true;
}

inline bool validWifiProfile(const WifiProfile& profile) {
    if (!terminated(profile.ssid) || !terminated(profile.password) ||
        !validSsid(profile.ssid, std::strlen(profile.ssid))) return false;
    const size_t length = std::strlen(profile.password);
    if (length < 8) return false;
    for (size_t i = 0; i < length; ++i) {
        const char ch = profile.password[i];
        if (length == 64) {
            if (!((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'F') || (ch >= 'a' && ch <= 'f'))) return false;
        } else if (ch < 0x20 || ch > 0x7e) {
            return false;
        }
    }
    return true;
}

inline bool validDeviceSettings(const DeviceSettings& settings) {
    if (settings.version != kSettingsVersion || settings.wifiCount > kMaxWifiProfiles ||
        settings.updateMinutes < 15 || settings.updateMinutes > 180 ||
        settings.quietStart >= 1440 || settings.quietEnd >= 1440 ||
        !terminated(settings.origin) || !terminated(settings.deviceId) || !terminated(settings.token) ||
        !terminated(settings.ca)) return false;
    HttpsOrigin origin{};
    if (!parseHttpsOrigin(settings.origin, origin) || !validIdentifier(settings.deviceId, 1, 64) ||
        !validIdentifier(settings.token, 43, 43) ||
        std::strncmp(settings.ca, "-----BEGIN CERTIFICATE-----", 27) != 0) return false;
    for (uint8_t i = 0; i < settings.wifiCount; ++i) {
        if (!validWifiProfile(settings.wifi[i])) return false;
    }
    return true;
}

inline uint64_t preferredWifiValue(uint32_t revision, uint8_t index) {
    return (static_cast<uint64_t>(revision) << 8) | index;
}

inline uint8_t preferredWifiIndex(uint8_t count, uint32_t revision, uint64_t value) {
    const auto index = static_cast<uint8_t>(value);
    return revision && (value >> 8) == revision && index < count ? index : kNoWifiPreference;
}

inline uint8_t wifiProfileIndex(uint8_t count, uint8_t preferred, uint8_t attempt) {
    if (preferred >= count) return attempt;
    if (attempt == 0) return preferred;
    return attempt <= preferred ? attempt - 1 : attempt;
}

}  // namespace vistink
