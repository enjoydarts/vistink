#include "device_settings.h"

#include <Arduino.h>
#include <esp_system.h>
#include <mbedtls/x509_crt.h>

#include <memory>
#include <new>

#include "setup_request.h"

namespace vistink {
namespace {

bool readProvisionBytes(char* buffer, size_t length, uint32_t started) {
    size_t received = 0;
    while (received < length && millis() - started < 7000) {
        const int next = Serial1.read();
        if (next < 0) delay(1);
        else buffer[received++] = static_cast<char>(next);
    }
    return received == length;
}

bool validCa(const char* pem) {
    mbedtls_x509_crt chain;
    mbedtls_x509_crt_init(&chain);
    const int parsed = mbedtls_x509_crt_parse(&chain, reinterpret_cast<const uint8_t*>(pem),
                                              std::strlen(pem) + 1);
    bool valid = parsed == 0 && chain.raw.len > 0;
    for (auto* cert = &chain; valid && cert; cert = cert->next) valid = cert->ca_istrue != 0;
    mbedtls_x509_crt_free(&chain);
    return valid;
}

}  // namespace

bool provisionDeviceOverUsb() {
    auto settings = std::unique_ptr<DeviceSettings>(new (std::nothrow) DeviceSettings{});
    if (!settings || loadDeviceSettings(*settings) == SettingsLoad::unavailable) {
        Serial1.println("PROVISION STORAGE ERROR");
        return false;
    }
    Serial1.println("PROVISION READY");
    const uint32_t started = millis();
    char header[2]{};
    if (!readProvisionBytes(header, sizeof(header), started)) {
        Serial1.println("PROVISION TIMEOUT");
        return false;
    }
    const size_t length = static_cast<uint8_t>(header[0]) | (size_t{static_cast<uint8_t>(header[1])} << 8);
    if (!length || length > kMaxSetupBody) {
        Serial1.println("PROVISION INVALID");
        return false;
    }
    auto body = std::unique_ptr<char[]>(new (std::nothrow) char[length]);
    if (!body || !readProvisionBytes(body.get(), length, started)) {
        Serial1.println("PROVISION TIMEOUT");
        return false;
    }
    if (!parseProvisionRequest(body.get(), length, *settings) || !validCa(settings->ca)) {
        Serial1.println("PROVISION INVALID");
        return false;
    }
    do {
        settings->revision = esp_random();
    } while (!settings->revision);
    if (!saveDeviceSettings(*settings)) {
        Serial1.println("PROVISION STORAGE ERROR");
        return false;
    }
    Serial1.println("PROVISION SAVED");
    return true;
}

}  // namespace vistink
