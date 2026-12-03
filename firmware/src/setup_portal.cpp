#include "setup_portal.h"

#include <Arduino.h>
#include <WiFi.h>
#include <esp_http_server.h>
#include <esp_system.h>
#include <esp_wifi.h>
#include <mdns.h>

#include <algorithm>
#include <atomic>
#include <memory>
#include <new>

#include "brand_web_logo.h"
#include "setup_page.h"
#include "setup_request.h"

namespace vistink {
namespace {

constexpr uint32_t kSetupDurationMs = 5 * 60 * 1000UL;
constexpr uint32_t kSaveRequestMs = 5000;
constexpr size_t kSetupHostHeaderSize = 32;

enum class SetupState { active, saving, saved, closed };

struct SetupSession {
    explicit SetupSession(const DeviceSettings& initial) : settings(initial) {}

    const DeviceSettings& settings;
    uint32_t opened = 0;
    std::atomic<SetupState> state{SetupState::active};
    String networks;
};

void scanSetupNetworks(SetupSession& session) {
    const uint32_t started = millis();
    const int detected = WiFi.scanNetworks(false, false);
    if (detected < 0) {
        WiFi.scanDelete();
        Serial1.printf("Setup Wi-Fi scan failed: %d\n", detected);
        return;
    }

    auto accessPoints = std::unique_ptr<const wifi_ap_record_t*[]>(
        new (std::nothrow) const wifi_ap_record_t*[detected]);
    if (!accessPoints) {
        WiFi.scanDelete();
        Serial1.println("Setup Wi-Fi scan failed: list allocation");
        return;
    }
    size_t count = 0;
    for (int index = 0; index < detected; ++index) {
        // The Arduino core's SSID() overload takes an eight-bit index.
        const auto* ap = static_cast<const wifi_ap_record_t*>(WiFi.getScanInfoByIndex(index));
        if (ap) accessPoints[count++] = ap;
    }
    std::sort(accessPoints.get(), accessPoints.get() + count,
              [](const wifi_ap_record_t* lhs, const wifi_ap_record_t* rhs) { return lhs->rssi > rhs->rssi; });

    JsonDocument document;
    const auto choices = document.to<JsonArray>();
    for (size_t index = 0; index < count; ++index) {
        const auto& ssid = accessPoints[index]->ssid;
        const auto* name = reinterpret_cast<const char*>(ssid);
        appendSetupNetwork(choices, name, strnlen(name, sizeof(ssid)));
    }
    WiFi.scanDelete();
    if (!document.overflowed() && session.networks.reserve(measureJson(document))) {
        serializeJson(document, session.networks);
    }
    if (session.networks.isEmpty()) {
        Serial1.println("Setup Wi-Fi scan failed: list allocation");
        return;
    }
    Serial1.printf("Setup Wi-Fi scan: %u APs, %u SSIDs in %lu ms\n", static_cast<unsigned>(count),
                   static_cast<unsigned>(choices.size()),
                   static_cast<unsigned long>(millis() - started));
}

esp_err_t reply(httpd_req_t* request, const char* status, const char* text,
                const char* type = "text/plain; charset=utf-8") {
    httpd_resp_set_status(request, status);
    httpd_resp_set_type(request, type);
    httpd_resp_set_hdr(request, "Cache-Control", "no-store");
    httpd_resp_set_hdr(request, "X-Content-Type-Options", "nosniff");
    return httpd_resp_send(request, text, HTTPD_RESP_USE_STRLEN);
}

template <size_t Length>
bool readHeader(httpd_req_t* request, const char* name, char (&value)[Length]) {
    const auto size = httpd_req_get_hdr_value_len(request, name);
    return size && size < Length && httpd_req_get_hdr_value_str(request, name, value, Length) == ESP_OK;
}

esp_err_t showPage(httpd_req_t* request) {
    char host[kSetupHostHeaderSize];
    if (!readHeader(request, "Host", host) || !setupHostnameLength(host)) {
        return reply(request, "403 Forbidden", "Forbidden\n");
    }
    httpd_resp_set_hdr(request, "Content-Security-Policy",
                      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                      "img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    httpd_resp_set_hdr(request, "Referrer-Policy", "no-referrer");
    return reply(request, "200 OK", kSetupPage, "text/html; charset=utf-8");
}

esp_err_t showBrandLogo(httpd_req_t* request) {
    char host[kSetupHostHeaderSize];
    if (!readHeader(request, "Host", host) || !setupHostnameLength(host)) {
        return reply(request, "403 Forbidden", "Forbidden\n");
    }
    httpd_resp_set_type(request, "image/png");
    httpd_resp_set_hdr(request, "Cache-Control", "max-age=300");
    httpd_resp_set_hdr(request, "X-Content-Type-Options", "nosniff");
    return httpd_resp_send(request, reinterpret_cast<const char*>(kBrandWebLogo), sizeof(kBrandWebLogo));
}

esp_err_t showNetworks(httpd_req_t* request) {
    char host[kSetupHostHeaderSize];
    if (!readHeader(request, "Host", host) || !setupHostnameLength(host)) {
        return reply(request, "403 Forbidden", "Forbidden\n");
    }
    const auto& session = *static_cast<const SetupSession*>(request->user_ctx);
    if (session.state.load() != SetupState::active || millis() - session.opened >= kSetupDurationMs) {
        return reply(request, "409 Conflict", "Setup closing\n");
    }
    if (session.networks.isEmpty()) {
        return reply(request, "503 Service Unavailable", "Wi-Fi scan failed\n");
    }
    return reply(request, "200 OK", session.networks.c_str(), "application/json; charset=utf-8");
}

esp_err_t savePage(httpd_req_t* request) {
    auto& session = *static_cast<SetupSession*>(request->user_ctx);
    char host[kSetupHostHeaderSize];
    char origin[kSetupHostHeaderSize + sizeof("http://") - 1];
    char media[32];
    if (!readHeader(request, "Host", host) || !readHeader(request, "Origin", origin) ||
        !isSetupOrigin(host, origin)) return reply(request, "403 Forbidden", "Forbidden\n");
    if (!readHeader(request, "Content-Type", media) || std::strcmp(media, "application/json") != 0 ||
        httpd_req_get_hdr_value_len(request, "Transfer-Encoding")) {
        return reply(request, "415 Unsupported Media Type", "Expected JSON\n");
    }
    if (!request->content_len || request->content_len > kMaxSetupBody) {
        return reply(request, "413 Payload Too Large", "Invalid request length\n");
    }
    if (session.state.load() != SetupState::active) return reply(request, "409 Conflict", "Setup closing\n");

    auto body = std::unique_ptr<char[]>(new (std::nothrow) char[request->content_len]);
    auto settings = std::unique_ptr<DeviceSettings>(new (std::nothrow) DeviceSettings(session.settings));
    if (!body || !settings) return reply(request, "503 Service Unavailable", "Try again\n");
    const uint32_t started = millis();
    size_t read = 0;
    while (read < request->content_len) {
        if (session.state.load() != SetupState::active || millis() - started >= kSaveRequestMs) {
            reply(request, "408 Request Timeout", "Request expired\n");
            return ESP_FAIL;
        }
        const int received = httpd_req_recv(request, body.get() + read, request->content_len - read);
        if (received <= 0) return ESP_FAIL;
        read += static_cast<size_t>(received);
    }
    if (millis() - started >= kSaveRequestMs) return reply(request, "408 Request Timeout", "Request expired\n");
    if (!parseSetupRequest(body.get(), read, *settings)) {
        return reply(request, "422 Unprocessable Content", "Invalid settings\n");
    }

    auto active = SetupState::active;
    if (millis() - session.opened >= kSetupDurationMs ||
        !session.state.compare_exchange_strong(active, SetupState::saving)) {
        return reply(request, "409 Conflict", "Setup closing\n");
    }
    do {
        settings->revision = esp_random();
    } while (!settings->revision);
    if (!saveDeviceSettings(*settings)) {
        session.state.store(SetupState::active);
        return reply(request, "503 Service Unavailable", "Save failed\n");
    }
    const auto sent = reply(request, "200 OK", "Saved\n");
    session.state.store(SetupState::saved);
    return sent;
}

httpd_handle_t serveSetup(SetupSession& session) {
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.stack_size = 8192;
    config.max_open_sockets = 2;
    config.lru_purge_enable = true;
    config.recv_wait_timeout = 1;
    config.send_wait_timeout = 1;
    httpd_handle_t server = nullptr;
    if (httpd_start(&server, &config) != ESP_OK) return nullptr;

    httpd_uri_t get{};
    get.uri = "/";
    get.method = HTTP_GET;
    get.handler = showPage;
    httpd_uri_t logo{};
    logo.uri = "/brand-logo.png";
    logo.method = HTTP_GET;
    logo.handler = showBrandLogo;
    httpd_uri_t networks{};
    networks.uri = "/networks";
    networks.method = HTTP_GET;
    networks.handler = showNetworks;
    networks.user_ctx = &session;
    httpd_uri_t post{};
    post.uri = "/settings";
    post.method = HTTP_POST;
    post.handler = savePage;
    post.user_ctx = &session;
    if (httpd_register_uri_handler(server, &get) != ESP_OK ||
        httpd_register_uri_handler(server, &logo) != ESP_OK ||
        httpd_register_uri_handler(server, &networks) != ESP_OK ||
        httpd_register_uri_handler(server, &post) != ESP_OK) {
        httpd_stop(server);
        return nullptr;
    }
    return server;
}

}  // namespace

SetupResult runSetupPortal(const DeviceSettings& initial, PresentSetup present, CancelSetup cancelled) {
    if (!initial.revision || !validDeviceSettings(initial)) return SetupResult::unavailable;
    WiFi.persistent(false);
    if (!WiFi.mode(WIFI_STA)) return SetupResult::unavailable;
    WiFi.setAutoReconnect(false);
    WiFi.disconnect(false, false);
    char password[kSetupPassphraseDigits + 1];
    makeSetupPassphrase(password, esp_random);
    SetupSession session(initial);
    scanSetupNetworks(session);
    if (!WiFi.mode(WIFI_OFF)) return SetupResult::unavailable;
    char ssid[32];
    snprintf(ssid, sizeof(ssid), "Vistink-Setup-%06lX",
             static_cast<unsigned long>((ESP.getEfuseMac() >> 24) & 0xffffff));
    if (!present(ssid, password)) return SetupResult::unavailable;

    const IPAddress address(192, 168, 4, 1);
    wifi_config_t actual{};
    if (!WiFi.softAP(ssid, password, 1, false, 1) || !WiFi.mode(WIFI_AP) ||
        !WiFi.softAPConfig(address, address, IPAddress(255, 255, 255, 0)) ||
        esp_wifi_get_config(WIFI_IF_AP, &actual) != ESP_OK ||
        actual.ap.authmode != WIFI_AUTH_WPA2_PSK || actual.ap.pairwise_cipher != WIFI_CIPHER_TYPE_CCMP) {
        WiFi.mode(WIFI_OFF);
        return SetupResult::closed;
    }

    session.opened = millis();
    auto* server = serveSetup(session);
    if (!server) {
        WiFi.mode(WIFI_OFF);
        return SetupResult::closed;
    }
    bool mdnsStarted = mdns_init() == ESP_OK;
    if (mdnsStarted && mdns_hostname_set(kSetupMdnsName) != ESP_OK) {
        mdns_free();
        mdnsStarted = false;
    }
    if (!mdnsStarted) Serial1.println("Setup mDNS unavailable; use the numeric address");
    bool closing = false;
    while (session.state.load() != SetupState::saved) {
        if (cancelled() || millis() - session.opened >= kSetupDurationMs) closing = true;
        if (closing) {
            auto active = SetupState::active;
            if (session.state.compare_exchange_strong(active, SetupState::closed)) break;
        }
        delay(20);
    }
    const bool saved = session.state.load() == SetupState::saved;
    if (saved) delay(250);
    if (mdnsStarted) mdns_free();
    // Turn off the radio first so a partial request cannot delay AP shutdown.
    WiFi.mode(WIFI_OFF);
    if (httpd_stop(server) != ESP_OK) {
        // A surviving server would hold the session context beyond this call.
        esp_restart();
    }
    return saved ? SetupResult::saved : SetupResult::closed;
}

}  // namespace vistink
