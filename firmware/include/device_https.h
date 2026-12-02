#pragma once

#include <WiFiClientSecure.h>

namespace vistink {

struct FrameEndpoint {
    const char* origin;
    const char* id;
    const char* token;
    const char* ca;
    const char* ntpServer;
};

bool configured(const FrameEndpoint& endpoint);

class DeviceHttps {
public:
    bool request(const FrameEndpoint& endpoint, const char* suffix, uint32_t timeout, const String* json = nullptr);
    size_t operator()(uint8_t* bytes, size_t capacity);

private:
    bool write(const char* bytes, size_t size);
    bool expired() const;

    WiFiClientSecure connection_;
    uint32_t started_ = 0;
    uint32_t lastRead_ = 0;
    uint32_t timeout_ = 0;
};

}  // namespace vistink
