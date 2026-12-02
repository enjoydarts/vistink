#include <Arduino.h>
#include <Preferences.h>
#include <TFT_eSPI.h>
#include <WiFi.h>
#include <Wire.h>
#include <esp_timer.h>

#include "frame_client.h"
#include "sht4x.h"

#if __has_include("wifi.local.h")
#include "wifi.local.h"
#endif

#if __has_include("frame.local.h")
#include "frame.local.h"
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
constexpr uint32_t kPanelMinimumGapMs = 60000;
constexpr uint32_t kPanelMinimumUpdateMs = 5000;
constexpr char kStorageNamespace[] = "vistink";
constexpr char kFramePendingKey[] = "frame_pending";
constexpr char kFrameHashKey[] = "frame_sha256";
bool patternAttempted = false;
bool panelRefreshed = false;
uint32_t lastPanelRefresh = 0;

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

bool connectWifi() {
#if defined(VISTINK_DIAGNOSTIC_WIFI_SSID) && defined(VISTINK_DIAGNOSTIC_WIFI_PASSWORD)
    if (sizeof(VISTINK_DIAGNOSTIC_WIFI_SSID) <= 1 ||
        sizeof(VISTINK_DIAGNOSTIC_WIFI_PASSWORD) <= 1) {
        Serial1.println("Wi-Fi: unconfigured");
        return false;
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
        return true;
    }
    Serial1.println("Wi-Fi: connection timed out");
    WiFi.disconnect(true);
#else
    Serial1.println("Wi-Fi: unconfigured");
#endif
    return false;
}

void checkWifi() {
    if (!connectWifi()) return;
    const String ssid = WiFi.SSID();
    const IPAddress ipv4 = WiFi.localIP();
    const int32_t rssi = WiFi.RSSI();
    Serial1.printf("Wi-Fi: connected; SSID present=%s; IPv4 present=%s; RSSI=%ld dBm\n",
                   ssid.isEmpty() ? "no" : "yes", ipv4 == IPAddress() ? "no" : "yes",
                   static_cast<long>(rssi));
    WiFi.disconnect(true);
}

bool lastDrawnDigest(vistink::FrameDigest& digest) {
    Preferences preferences;
    return preferences.begin(kStorageNamespace, true) &&
           !preferences.getBool(kFramePendingKey, true) &&
           preferences.getBytesLength(kFrameHashKey) == digest.size() &&
           preferences.getBytes(kFrameHashKey, digest.data(), digest.size()) == digest.size();
}

constexpr uint16_t kDisplayColors[] = {TFT_WHITE, TFT_BLACK, TFT_RED, TFT_YELLOW, TFT_BLUE, TFT_GREEN};
static_assert(TFT_WHITE == 0x0 && TFT_BLACK == 0xf && TFT_RED == 0x6 &&
              TFT_YELLOW == 0xb && TFT_BLUE == 0xd && TFT_GREEN == 0x2,
              "Verify the ED2208 palette when changing the display driver");

void drawColorPattern(EPaper& screen) {
    for (int i = 0; i < 6; ++i) {
        const int left = screen.width() * i / 6;
        const int right = screen.width() * (i + 1) / 6;
        screen.fillRect(left, 0, right - left, screen.height(), kDisplayColors[i]);
    }
    screen.fillRect(0, 0, 10, 10, TFT_BLACK);
    screen.fillRect(790, 470, 10, 10, TFT_WHITE);
}

void drawFramePixels(EPaper& screen, const uint8_t* payload) {
    const auto colorAt = [payload](size_t offset) {
        const uint8_t packed = payload[offset / 2];
        return offset % 2 == 0 ? packed >> 4 : packed & 0x0f;
    };
    for (int y = 0; y < vistink::kFrameHeight; ++y) {
        const size_t row = y * vistink::kFrameWidth;
        int start = 0;
        int color = colorAt(row);
        for (int x = 1; x <= vistink::kFrameWidth; ++x) {
            const int next = x == vistink::kFrameWidth ? -1 : colorAt(row + x);
            if (next != color) {
                screen.drawFastHLine(start, y, x - start, kDisplayColors[color]);
                start = x;
                color = next;
            }
        }
    }
}

