#include "device_settings.h"

#include <cassert>
#include <cstring>

using namespace vistink;

int main() {
    DeviceSettings settings{};
    std::strcpy(settings.origin, "https://api.example.invalid:8443");
    std::strcpy(settings.deviceId, "e1002-test");
    std::memset(settings.token, 'A', 43);
    std::strcpy(settings.ca, "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n");
    std::strcpy(settings.wifi[0].ssid, "合成ネットワーク");
    std::strcpy(settings.wifi[0].password, "fixture-passphrase");
    settings.wifiCount = 1;
    assert(validDeviceSettings(settings));
    assert(validWifiProfile(settings.wifi[0]));
    assert(validSsid(settings.wifi[0].ssid, std::strlen(settings.wifi[0].ssid)));
    assert(!validSsid("\xed\xa0\x80", 3));
    assert(!validSsid("a\0b", 3));
    assert(!validSsid("line\nfeed", 9));

    auto invalid = settings;
    invalid.version++;
    assert(!validDeviceSettings(invalid));
    invalid = settings;
    invalid.wifiCount = 6;
    assert(!validDeviceSettings(invalid));
    invalid = settings;
    invalid.updateMinutes = 14;
    assert(!validDeviceSettings(invalid));
    invalid.updateMinutes = 180;
    assert(validDeviceSettings(invalid));
    invalid.quietEnd = 1440;
    assert(!validDeviceSettings(invalid));
    invalid = settings;
    std::memset(invalid.origin, 'a', sizeof(invalid.origin));
    assert(!validDeviceSettings(invalid));
    invalid = settings;
    invalid.token[12] = '\n';
    assert(!validDeviceSettings(invalid));

    auto profile = settings.wifi[0];
    std::strcpy(profile.password, "short");
    assert(!validWifiProfile(profile));
    std::memset(profile.password, 'a', 64);
    profile.password[64] = '\0';
    assert(validWifiProfile(profile));
    profile.password[63] = 'g';
    assert(!validWifiProfile(profile));

    uint8_t order[] = {3, 0, 1, 2, 4};
    for (uint8_t i = 0; i < 5; ++i) assert(wifiProfileIndex(5, 3, i) == order[i]);
    for (uint8_t i = 0; i < 5; ++i) assert(wifiProfileIndex(5, 5, i) == i);
    assert(preferredWifiIndex(5, 9, preferredWifiValue(9, 2)) == 2);
    assert(preferredWifiIndex(5, 10, preferredWifiValue(9, 2)) == kNoWifiPreference);
    assert(preferredWifiIndex(2, 9, preferredWifiValue(9, 2)) == kNoWifiPreference);
}
