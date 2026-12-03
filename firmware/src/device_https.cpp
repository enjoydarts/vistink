#include "device_https.h"
#include "device_settings.h"
#include "firmware_version.h"
#include "operation_timeouts.h"

#include <esp_sntp.h>
#include <time.h>

namespace vistink {
namespace {
bool credentialsConfigured(const FrameEndpoint& endpoint) {
    return validIdentifier(endpoint.id, 1, 64) && validIdentifier(endpoint.token, 43, 43) &&
           std::strncmp(endpoint.ca, "-----BEGIN CERTIFICATE-----", 27) == 0 &&
           endpoint.ntpServer[0] != '\0';
}

bool synchronizeTime(const char* server) {
    static bool synchronized = false;
    if (synchronized) return true;
    sntp_set_sync_status(SNTP_SYNC_STATUS_RESET);
    configTime(0, 0, server);
    const uint32_t started = millis();
    while (millis() - started < kSntpTimeoutMs) {
        if (sntp_get_sync_status() == SNTP_SYNC_STATUS_COMPLETED && time(nullptr) >= 1704067200) {
            synchronized = true;
            break;
        }
        delay(20);
    }
    esp_sntp_stop();
    return synchronized;
}
}  // namespace

bool configured(const FrameEndpoint& endpoint) {
    HttpsOrigin origin{};
    return parseHttpsOrigin(endpoint.origin, origin) && credentialsConfigured(endpoint);
}

bool DeviceHttps::request(const FrameEndpoint& endpoint, const char* suffix, uint32_t timeout, const String* json) {
    HttpsOrigin origin{};
    if (!parseHttpsOrigin(endpoint.origin, origin) || !credentialsConfigured(endpoint) ||
        !synchronizeTime(endpoint.ntpServer)) return false;

    char content[80]{};
    if (json) snprintf(content, sizeof(content), "Content-Type: application/json\r\nContent-Length: %u\r\n",
                       static_cast<unsigned>(json->length()));
    char headers[720];
    const int length = snprintf(headers, sizeof(headers),
                                "%s /v1/devices/%s/%s HTTP/1.0\r\n"
                                "Host: %s\r\nUser-Agent: Vistink/" VISTINK_FW_VERSION "\r\nConnection: close\r\n"
                                "%sAuthorization: Bearer %s\r\nAccept-Encoding: identity\r\n\r\n",
                                json ? "POST" : "GET", endpoint.id, suffix, endpoint.origin + 8, content, endpoint.token);
    if (length < 0 || static_cast<size_t>(length) >= sizeof(headers)) return false;
    connection_.setCACert(endpoint.ca);
    connection_.setHandshakeTimeout(kTlsHandshakeTimeoutSeconds);
    if (!connection_.connect(origin.host, origin.port, kTcpTimeoutMs)) return false;
    timeout_ = timeout;
    started_ = lastRead_ = millis();
    return write(headers, length) && (!json || write(json->c_str(), json->length()));
}

bool DeviceHttps::expired() const {
    return millis() - started_ >= timeout_ || millis() - lastRead_ >= kHttpIdleTimeoutMs;
}

bool DeviceHttps::write(const char* bytes, size_t size) {
    size_t offset = 0;
    while (offset < size && !expired()) {
        const auto count = connection_.write(reinterpret_cast<const uint8_t*>(bytes) + offset, size - offset);
        if (!count) return false;
        offset += count;
    }
    return offset == size && !expired();
}

size_t DeviceHttps::operator()(uint8_t* bytes, size_t capacity) {
    while (!expired()) {
        const int available = connection_.available();
        if (available > 0) {
            const size_t count = std::min({capacity, static_cast<size_t>(available), size_t{2048}});
            const int received = connection_.read(bytes, count);
            if (received <= 0 || expired()) return 0;
            lastRead_ = millis();
            return static_cast<size_t>(received);
        }
        if (!connection_.connected()) return 0;
        delay(10);
    }
    return 0;
}

}  // namespace vistink