bool drawPanel(const uint8_t* payload, const vistink::FrameDigest* digest) {
    if (panelRefreshed && millis() - lastPanelRefresh < kPanelMinimumGapMs) {
        Serial1.println("Panel update skipped: wait 60 seconds");
        return false;
    }
    if (ESP.getPsramSize() != kExpectedPsramSize || ESP.getFlashChipSize() != kExpectedFlashSize) {
        Serial1.println("Panel update skipped: unexpected flash or PSRAM size");
        return false;
    }
    EPaper screen;
    if (screen.getPointer() == nullptr || screen.width() != vistink::kFrameWidth ||
        screen.height() != vistink::kFrameHeight) {
        Serial1.println("Panel update skipped: display buffer unavailable");
        return false;
    }

    esp_timer_create_args_t timeoutArgs{};
    timeoutArgs.callback = [](void*) { esp_restart(); };
    timeoutArgs.name = "panel_diag";
    esp_timer_handle_t timeout;
    if (esp_timer_create(&timeoutArgs, &timeout) != ESP_OK) return false;

    Preferences preferences;
    // An interrupted update may have left a different picture on the panel.
    // Keep the previous digest, but do not advertise it while pending is set.
    if (!preferences.begin(kStorageNamespace, false) ||
        preferences.putBool(kFramePendingKey, true) != 1 ||
        esp_timer_start_once(timeout, kPanelDiagnosticTimeoutUs) != ESP_OK) {
        esp_timer_delete(timeout);
        return false;
    }
    const uint32_t start = millis();
    screen.begin();
    if (payload) {
        drawFramePixels(screen, payload);
    } else {
        drawColorPattern(screen);
    }
    const uint32_t updateStarted = millis();
    screen.update();
    esp_timer_stop(timeout);
    esp_timer_delete(timeout);
    lastPanelRefresh = millis();
    panelRefreshed = true;
    if (lastPanelRefresh - updateStarted < kPanelMinimumUpdateMs) {
        Serial1.println("Panel update returned before the expected BUSY cycle");
        return false;
    }
    Serial1.printf("Panel update returned in %lu ms\n",
                   static_cast<unsigned long>(lastPanelRefresh - start));

    if (!digest) return true;
    return preferences.putBytes(kFrameHashKey, digest->data(), digest->size()) == digest->size() &&
           preferences.putBool(kFramePendingKey, false) == 1;
}

void showPattern() {
    if (patternAttempted) {
        Serial1.println("Pattern already requested in this boot");
        return;
    }
    patternAttempted = drawPanel(nullptr, nullptr);
}

void checkFrame() {
#if defined(VISTINK_FRAME_ORIGIN) && defined(VISTINK_FRAME_DEVICE_ID) && \
    defined(VISTINK_FRAME_DEVICE_TOKEN) && defined(VISTINK_FRAME_CA) && defined(VISTINK_NTP_SERVER)
    const vistink::FrameEndpoint endpoint{VISTINK_FRAME_ORIGIN, VISTINK_FRAME_DEVICE_ID,
                                        VISTINK_FRAME_DEVICE_TOKEN, VISTINK_FRAME_CA, VISTINK_NTP_SERVER};
    if (!vistink::configured(endpoint)) {
        Serial1.println("Frame endpoint unconfigured");
        return;
    }
    vistink::IndoorReading reading{};
    const bool valid = readIndoor(reading);
    const uint32_t battery = readBatteryMillivolts();
    if (!connectWifi()) return;
    vistink::FrameDigest previous{};
    const auto* acknowledged = lastDrawnDigest(previous) ? &previous : nullptr;
    auto frame = vistink::downloadFrame(endpoint, valid ? &reading : nullptr, battery, acknowledged);
    WiFi.disconnect(true);

    using Download = vistink::FrameDownload::Status;
    if (frame.status == Download::unchanged) {
        Serial1.println("Frame unchanged (204)");
        return;
    }
    if (frame.status != Download::downloaded) {
        Serial1.println("Frame download failed");
        return;
    }
    const auto result = vistink::applyFrame(
        frame.bytes.get(), vistink::kFrameLength, frame.advertised, acknowledged, vistink::hashFrame,
        [](const uint8_t* payload, const vistink::FrameDigest& digest) {
            return drawPanel(payload, &digest);
        });
    using Result = vistink::FrameResult;
    switch (result) {
        case Result::drawn: Serial1.println("Frame drawn"); break;
        case Result::unchanged: Serial1.println("Frame unchanged"); break;
        case Result::invalid: Serial1.println("Frame integrity check failed"); break;
        case Result::displayFailed: Serial1.println("Frame could not be applied"); break;
    }
#else
    Serial1.println("Frame endpoint unconfigured");
#endif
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
    Serial1.println("Send p for the color pattern or f to check for a dashboard frame");
}

void loop() {
    if (Serial1.available()) {
        const int command = Serial1.read();
        if (command == 'p') showPattern();
        if (command == 'f') checkFrame();
    }
    delay(20);
}
