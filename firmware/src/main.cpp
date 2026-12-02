#include <Arduino.h>
#include <TFT_eSPI.h>
#include <WiFi.h>
#include <Wire.h>
#include <esp_timer.h>

#include "sht4x.h"

#if __has_include("wifi.local.h")
#include "wifi.local.h"
#endif

#ifndef EPAPER_ENABLE
#error "Seeed_GFX must select the reTerminal E1002 display"
#endif

namespace {
constexpr uint8_t kSerialRx = 44;
constexpr uint8_t kSerialTx = 43;
constexpr uint8_t kSda = 19;
constexpr uint8_t kScl = 20;
constexpr uint8_t kSht4xAddress = 0x44;
constexpr uint8_t kSht4xHighPrecision = 0xFD;
constexpr uint8_t kBatteryAdc = 1;
constexpr uint8_t kBatteryEnable = 21;
constexpr uint32_t kExpectedFlashSize = 32U * 1024U * 1024U;
constexpr uint32_t kExpectedPsramSize = 8U * 1024U * 1024U;
constexpr uint64_t kPanelDiagnosticTimeoutUs = 120ULL * 1000 * 1000;
bool patternAttempted = false;

bool readIndoor(vistink::IndoorReading& reading) {
    if (!Wire.begin(kSda, kScl)) {
        return false;
    }
    Wire.setTimeOut(30);
    Wire.beginTransmission(kSht4xAddress);
    Wire.write(kSht4xHighPrecision);
    if (Wire.endTransmission() != 0) {
        return false;
    }
    delay(10);
    uint8_t sample[6];
    if (Wire.requestFrom(kSht4xAddress, sizeof(sample)) != sizeof(sample)) {
        return false;
    }
    for (auto& byte : sample) {
        byte = static_cast<uint8_t>(Wire.read());
    }
    return vistink::decodeSht4x(sample, reading);
}

uint32_t readBatteryMillivolts() {
    pinMode(kBatteryEnable, OUTPUT);
    digitalWrite(kBatteryEnable, LOW);
    analogReadResolution(12);
    analogSetPinAttenuation(kBatteryAdc, ADC_11db);
    digitalWrite(kBatteryEnable, HIGH);
    delay(100);
    constexpr int samples = 8;
    uint32_t sum = 0;
    for (int i = 0; i < samples; ++i) {
        sum += analogReadMilliVolts(kBatteryAdc);
        delay(2);
    }
    digitalWrite(kBatteryEnable, LOW);
    return (2 * sum + samples / 2) / samples;
}

void checkWifi() {
#if defined(VISTINK_DIAGNOSTIC_WIFI_SSID) && defined(VISTINK_DIAGNOSTIC_WIFI_PASSWORD)
    if (sizeof(VISTINK_DIAGNOSTIC_WIFI_SSID) <= 1 ||
        sizeof(VISTINK_DIAGNOSTIC_WIFI_PASSWORD) <= 1) {
        Serial1.println("Wi-Fi: unconfigured");
        return;
    }
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(false);
    WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);
    WiFi.begin(VISTINK_DIAGNOSTIC_WIFI_SSID, VISTINK_DIAGNOSTIC_WIFI_PASSWORD);
    const uint32_t start = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
        delay(100);
    }
    if (WiFi.status() == WL_CONNECTED) {
        const String ssid = WiFi.SSID();
        const IPAddress ipv4 = WiFi.localIP();
        const int32_t rssi = WiFi.RSSI();
        Serial1.printf("Wi-Fi: connected; SSID present=%s; IPv4 present=%s; RSSI=%ld dBm\n",
                      ssid.isEmpty() ? "no" : "yes", ipv4 == IPAddress() ? "no" : "yes",
                      static_cast<long>(rssi));
    } else {
        Serial1.println("Wi-Fi: connection timed out");
    }
    WiFi.disconnect(true);
#else
    Serial1.println("Wi-Fi: unconfigured");
#endif
}

void showPattern() {
    if (patternAttempted) {
        Serial1.println("Pattern already requested in this boot");
        return;
    }
    patternAttempted = true;
    if (ESP.getPsramSize() != kExpectedPsramSize || ESP.getFlashChipSize() != kExpectedFlashSize) {
        Serial1.println("Pattern skipped: unexpected flash or PSRAM size");
        return;
    }

    EPaper screen;
    if (screen.getPointer() == nullptr || screen.width() != 800 || screen.height() != 480) {
        Serial1.println("Pattern skipped: display buffer unavailable");
        return;
    }
    // ED2208 waits indefinitely for BUSY. The one-shot diagnostic never runs
    // automatically on boot, including after this timeout restarts the board.
    esp_timer_create_args_t timeoutArgs{};
    timeoutArgs.callback = [](void*) { esp_restart(); };
    timeoutArgs.name = "panel_diag";
    esp_timer_handle_t timeout;
    if (esp_timer_create(&timeoutArgs, &timeout) != ESP_OK) {
        Serial1.println("Pattern skipped: timeout timer unavailable");
        return;
    }
    if (esp_timer_start_once(timeout, kPanelDiagnosticTimeoutUs) != ESP_OK) {
        esp_timer_delete(timeout);
        Serial1.println("Pattern skipped: could not arm the timeout");
        return;
    }
    screen.begin();
    const uint16_t colors[] = {TFT_WHITE, TFT_BLACK, TFT_RED, TFT_YELLOW, TFT_BLUE, TFT_GREEN};
    for (int i = 0; i < 6; ++i) {
        const int left = screen.width() * i / 6;
        const int right = screen.width() * (i + 1) / 6;
        screen.fillRect(left, 0, right - left, screen.height(), colors[i]);
    }
    screen.fillRect(0, 0, 10, 10, TFT_BLACK);
    screen.fillRect(790, 470, 10, 10, TFT_WHITE);
    const uint32_t start = millis();
    screen.update();
    esp_timer_stop(timeout);
    esp_timer_delete(timeout);
    Serial1.printf("Panel update returned in %lu ms; verify colors and orientation visually\n",
                  static_cast<unsigned long>(millis() - start));
}
}  // namespace

void setup() {
    vistink::IndoorReading reading{};
    const bool indoorValid = readIndoor(reading);
    const uint32_t battery = readBatteryMillivolts();
    Serial1.begin(115200, SERIAL_8N1, kSerialRx, kSerialTx);
    Serial1.println("Vistink v0.1.0 E1002 diagnostics");
    Serial1.printf("Flash: %lu bytes; PSRAM: %lu bytes\n",
                  static_cast<unsigned long>(ESP.getFlashChipSize()),
                  static_cast<unsigned long>(ESP.getPsramSize()));
    if (indoorValid) {
        Serial1.printf("SHT4x: %.1f C, %.0f %%\n", reading.temperatureC, reading.humidityPercent);
    } else {
        Serial1.println("SHT4x: unavailable");
    }
    if (battery >= 2500 && battery <= 4500) {
        Serial1.printf("Battery: %lu mV\n", static_cast<unsigned long>(battery));
    } else {
        Serial1.println("Battery: unavailable");
    }
    checkWifi();
    Serial1.println("Send p to request one full-screen test pattern");
}

void loop() {
    if (Serial1.available() && Serial1.read() == 'p') {
        showPattern();
    }
    delay(20);
}
