#include "device_settings.h"

#include <nvs.h>

namespace vistink {
namespace {
constexpr char kSettingsKey[] = "settings";
constexpr char kPreferredWifiKey[] = "last_wifi";
static_assert(sizeof(DeviceSettings) == 4980, "Update the settings schema version if its layout changes");
}

SettingsLoad loadDeviceSettings(DeviceSettings& settings) {
    nvs_handle_t handle = 0;
    const auto opened = nvs_open(kSettingsNamespace, NVS_READONLY, &handle);
    if (opened == ESP_ERR_NVS_NOT_FOUND) return SettingsLoad::absent;
    if (opened != ESP_OK) return SettingsLoad::unavailable;

    size_t length = sizeof(settings);
    const auto result = nvs_get_blob(handle, kSettingsKey, &settings, &length);
    nvs_close(handle);
    if (result == ESP_ERR_NVS_NOT_FOUND) return SettingsLoad::absent;
    if (result != ESP_OK || length != sizeof(settings) || !settings.revision ||
        !validDeviceSettings(settings)) return SettingsLoad::unavailable;
    return SettingsLoad::loaded;
}

bool saveDeviceSettings(const DeviceSettings& settings) {
    if (!settings.revision || !validDeviceSettings(settings)) return false;
    nvs_handle_t handle = 0;
    if (nvs_open(kSettingsNamespace, NVS_READWRITE, &handle) != ESP_OK) return false;
    const bool saved = nvs_set_blob(handle, kSettingsKey, &settings, sizeof(settings)) == ESP_OK &&
                       nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return saved;
}

uint8_t readPreferredWifi(const DeviceSettings& settings) {
    if (!settings.revision) return kNoWifiPreference;
    nvs_handle_t handle = 0;
    if (nvs_open(kSettingsNamespace, NVS_READONLY, &handle) != ESP_OK) return kNoWifiPreference;
    uint64_t value = 0;
    nvs_get_u64(handle, kPreferredWifiKey, &value);
    nvs_close(handle);
    return preferredWifiIndex(settings.wifiCount, settings.revision, value);
}

void rememberPreferredWifi(const DeviceSettings& settings, uint8_t profile) {
    if (!settings.revision || profile >= settings.wifiCount) return;
    nvs_handle_t handle = 0;
    if (nvs_open(kSettingsNamespace, NVS_READWRITE, &handle) != ESP_OK) return;
    uint64_t previous = 0;
    nvs_get_u64(handle, kPreferredWifiKey, &previous);
    const uint64_t next = preferredWifiValue(settings.revision, profile);
    if (previous != next && nvs_set_u64(handle, kPreferredWifiKey, next) == ESP_OK) nvs_commit(handle);
    nvs_close(handle);
}

}  // namespace vistink
