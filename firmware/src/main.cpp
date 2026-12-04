#include <Arduino.h>
#include <GxEPD2_7C.h>
#include <Preferences.h>
#include <SPI.h>
#include <WiFi.h>
#include <Wire.h>
#include <driver/rtc_io.h>
#include <esp_sleep.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <esp32s3/spiram.h>
#include <sys/time.h>
#include <time.h>

#include "brand_bitmap.h"
#include "device_settings.h"
#include "firmware_version.h"
#include "frame_client.h"
#include "operation_timeouts.h"
#include "ota_client.h"
#include "ota_prompt_bitmap.h"
#include "power_policy.h"
#include "setup_portal.h"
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

namespace {
constexpr uint8_t kSerialRx = 44;
constexpr uint8_t kSerialTx = 43;
constexpr uint8_t kSda = 19;
constexpr uint8_t kScl = 20;
constexpr uint8_t kSht4xAddress = 0x44;
constexpr uint8_t kSht4xHighPrecision = 0xFD;
constexpr uint8_t kBatteryAdc = 1;
constexpr uint8_t kBatteryEnable = 21;
constexpr gpio_num_t kGreenButton = GPIO_NUM_3;
constexpr gpio_num_t kCenterButton = GPIO_NUM_4;
constexpr gpio_num_t kLeftButton = GPIO_NUM_5;
constexpr uint64_t kGreenWakeBit = 1ULL << kGreenButton;
constexpr uint64_t kCenterWakeBit = 1ULL << kCenterButton;
constexpr uint32_t kMaxWakeGestureMs = 4000;
constexpr uint32_t kExpectedFlashSize = 32U * 1024U * 1024U;
constexpr uint32_t kExpectedPsramSize = 8U * 1024U * 1024U;
constexpr uint32_t kPanelMinimumGapMs = 60000;
constexpr uint32_t kPanelMinimumBusyUs = 5U * 1000U * 1000U;
constexpr uint8_t kPanelBusy = 13;
constexpr int kPanelPageRows = 40;
constexpr char kFramePendingKey[] = "frame_pending";
constexpr char kFrameHashKey[] = "frame_sha256";
constexpr char kPageStateKey[] = "page_state";
constexpr char kOtaPromptKey[] = "ota_prompt";
constexpr char kBootBrandKey[] = "boot_brand";
constexpr time_t kMinimumUtc = 1704067200;
constexpr uint32_t kWakeStateTag = 0x56495303;

struct RetainedWakeState {
    uint32_t tag;
    uint32_t panelUtc;
    uint8_t failures;
    bool panelInProgress;
    bool resumePageCheck;  // Keep the setup restore flag's RTC offset for OTA compatibility.
    int64_t timerDeadlineUs;
};

RTC_NOINIT_ATTR RetainedWakeState wakeState;

struct Measurements {
    vistink::IndoorReading indoor{};
    bool hasIndoor = false;
    uint32_t millivolts = 0;
    vistink::BatteryEstimate battery{-1, false};
};

size_t physicalPsramSize() {
    // ESP.getPsramSize() reports bytes tracked by the heap allocator.
    return esp_spiram_is_initialized() ? esp_spiram_get_size() : 0;
}

bool hasExpectedMemory() {
    return ESP.getFlashChipSize() == kExpectedFlashSize && physicalPsramSize() == kExpectedPsramSize;
}

#if defined(VISTINK_FRAME_ORIGIN) && defined(VISTINK_FRAME_DEVICE_ID) && \
    defined(VISTINK_FRAME_DEVICE_TOKEN) && defined(VISTINK_FRAME_CA) && defined(VISTINK_NTP_SERVER)
constexpr vistink::FrameEndpoint seedEndpoint{VISTINK_FRAME_ORIGIN, VISTINK_FRAME_DEVICE_ID,
                                               VISTINK_FRAME_DEVICE_TOKEN, VISTINK_FRAME_CA, VISTINK_NTP_SERVER};
#else
constexpr vistink::FrameEndpoint seedEndpoint{"", "", "", "", "time.cloudflare.com"};
#endif

vistink::DeviceSettings deviceSettings;
vistink::SettingsLoad settingsLoad = vistink::SettingsLoad::absent;
bool patternAttempted = false;
bool panelRefreshed = false;
uint32_t lastPanelRefresh = 0;
bool operating = false;
bool bootBrandPending = false;
uint32_t bootBrandNotBefore = 0;
uint32_t stayAwakeUntil = 0;
uint32_t retrySleepAt = 0;
vistink::UserButtons buttons;
vistink::PageState pageState;
vistink::PageInput pageInput;
vistink::BatteryEstimate latestBattery{-1, false};

uint8_t readButtons() {
    using Keys = vistink::UserButtons;
    return (digitalRead(kGreenButton) == LOW ? Keys::green : Keys::none) |
           (digitalRead(kCenterButton) == LOW ? Keys::center : Keys::none) |
           (digitalRead(kLeftButton) == LOW ? Keys::left : Keys::none);
}

vistink::FrameEndpoint frameEndpoint() {
    if (settingsLoad == vistink::SettingsLoad::loaded) {
        return {deviceSettings.origin, deviceSettings.deviceId, deviceSettings.token, deviceSettings.ca,
                seedEndpoint.ntpServer};
    }
    if (settingsLoad == vistink::SettingsLoad::absent) return seedEndpoint;
    return {"", "", "", "", seedEndpoint.ntpServer};
}

void loadRuntimeSettings() {
    settingsLoad = vistink::loadDeviceSettings(deviceSettings);
    if (settingsLoad != vistink::SettingsLoad::loaded) {
        deviceSettings.revision = 0;
        deviceSettings.wifiCount = 0;
        deviceSettings.updateMinutes = VISTINK_UPDATE_INTERVAL_MINUTES;
        deviceSettings.quietStart = VISTINK_QUIET_START_JST_MINUTES;
        deviceSettings.quietEnd = VISTINK_QUIET_END_JST_MINUTES;
    }
#if defined(VISTINK_DIAGNOSTIC_WIFI_SSID) && defined(VISTINK_DIAGNOSTIC_WIFI_PASSWORD)
    if (settingsLoad == vistink::SettingsLoad::absent) {
        auto& seed = deviceSettings.wifi[0];
        constexpr char ssid[] = VISTINK_DIAGNOSTIC_WIFI_SSID;
        constexpr char password[] = VISTINK_DIAGNOSTIC_WIFI_PASSWORD;
        if (vistink::copySettingsText(seed.ssid, ssid, sizeof(ssid) - 1) &&
            vistink::copySettingsText(seed.password, password, sizeof(password) - 1) &&
            vistink::validWifiProfile(seed)) deviceSettings.wifiCount = 1;
    }
#endif
    operating = deviceSettings.wifiCount && vistink::configured(frameEndpoint());
}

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

bool connectWifi() {
    if (!deviceSettings.wifiCount) {
        Serial1.println("Wi-Fi: unconfigured");
        return false;
    }
    const uint32_t start = millis();
    constexpr uint32_t totalMs = vistink::kWifiTimeoutMs;
    WiFi.persistent(false);
    if (!WiFi.mode(WIFI_STA)) return false;
    WiFi.setAutoReconnect(false);
    WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);
    const uint8_t preferred = vistink::readPreferredWifi(deviceSettings);
    for (uint8_t attempt = 0; attempt < deviceSettings.wifiCount; ++attempt) {
        const uint32_t elapsed = millis() - start;
        if (elapsed >= totalMs) break;
        const auto remaining = totalMs - elapsed;
        const auto remainingProfiles = deviceSettings.wifiCount - attempt;
        const uint32_t budget = attempt == 0 && preferred < deviceSettings.wifiCount && remainingProfiles > 1
                                ? remaining / 2 : remaining / remainingProfiles;
        const uint8_t index = vistink::wifiProfileIndex(deviceSettings.wifiCount, preferred, attempt);
        const auto& profile = deviceSettings.wifi[index];
        const uint32_t trying = millis();
        WiFi.begin(profile.ssid, profile.password);
        while (millis() - trying < budget && millis() - start < totalMs) {
            if (WiFi.status() == WL_CONNECTED) {
                wifi_ap_record_t accessPoint{};
                if (esp_wifi_sta_get_ap_info(&accessPoint) == ESP_OK &&
                    std::strncmp(reinterpret_cast<const char*>(accessPoint.ssid), profile.ssid,
                                 sizeof(accessPoint.ssid)) == 0) {
                    if (accessPoint.authmode == WIFI_AUTH_WPA2_PSK &&
                        accessPoint.pairwise_cipher == WIFI_CIPHER_TYPE_CCMP) {
                        vistink::rememberPreferredWifi(deviceSettings, index);
                        return true;
                    }
                    break;
                }
            }
            delay(50);
        }
        WiFi.disconnect(false, false);
    }
    Serial1.println("Wi-Fi: no compatible profile connected");
    WiFi.disconnect(true);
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

void loadPageState() {
    Preferences preferences;
    if (!preferences.begin(vistink::kSettingsNamespace, true)) return;
    vistink::PageState saved{};
    const size_t size = preferences.getBytesLength(kPageStateKey);
    if (size == sizeof(saved) &&
        preferences.getBytes(kPageStateKey, &saved, sizeof(saved)) == sizeof(saved) && saved.valid()) {
        pageState = saved;
    } else if (size == sizeof(vistink::LegacyPageState)) {
        vistink::LegacyPageState legacy{};
        if (preferences.getBytes(kPageStateKey, &legacy, sizeof(legacy)) == sizeof(legacy)) {
            vistink::migratePageState(legacy, pageState);
        }
    }
    // A legacy image may have drawn home since the page record was saved.
    const bool pending = preferences.getBool(kFramePendingKey, true);
    vistink::FrameDigest legacy{};
    const bool legacyHome = !pending && preferences.getBytesLength(kFrameHashKey) == legacy.size() &&
                            preferences.getBytes(kFrameHashKey, legacy.data(), legacy.size()) == legacy.size();
    pageState.restoreDisplay(pending, legacyHome ? &legacy : nullptr);
}

bool savePageState(Preferences& preferences, const vistink::PageState& state) {
    if (std::memcmp(&state, &pageState, sizeof(state)) == 0) return true;
    if (!preferences.begin(vistink::kSettingsNamespace, false) ||
        preferences.putBytes(kPageStateKey, &state, sizeof(state)) != sizeof(state)) return false;
    pageState = state;
    return true;
}

bool saveResponseMetadata(const vistink::FramePageResponse& page) {
    Preferences preferences;
    auto updated = pageState;
    updated.displayed = page.position();
    updated.accept(page);
    return savePageState(preferences, updated);
}

struct PanelBusyCycle {
    volatile uint32_t startedAt = 0;
    volatile bool low = false;
    volatile bool completed = false;
};

void IRAM_ATTR recordPanelBusy(void* data) {
    auto& cycle = *static_cast<PanelBusyCycle*>(data);
    const uint32_t now = micros();
    if (digitalRead(kPanelBusy) == LOW) {
        cycle.startedAt = now;
        cycle.low = true;
    } else if (cycle.low) {
        const uint32_t duration = now - cycle.startedAt;
        if (duration >= kPanelMinimumBusyUs && duration < vistink::kPanelBusyTimeoutUs) cycle.completed = true;
        cycle.low = false;
    }
}

class E1002Panel : public GxEPD2_730c_GDEP073E01 {
public:
    E1002Panel() : GxEPD2_730c_GDEP073E01(10, 11, 12, kPanelBusy) {
        _busy_timeout = vistink::kPanelBusyTimeoutUs;
    }

