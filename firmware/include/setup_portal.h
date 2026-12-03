#pragma once

#include <cstddef>
#include <cstdint>

namespace vistink {

constexpr char kSetupHost[] = "192.168.4.1";
constexpr char kSetupOrigin[] = "http://192.168.4.1";
constexpr char kSetupMdnsName[] = "vistink";
constexpr char kSetupMdnsOrigin[] = "http://vistink.local";
constexpr size_t kSetupPassphraseDigits = 8;

template <typename Random>
void makeSetupPassphrase(char (&password)[kSetupPassphraseDigits + 1], Random sample) {
    constexpr uint32_t codes = 100000000;
    // Reject the incomplete final block before reducing to eight digits.
    constexpr uint32_t limit = UINT32_MAX / codes * codes;
    uint32_t value = sample();
    while (value >= limit) value = sample();
    value %= codes;
    for (size_t index = kSetupPassphraseDigits; index > 0; --index) {
        password[index - 1] = '0' + value % 10;
        value /= 10;
    }
    password[kSetupPassphraseDigits] = '\0';
}

enum class SetupResult { unavailable, closed, saved };
struct DeviceSettings;
using PresentSetup = bool (*)(const char* ssid, const char* password);
using CancelSetup = bool (*)();

SetupResult runSetupPortal(const DeviceSettings& initial, PresentSetup present, CancelSetup cancelled);

}  // namespace vistink
