#include <Arduino.h>
#include <Preferences.h>
#include <TFT_eSPI.h>
#include <WiFi.h>
#include <Wire.h>
#include <driver/rtc_io.h>
#include <esp_sleep.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <time.h>

#include "frame_client.h"
#include "power_policy.h"
#include "sht4x.h"

#if __has_include("wifi.local.h")
#include "wifi.local.h"
#endif

#if __has_include("frame.local.h")
#include "frame.local.h"
#endif

#ifndef VISTINK_UPDATE_INTERVAL_MINUTES
#define VISTINK_UPDATE_INTERVAL_MINUTES vistink::kDefaultUpdateMinutes
#endif

#ifndef VISTINK_QUIET_START_JST_MINUTES
#define VISTINK_QUIET_START_JST_MINUTES 0
#endif

#ifndef VISTINK_QUIET_END_JST_MINUTES
#define VISTINK_QUIET_END_JST_MINUTES 0
#endif

#ifndef VISTINK_CRITICAL_BATTERY_MV
#define VISTINK_CRITICAL_BATTERY_MV vistink::kCriticalBatteryMillivolts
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
constexpr gpio_num_t kMiddleButton = GPIO_NUM_4;
constexpr uint64_t kButtonWakeMask = 1ULL << kMiddleButton;
constexpr uint32_t kExpectedFlashSize = 32U * 1024U * 1024U;
constexpr uint32_t kExpectedPsramSize = 8U * 1024U * 1024U;
constexpr uint64_t kPanelDiagnosticTimeoutUs = 120ULL * 1000 * 1000;
constexpr uint32_t kPanelMinimumGapMs = 60000;
constexpr uint32_t kPanelMinimumUpdateMs = 5000;
constexpr char kStorageNamespace[] = "vistink";
constexpr char kFramePendingKey[] = "frame_pending";
constexpr char kFrameHashKey[] = "frame_sha256";
constexpr time_t kMinimumUtc = 1704067200;
constexpr uint32_t kWakeStateTag = 0x56495301;

struct RetainedWakeState {
    uint32_t tag;
    uint32_t panelUtc;
    uint8_t failures;
    bool panelInProgress;
};

RTC_NOINIT_ATTR RetainedWakeState wakeState;

struct Measurements {
    vistink::IndoorReading indoor{};
    bool hasIndoor = false;
    uint32_t millivolts = 0;
    vistink::BatteryEstimate battery{-1, false};
};

#if defined(VISTINK_FRAME_ORIGIN) && defined(VISTINK_FRAME_DEVICE_ID) && \
    defined(VISTINK_FRAME_DEVICE_TOKEN) && defined(VISTINK_FRAME_CA) && defined(VISTINK_NTP_SERVER)
const vistink::FrameEndpoint frameEndpoint{VISTINK_FRAME_ORIGIN, VISTINK_FRAME_DEVICE_ID,
                                           VISTINK_FRAME_DEVICE_TOKEN, VISTINK_FRAME_CA, VISTINK_NTP_SERVER};
#else
const vistink::FrameEndpoint frameEndpoint{"", "", "", "", ""};
#endif

bool patternAttempted = false;
bool panelRefreshed = false;
uint32_t lastPanelRefresh = 0;
bool operating = false;
uint32_t stayAwakeUntil = 0;
vistink::UpdateButton middleButton;
vistink::BatteryEstimate latestBattery{-1, false};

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

Measurements measure() {
    Measurements sample;
    sample.hasIndoor = readIndoor(sample.indoor);
    Wire.end();
    sample.millivolts = readBatteryMillivolts();
#if defined(VISTINK_BATTERY_CURVE)
    constexpr vistink::BatteryPoint batteryCurve[] = VISTINK_BATTERY_CURVE;
    sample.battery = vistink::estimateBattery(sample.millivolts, batteryCurve, VISTINK_CRITICAL_BATTERY_MV);
#else
    sample.battery = vistink::estimateBattery(sample.millivolts, vistink::kBatteryCurve,
                                              VISTINK_CRITICAL_BATTERY_MV);
#endif
    latestBattery = sample.battery;
    return sample;
}

bool wifiConfigured() {
#if defined(VISTINK_DIAGNOSTIC_WIFI_SSID) && defined(VISTINK_DIAGNOSTIC_WIFI_PASSWORD)
    return sizeof(VISTINK_DIAGNOSTIC_WIFI_SSID) > 1 && sizeof(VISTINK_DIAGNOSTIC_WIFI_PASSWORD) > 1;
#else
    return false;
#endif
}