    using GxEPD2_730c_GDEP073E01::refresh;

    void refresh(bool partial) override {
        refreshed = false;
        // The first page powers up the display. Observe only the refresh command.
        if (!_power_is_on || digitalRead(kPanelBusy) != HIGH) return;
        PanelBusyCycle cycle;
        attachInterruptArg(kPanelBusy, recordPanelBusy, &cycle, CHANGE);
        GxEPD2_730c_GDEP073E01::refresh(partial);
        detachInterrupt(kPanelBusy);
        refreshed = cycle.completed && !cycle.low && digitalRead(kPanelBusy) == HIGH;
    }

    bool refreshed = false;
};

using PanelScreen = GxEPD2_7C<E1002Panel, kPanelPageRows>;
static_assert(E1002Panel::WIDTH == vistink::kFrameWidth && E1002Panel::HEIGHT == vistink::kFrameHeight,
              "The panel dimensions must match the frame protocol");

constexpr uint16_t kDisplayColors[] = {
    GxEPD_WHITE, GxEPD_BLACK, GxEPD_RED, GxEPD_YELLOW, GxEPD_BLUE, GxEPD_GREEN
};

void drawColorPattern(PanelScreen& screen, int firstRow) {
    for (int i = 0; i < 6; ++i) {
        const int left = screen.width() * i / 6;
        const int right = screen.width() * (i + 1) / 6;
        screen.fillRect(left, firstRow, right - left, kPanelPageRows, kDisplayColors[i]);
    }
    screen.fillRect(0, 0, 10, 10, GxEPD_BLACK);
    screen.fillRect(790, 470, 10, 10, GxEPD_WHITE);
}

void drawFramePixels(PanelScreen& screen, const uint8_t* payload, int firstRow) {
    const auto colorAt = [payload](size_t offset) {
        const uint8_t packed = payload[offset / 2];
        return offset % 2 == 0 ? packed >> 4 : packed & 0x0f;
    };
    for (int y = firstRow; y < std::min(firstRow + kPanelPageRows, vistink::kFrameHeight); ++y) {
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

constexpr int brandHeight(int width) {
    return (width * vistink::kBrandHeight + vistink::kBrandWidth / 2) / vistink::kBrandWidth;
}

void drawBrandLogo(PanelScreen& screen, int left, int top, int width, int firstRow) {
    const int height = brandHeight(width);
    for (int y = std::max(top, firstRow); y < std::min(top + height, firstRow + kPanelPageRows); ++y) {
        const int row = (y - top) * vistink::kBrandHeight / height;
        int x = 0;
        for (uint16_t i = vistink::kBrandRowOffsets[row]; i < vistink::kBrandRowOffsets[row + 1]; ++i) {
            const auto span = vistink::kBrandSpans[i];
            const int color = span & 7;
            const int next = x + (span >> 3);
            const int start = x * width / vistink::kBrandWidth;
            const int end = next * width / vistink::kBrandWidth;
            if (color != 0 && end > start) screen.drawFastHLine(left + start, y, end - start, kDisplayColors[color]);
            x = next;
        }
    }
}

void drawBootPrompt(PanelScreen& screen, int firstRow) {
    constexpr int width = 640;
    drawBrandLogo(screen, (screen.width() - width) / 2, (screen.height() - brandHeight(width)) / 2, width, firstRow);
    const char* instruction = settingsLoad == vistink::SettingsLoad::loaded
        ? "Hold LEFT + CENTER to set up Wi-Fi"
        : "Connect USB to register this device";
    screen.setTextColor(GxEPD_BLACK);
    screen.setTextSize(2);
    screen.setTextWrap(false);
    screen.setCursor((screen.width() - 12 * static_cast<int>(strlen(instruction))) / 2, 380);
    screen.print(instruction);
}

struct SetupPrompt {
    const char* ssid;
    const char* password;
};

void drawSetupPrompt(PanelScreen& screen, const SetupPrompt& prompt, int firstRow) {
    drawBrandLogo(screen, 48, 24, 240, firstRow);
    screen.setTextColor(GxEPD_BLACK);
    screen.setTextWrap(false);
    const auto line = [&](const char* text, int y, uint8_t size) {
        screen.setCursor(48, y);
        screen.setTextSize(size);
        screen.print(text);
    };
    screen.setCursor(316, 43);
    screen.setTextSize(4);
    screen.print("Wi-Fi Setup");
    screen.drawFastHLine(48, 101, 704, GxEPD_BLACK);
    line("1. Join this Wi-Fi network", 133, 2);
    line(prompt.ssid, 161, 4);
    line("2. Enter this temporary password", 228, 2);
    line(prompt.password, 256, 4);
    line("3. Open this address in your browser", 319, 2);
    line(vistink::kSetupMdnsOrigin, 347, 4);
    line(vistink::kSetupOrigin, 398, 2);
    line("Available for 5 minutes", 439, 2);
}

void drawOtaPrompt(PanelScreen& screen, int firstRow) {
    constexpr int width = 288;
    drawBrandLogo(screen, (screen.width() - width) / 2, 66, width, firstRow);
    const auto centered = [&](const uint8_t* pixels, int width, int height, int y) {
        screen.drawBitmap((screen.width() - width) / 2, y, pixels, width, height, GxEPD_BLACK);
    };
    centered(vistink::kOtaTitleBitmap, vistink::kOtaTitleWidth, vistink::kOtaTitleHeight, 172);
    centered(vistink::kOtaWarningBitmap, vistink::kOtaWarningWidth, vistink::kOtaWarningHeight, 243);
}

uint32_t panelCooldownMs() {
    const time_t now = time(nullptr);
    const uint32_t nowUtc = now >= kMinimumUtc ? static_cast<uint32_t>(now) : 0;
    const uint32_t localElapsed = panelRefreshed ? millis() - lastPanelRefresh : kPanelMinimumGapMs;
    uint32_t retainedElapsed = kPanelMinimumGapMs;
    if (nowUtc && wakeState.panelUtc) {
        const uint32_t seconds = nowUtc >= wakeState.panelUtc ? nowUtc - wakeState.panelUtc : 0;
        if (seconds < kPanelMinimumGapMs / 1000) retainedElapsed = seconds * 1000;
    }
    return kPanelMinimumGapMs - std::min({localElapsed, retainedElapsed, kPanelMinimumGapMs});
}

enum class PanelImage { pattern, dashboard, boot, setup, ota };

vistink::ButtonAction sampleButtons();

void queueBusyPageInput(const void* context) {
    const auto& page = *static_cast<const vistink::FramePageResponse*>(context);
    pageInput.select(sampleButtons(), page.position(), page.legacy ? pageState.order : page.order, millis(),
                     page.id == vistink::PageId::weather ? page.partCount : pageState.weatherPartCount);
    delay(10);
}

bool drawPanel(PanelImage image, const uint8_t* payload = nullptr,
               const vistink::FrameDigest* digest = nullptr, const SetupPrompt* setup = nullptr,
               const vistink::FramePageResponse* page = nullptr) {
    if (panelCooldownMs()) {
        Serial1.println("Panel update skipped: wait 60 seconds");
        return false;
    }
    if (!hasExpectedMemory()) {
        Serial1.println("Panel update skipped: unexpected flash or PSRAM size");
        return false;
    }
    esp_timer_create_args_t timeoutArgs{};
    timeoutArgs.callback = [](void*) { esp_restart(); };
    timeoutArgs.name = "panel_diag";
    esp_timer_handle_t timeout;
    if (esp_timer_create(&timeoutArgs, &timeout) != ESP_OK) return false;

    Preferences preferences;
    if (!preferences.begin(vistink::kSettingsNamespace, false) ||
        preferences.putBool(kFramePendingKey, true) != 1) {
        esp_timer_delete(timeout);
        return false;
    }
    pageState.displayed = vistink::PageId::none;
    // Rollback firmware can only acknowledge a home hash. A later valid old
    // home draw will recreate this key before it clears frame_pending.
    if ((preferences.isKey(kFrameHashKey) && !preferences.remove(kFrameHashKey)) ||
        (image == PanelImage::ota && preferences.putBool(kOtaPromptKey, true) != 1) ||
        esp_timer_start_once(timeout, vistink::kPanelWatchdogTimeoutUs) != ESP_OK) {
        esp_timer_delete(timeout);
        return false;
    }
    wakeState.panelInProgress = true;
    const uint32_t start = millis();
    static SPIClass spi(HSPI);
    static PanelScreen screen{E1002Panel()};
    spi.begin(7, -1, 9, -1);
    screen.epd2.selectSPI(spi, SPISettings(2000000, MSBFIRST, SPI_MODE0));
    screen.init(0);
    if (page) screen.epd2.setBusyCallback(queueBusyPageInput, page);
    screen.epd2.refreshed = false;
    screen.firstPage();
    int firstRow = 0;
    do {
        switch (image) {
            case PanelImage::pattern: drawColorPattern(screen, firstRow); break;
            case PanelImage::dashboard: drawFramePixels(screen, payload, firstRow); break;
            case PanelImage::boot: drawBootPrompt(screen, firstRow); break;
            case PanelImage::setup: drawSetupPrompt(screen, *setup, firstRow); break;
            case PanelImage::ota: drawOtaPrompt(screen, firstRow); break;
        }
        firstRow += kPanelPageRows;
    } while (screen.nextPage());
    const bool panelIdle = digitalRead(kPanelBusy) == HIGH;
    if (panelIdle) screen.hibernate();
    screen.end();
    screen.epd2.setBusyCallback(nullptr);
    esp_timer_stop(timeout);
    esp_timer_delete(timeout);
    wakeState.panelInProgress = false;
    lastPanelRefresh = millis();
    panelRefreshed = true;
    const time_t finished = time(nullptr);
    if (finished >= kMinimumUtc) wakeState.panelUtc = static_cast<uint32_t>(finished);
    if (!screen.epd2.refreshed) {
        Serial1.println("Panel update returned before the expected BUSY cycle");
        return false;
    }
    if (!panelIdle) {
        Serial1.println("Panel stayed BUSY after power-off");
        return false;
    }
    Serial1.printf("Panel update returned in %lu ms\n",
                   static_cast<unsigned long>(lastPanelRefresh - start));

    if (image == PanelImage::boot) return preferences.putBool(kBootBrandKey, true) == 1;
    if (!digest || !page) return true;
    auto drawn = pageState;
    drawn.displayed = page->position();
    drawn.digest = *digest;
    drawn.accept(*page);
    if (preferences.putBytes(kPageStateKey, &drawn, sizeof(drawn)) != sizeof(drawn) ||
        (preferences.isKey(kOtaPromptKey) && !preferences.remove(kOtaPromptKey)) ||
        preferences.putBool(kFramePendingKey, false) != 1) return false;
    pageState = drawn;
    return true;
}

void showPattern() {
    if (patternAttempted) {
        Serial1.println("Pattern already requested in this boot");
        return;
    }
    patternAttempted = drawPanel(PanelImage::pattern);
}

bool checkFrame(const Measurements& sample, bool scheduled) {
    const auto endpoint = frameEndpoint();
    if (!vistink::configured(endpoint)) {
        Serial1.println("Frame endpoint unconfigured");
        return false;
    }
    if (!connectWifi()) return false;
    vistink::FramePageRequest request{};
    request.selected = pageState.selected;
    request.applied = pageState.applied;
    request.scheduled = scheduled;
    const auto download = [&]() {
        const auto* acknowledged = pageState.acknowledged(request.selected);
        request.acknowledged = acknowledged ? pageState.displayed : vistink::PagePosition{};
        return vistink::downloadFrame(endpoint, sample.hasIndoor ? &sample.indoor : nullptr,
                                     sample.millivolts, sample.battery.percent, request, acknowledged);
    };
    using Download = vistink::FrameDownload::Status;
    auto frame = download();
    if (frame.status == Download::unsupportedPage) {
        // A rollback can restore a server that does not accept the weather page.
        request.selected = vistink::PageId::home;
        frame = download();
    }
    WiFi.disconnect(true);

    if (frame.status == Download::unchanged) {
        if (!saveResponseMetadata(frame.page)) return false;
        Serial1.println("Frame unchanged (204)");
        return true;
    }
    if (frame.status != Download::downloaded) {
        Serial1.println("Frame download failed");
        return false;
    }
    const auto result = vistink::applyFrame(
        frame.bytes.get(), vistink::kFrameLength, frame.advertised, pageState.acknowledged(frame.page.position()),
        vistink::hashFrame, [&frame](const uint8_t* payload, const vistink::FrameDigest& digest) {
            return drawPanel(PanelImage::dashboard, payload, &digest, nullptr, &frame.page);
        });
    using Result = vistink::FrameResult;
    switch (result) {
        case Result::drawn: Serial1.println("Frame drawn"); return true;
        case Result::unchanged:
            if (!saveResponseMetadata(frame.page)) return false;
            Serial1.println("Frame unchanged");
            return true;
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
    return vistink::quietMinutesRemaining(minute, deviceSettings.quietStart, deviceSettings.quietEnd);
}

int64_t wallClockUs() {
    timeval now{};
    if (gettimeofday(&now, nullptr) != 0) return 0;
    return static_cast<int64_t>(now.tv_sec) * 1000000 + now.tv_usec;
}

void sleepFor(uint64_t microseconds) {
    // This code runs only outside configuration and maintenance work.
    WiFi.mode(WIFI_OFF);
    esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
    if (esp_sleep_enable_timer_wakeup(microseconds) != ESP_OK) {
        Serial1.println("Timer wake configuration failed");
        retrySleepAt = millis() + 5000;
        return;
    }
    Serial1.flush();
    uint64_t wakeMask = 0;
    if (!latestBattery.critical) {
        // EXT1 is level-triggered. Keep each switch armed only while it is released.
        if (digitalRead(kGreenButton) == HIGH) wakeMask |= kGreenWakeBit;
        if (digitalRead(kCenterButton) == HIGH) wakeMask |= kCenterWakeBit;
    }
    if (wakeMask && esp_sleep_enable_ext1_wakeup(wakeMask, ESP_EXT1_WAKEUP_ANY_LOW) != ESP_OK) {
        Serial1.println("Button wake configuration failed");
        Serial1.flush();
    }
    const int64_t now = wallClockUs();
    wakeState.timerDeadlineUs = now > 0 ? now + static_cast<int64_t>(microseconds) : 0;
    esp_deep_sleep_start();
}

void sleepUntilNextCheck() {
    const uint16_t minutes = vistink::nextWakeMinutes(deviceSettings.updateMinutes,
                                                      wakeState.failures, latestBattery, quietRemaining());
    Serial1.printf("Sleeping for up to %u minutes (failures %u, free heap %lu, free PSRAM %lu bytes)\n",
                   static_cast<unsigned>(minutes), static_cast<unsigned>(wakeState.failures),
                   static_cast<unsigned long>(ESP.getFreeHeap()),
                   static_cast<unsigned long>(ESP.getFreePsram()));
    sleepFor(static_cast<uint64_t>(minutes) * 60000000ULL);
}

void startMaintenance() {
    stayAwakeUntil = millis() + vistink::kMaintenanceSeconds * 1000UL;
    Serial1.println("Maintenance mode for 10 minutes.");
    Serial1.println("Send p for the color pattern or f to check a frame.");
    Serial1.println("Hold the green button to check a signed firmware update.");
}

bool inMaintenance() {
    return stayAwakeUntil && static_cast<int32_t>(stayAwakeUntil - millis()) > 0;
}

vistink::ButtonAction sampleButtons() {
    return buttons.sample(millis(), readButtons(), inMaintenance());
}

bool otaPower(bool fresh) {
    constexpr uint32_t kMinOtaMillivolts = 3700;
    static uint32_t measuredAt = 0;
    static bool enough = false;
    if (fresh || millis() - measuredAt >= 1000) {
        const uint32_t millivolts = readBatteryMillivolts();
        enough = millivolts >= kMinOtaMillivolts && millivolts <= 4500;
        measuredAt = millis();
    }
    return enough;
}

void tryRefresh(const Measurements& sample, bool scheduled = false) {
    if (operating && sample.battery.critical) {
        Serial1.println("Frame check deferred due to critical battery voltage");
        return;
    }
    const bool success = checkFrame(sample, scheduled);
    if (operating) wakeState.failures = vistink::recordCheck(wakeState.failures, success);
}

bool pageInputPending() {
    return pageInput.target() != vistink::PageId::none || buttons.pending();
}

bool sleepRetryReady() {
    return !retrySleepAt || static_cast<int32_t>(millis() - retrySleepAt) >= 0;
}

void finishPageCheck() {
    if (!pageInputPending()) sleepUntilNextCheck();
}

void servicePageInput() {
    if (buttons.pending() || !pageInput.ready(millis())) return;
    if (operating && latestBattery.critical) {
        pageInput.clear();
        return;
    }
    const uint32_t wait = panelCooldownMs();
    if (wait && (!operating || inMaintenance() || !sleepRetryReady())) return;

    auto selected = pageState;
    selected.selected = pageInput.target();
    Preferences preferences;
    if (!savePageState(preferences, selected)) {
        Serial1.println("Page selection could not be saved");
        pageInput.clear();
        if (operating) wakeState.failures = vistink::recordCheck(wakeState.failures, false);
        return;
    }
    preferences.end();

    if (wait) {
        wakeState.resumePageCheck = true;
        sleepFor(static_cast<uint64_t>(wait) * 1000ULL);
        return;
    }

    pageInput.clear();
    wakeState.resumePageCheck = false;
    tryRefresh(measure());
}

bool otaPromptPending() {
    Preferences preferences;
    return preferences.begin(vistink::kSettingsNamespace, true) && preferences.getBool(kOtaPromptKey, false);
}

void restoreOtaDashboard(const Measurements& sample) {
    if (!sample.battery.critical) {
        if (const uint32_t wait = panelCooldownMs()) {
            sleepFor(static_cast<uint64_t>(wait) * 1000ULL);
            return;
        }
        tryRefresh(sample);
    }
    finishPageCheck();
}

void tryOta() {
    if (!inMaintenance() || settingsLoad != vistink::SettingsLoad::loaded || !operating) return;
    if (!VISTINK_OTA_PUBLIC_KEY[0]) {
        Serial1.println("OTA signing key is not configured");
        return;
    }
    if (!otaPower(true)) {
        Serial1.println("OTA deferred due to supply voltage");
        return;
    }
    if (!connectWifi()) return;
    const bool installed = vistink::performOta(frameEndpoint(), otaPower, []() {
        if (!otaPower(true) || !drawPanel(PanelImage::ota)) return false;
        Serial1.println("OTA update screen displayed");
        return true;
    });
    WiFi.mode(WIFI_OFF);
    if (installed) {
        Serial1.flush();
        esp_restart();
    }
    if (otaPromptPending()) restoreOtaDashboard(measure());
}

void configureDevice() {
    if (settingsLoad != vistink::SettingsLoad::loaded) {
        Serial1.println("Device registration required before Wi-Fi setup");
        return;
    }
    if (measure().battery.critical) {
        Serial1.println("Setup deferred due to critical battery voltage");
        return;
    }
    const auto result = vistink::runSetupPortal(deviceSettings,
        [](const char* ssid, const char* password) {
            const SetupPrompt prompt{ssid, password};
            return drawPanel(PanelImage::setup, nullptr, nullptr, &prompt);
        },
        []() {
            return sampleButtons() == vistink::ButtonAction::wifiSetup;
        });
    if (result == vistink::SetupResult::unavailable) {
        Serial1.println("Setup could not start");
        return;
    }
    Serial1.println(result == vistink::SetupResult::saved ? "Settings saved" : "Setup closed");
    loadRuntimeSettings();
    stayAwakeUntil = 0;
    if (!operating) return;
    if (result == vistink::SetupResult::saved) wakeState.failures = 0;

    const uint32_t sincePrompt = millis() - lastPanelRefresh;
    if (sincePrompt < kPanelMinimumGapMs) {
        wakeState.resumePageCheck = true;
        if (pageInputPending()) return;
        sleepFor(static_cast<uint64_t>(kPanelMinimumGapMs - sincePrompt) * 1000ULL);
        return;
    }
    tryRefresh(measure());
    finishPageCheck();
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

void serviceBootBrand() {
    if (!bootBrandPending || static_cast<int32_t>(millis() - bootBrandNotBefore) < 0) return;
    // Other setup, maintenance and display commands take precedence over the welcome screen.
    bootBrandPending = false;
    if (panelRefreshed || operating || inMaintenance() || pageInputPending() || latestBattery.critical ||
        settingsLoad == vistink::SettingsLoad::unavailable || otaPromptPending()) return;

    Preferences preferences;
    if (preferences.begin(vistink::kSettingsNamespace, true)) {
        const bool shown = preferences.getBool(kBootBrandKey, false);
        preferences.end();
        if (shown) return;
    }
    drawPanel(PanelImage::boot);
}
}  // namespace

void setup() {
    const auto wakeCause = esp_sleep_get_wakeup_cause();
    const auto resetReason = esp_reset_reason();
    if (wakeState.tag != kWakeStateTag || resetReason == ESP_RST_POWERON || resetReason == ESP_RST_BROWNOUT) {
        wakeState = {kWakeStateTag, 0, 0, false, false, 0};
    }
    const bool interruptedPanel = wakeState.panelInProgress;
    wakeState.panelInProgress = false;
    const uint64_t wakeStatus = wakeCause == ESP_SLEEP_WAKEUP_EXT1 ? esp_sleep_get_ext1_wakeup_status() : 0;
    using Keys = vistink::UserButtons;
    const uint8_t wakeKeys = (wakeStatus & kGreenWakeBit ? Keys::green : Keys::none) |
                             (wakeStatus & kCenterWakeBit ? Keys::center : Keys::none);
    rtc_gpio_deinit(kGreenButton);
    rtc_gpio_deinit(kCenterButton);
    pinMode(kGreenButton, INPUT);
    pinMode(kCenterButton, INPUT);
    pinMode(kLeftButton, INPUT);
    const uint8_t startupKeys = readButtons();
    const uint32_t started = millis();
    if (wakeKeys) buttons.resumeWake(started, wakeKeys);
    buttons.sample(started, startupKeys);

    const Measurements sample = measure();
    Serial1.begin(115200, SERIAL_8N1, kSerialRx, kSerialTx);
    Serial1.printf("Vistink v" VISTINK_FW_VERSION " E1002 (reset %d, wake %d)\n", resetReason, wakeCause);
    Serial1.printf("Flash: %lu bytes; PSRAM: %lu bytes\n",
                  static_cast<unsigned long>(ESP.getFlashChipSize()),
                  static_cast<unsigned long>(physicalPsramSize()));
    reportMeasurements(sample);

    loadRuntimeSettings();
    loadPageState();
    const bool healthy = operating && hasExpectedMemory();
    if (!vistink::confirmRunningOta(healthy)) {
        Serial1.println("Application state could not be confirmed. Use the USB recovery procedure.");
        operating = false;
        return;
    }
    if (!operating) {
        checkWifi();
        if (settingsLoad == vistink::SettingsLoad::absent) Serial1.println("Device registration required");
        Serial1.println("USB diagnostics. Hold the center button to enter maintenance.");
        Serial1.println("Send p for the color pattern or f to check a frame.");
        const bool coldStart = wakeCause == ESP_SLEEP_WAKEUP_UNDEFINED && resetReason != ESP_RST_DEEPSLEEP;
        const bool needsSetup = settingsLoad != vistink::SettingsLoad::unavailable && deviceSettings.wifiCount == 0;
        bootBrandPending = vistink::shouldScheduleBootBrand(coldStart, needsSetup, interruptedPanel, sample.battery.critical);
        bootBrandNotBefore = millis() + vistink::kBootBrandGraceMs;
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
    if (otaPromptPending()) {
        restoreOtaDashboard(sample);
        return;
    }

    using Action = vistink::ButtonAction;
    bool scheduled = wakeCause == ESP_SLEEP_WAKEUP_TIMER;
    if (wakeKeys || (startupKeys & (Keys::green | Keys::center))) {
        auto action = Action::none;
        do {
            action = sampleButtons();
            if (action != Action::none || !buttons.pending()) break;
            delay(10);
        } while (millis() - started < kMaxWakeGestureMs);

        if (action == Action::maintenance) {
            startMaintenance();
            return;
        }
        if (action == Action::wifiSetup) configureDevice();
        if (pageInput.select(action, pageState, millis()) || pageInputPending()) return;
        if (wakeKeys) {
            // A button wake without a refresh request leaves the previous timer in effect.
            const int64_t remaining = vistink::remainingTimerSleep(wallClockUs(), wakeState.timerDeadlineUs);
            if (remaining != 0) {
                if (remaining > 0) sleepFor(static_cast<uint64_t>(remaining));
                else sleepUntilNextCheck();
                return;
            }
            scheduled = true;
        }
    }
    if (wakeState.resumePageCheck) {
        pageInput.select(Action::refresh, pageState, millis());
        return;
    }
    if (!quietRemaining()) tryRefresh(sample, scheduled);
    finishPageCheck();
}

void loop() {
    using Action = vistink::ButtonAction;
    const auto action = sampleButtons();
    switch (action) {
        case Action::none:
            break;
        case Action::refresh:
        case Action::previous:
        case Action::next:
        case Action::home:
            pageInput.select(action, pageState, millis());
            break;
        case Action::maintenance:
            if (!latestBattery.critical && !inMaintenance()) startMaintenance();
            break;
        case Action::wifiSetup: configureDevice(); break;
        case Action::ota: tryOta(); break;
    }

    if (Serial1.available()) {
        const int command = Serial1.read();
        if (command == 'p' && (!operating || !measure().battery.critical)) showPattern();
        if (command == 'f') pageInput.select(Action::refresh, pageState, millis());
        if (command == 'u') tryOta();
        if (command == 'c' && (!operating || inMaintenance()) && vistink::provisionDeviceOverUsb()) {
            loadRuntimeSettings();
            // The installer can complete USB registration before taking control of the display.
            if (bootBrandPending) bootBrandNotBefore = millis() + vistink::kBootBrandGraceMs;
        }
    }
    servicePageInput();
    serviceBootBrand();
    if (operating && !inMaintenance() && !pageInputPending() && sleepRetryReady()) {
        sleepUntilNextCheck();
    }
    delay(20);
}