bool connectWifi() {
#if defined(VISTINK_DIAGNOSTIC_WIFI_SSID) && defined(VISTINK_DIAGNOSTIC_WIFI_PASSWORD)
    if (!wifiConfigured()) {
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
    const time_t now = time(nullptr);
    const uint32_t nowUtc = now >= kMinimumUtc ? static_cast<uint32_t>(now) : 0;
    const bool withinWakeGap = panelRefreshed && millis() - lastPanelRefresh < kPanelMinimumGapMs;
    const bool withinRetainedGap = nowUtc && wakeState.panelUtc &&
        (nowUtc < wakeState.panelUtc || nowUtc - wakeState.panelUtc < kPanelMinimumGapMs / 1000);
    if (withinWakeGap || withinRetainedGap) {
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
    wakeState.panelInProgress = true;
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
    wakeState.panelInProgress = false;
    lastPanelRefresh = millis();
    panelRefreshed = true;
    const time_t finished = time(nullptr);
    if (finished >= kMinimumUtc) wakeState.panelUtc = static_cast<uint32_t>(finished);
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

bool checkFrame(const Measurements& sample) {
    if (!vistink::configured(frameEndpoint)) {
        Serial1.println("Frame endpoint unconfigured");
        return false;
    }
    if (!connectWifi()) return false;
    vistink::FrameDigest previous{};
    const auto* acknowledged = lastDrawnDigest(previous) ? &previous : nullptr;
    auto frame = vistink::downloadFrame(frameEndpoint, sample.hasIndoor ? &sample.indoor : nullptr,
                                        sample.millivolts, sample.battery.percent, acknowledged);
    WiFi.disconnect(true);

    using Download = vistink::FrameDownload::Status;
    if (frame.status == Download::unchanged) {
        Serial1.println("Frame unchanged (204)");
        return true;
    }
    if (frame.status != Download::downloaded) {
        Serial1.println("Frame download failed");
        return false;
    }
    const auto result = vistink::applyFrame(
        frame.bytes.get(), vistink::kFrameLength, frame.advertised, acknowledged, vistink::hashFrame,
        [](const uint8_t* payload, const vistink::FrameDigest& digest) {
            return drawPanel(payload, &digest);
        });
    using Result = vistink::FrameResult;
    switch (result) {
        case Result::drawn: Serial1.println("Frame drawn"); return true;
        case Result::unchanged: Serial1.println("Frame unchanged"); return true;
        case Result::invalid: Serial1.println("Frame integrity check failed"); return false;
        case Result::displayFailed: Serial1.println("Frame could not be applied"); return false;
    }
    return false;
}

uint16_t quietRemaining() {
    const time_t current = time(nullptr);
    if (current < kMinimumUtc) return 0;
    constexpr time_t jstOffsetSeconds = 9 * 60 * 60;
    constexpr time_t secondsPerDay = 24 * 60 * 60;
    const int minute = ((current % secondsPerDay) + jstOffsetSeconds) % secondsPerDay / 60;
    return vistink::quietMinutesRemaining(minute, VISTINK_QUIET_START_JST_MINUTES,
                                          VISTINK_QUIET_END_JST_MINUTES);
}

void sleepUntilNextCheck() {
    const uint16_t minutes = vistink::nextWakeMinutes(VISTINK_UPDATE_INTERVAL_MINUTES,
                                                      wakeState.failures, latestBattery, quietRemaining());
    // This code runs only outside configuration and maintenance work.
    WiFi.mode(WIFI_OFF);
    esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
    if (esp_sleep_enable_timer_wakeup(static_cast<uint64_t>(minutes) * 60000000ULL) != ESP_OK) {
        Serial1.println("Timer wake configuration failed");
        stayAwakeUntil = millis() + 5000;
        return;
    }
    // EXT1 senses a level. A switch held low at sleep would immediately wake us.
    if (!latestBattery.critical && digitalRead(kMiddleButton) == HIGH) {
        if (esp_sleep_enable_ext1_wakeup(kButtonWakeMask, ESP_EXT1_WAKEUP_ANY_LOW) != ESP_OK) {
            Serial1.println("Button wake configuration failed");
        }
    }
    Serial1.printf("Sleeping for up to %u minutes (failures %u)\n",
                   static_cast<unsigned>(minutes), static_cast<unsigned>(wakeState.failures));
    Serial1.flush();
    esp_deep_sleep_start();
}

void startMaintenance() {
    stayAwakeUntil = millis() + vistink::kMaintenanceSeconds * 1000UL;
    Serial1.println("Maintenance mode for up to 10 minutes. Send p for the color pattern or f to check a frame.");
}

void tryRefresh(const Measurements& sample) {
    if (operating && sample.battery.critical) {
        Serial1.println("Frame check deferred due to critical battery voltage");
        return;
    }
    const bool success = checkFrame(sample);
    if (operating) wakeState.failures = vistink::recordCheck(wakeState.failures, success);
}

void reportMeasurements(const Measurements& sample) {
    if (sample.hasIndoor) {
        Serial1.printf("SHT4x: %.1f C, %.0f %%\n", sample.indoor.temperatureC, sample.indoor.humidityPercent);
    } else {
        Serial1.println("SHT4x: unavailable");
    }
    if (sample.battery.percent >= 0) {
        Serial1.printf("Battery: %lu mV, estimated %d %%\n",
                       static_cast<unsigned long>(sample.millivolts), sample.battery.percent);
    } else {
        Serial1.println("Battery: unavailable");
    }
}
}  // namespace

void setup() {
    const auto wakeCause = esp_sleep_get_wakeup_cause();
    const auto resetReason = esp_reset_reason();
    if (wakeState.tag != kWakeStateTag || resetReason == ESP_RST_POWERON || resetReason == ESP_RST_BROWNOUT) {
        wakeState = {kWakeStateTag, 0, 0, false};
    }
    const bool interruptedPanel = wakeState.panelInProgress;
    wakeState.panelInProgress = false;
    const bool buttonWake = wakeCause == ESP_SLEEP_WAKEUP_EXT1 &&
                            (esp_sleep_get_ext1_wakeup_status() & kButtonWakeMask);
    rtc_gpio_deinit(kMiddleButton);
    pinMode(kMiddleButton, INPUT);
    if (buttonWake) middleButton.resumeWake(millis());

    const Measurements sample = measure();
    Serial1.begin(115200, SERIAL_8N1, kSerialRx, kSerialTx);
    Serial1.printf("Vistink v0.1.0 E1002 (reset %d, wake %d)\n", resetReason, wakeCause);
    Serial1.printf("Flash: %lu bytes; PSRAM: %lu bytes\n",
                  static_cast<unsigned long>(ESP.getFlashChipSize()),
                  static_cast<unsigned long>(ESP.getPsramSize()));
    reportMeasurements(sample);

    operating = wifiConfigured() && vistink::configured(frameEndpoint);
    if (!operating) {
        checkWifi();
        Serial1.println("USB diagnostics. Send p for the color pattern or f to check a frame.");
        return;
    }

    if (interruptedPanel) {
        Serial1.println("Previous panel operation was interrupted");
        wakeState.failures = vistink::recordCheck(wakeState.failures, false);
        sleepUntilNextCheck();
        return;
    }
    if (sample.battery.critical) {
        sleepUntilNextCheck();
        return;
    }

    if (buttonWake || digitalRead(kMiddleButton) == LOW) {
        const uint32_t started = millis();
        while (millis() - started < 2000) {
            const auto action = middleButton.sample(millis(), digitalRead(kMiddleButton) == LOW);
            if (action == vistink::ButtonAction::maintenance) {
                startMaintenance();
                return;
            }
            if (action == vistink::ButtonAction::refresh) {
                tryRefresh(sample);
                sleepUntilNextCheck();
                return;
            }
            delay(10);
        }
    }
    if (!quietRemaining()) tryRefresh(sample);
    sleepUntilNextCheck();
}

void loop() {
    const auto action = middleButton.sample(millis(), digitalRead(kMiddleButton) == LOW);
    if (action == vistink::ButtonAction::refresh) tryRefresh(measure());
    if (operating && action == vistink::ButtonAction::maintenance && !latestBattery.critical) startMaintenance();

    if (Serial1.available()) {
        const int command = Serial1.read();
        if (command == 'p' && (!operating || !measure().battery.critical)) showPattern();
        if (command == 'f') tryRefresh(measure());
    }
    if (operating && static_cast<int32_t>(millis() - stayAwakeUntil) >= 0) sleepUntilNextCheck();
    delay(20);
}
