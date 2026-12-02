#pragma once

#include <Arduino.h>
#include <memory>

#include "frame.h"
#include "sht4x.h"

namespace vistink {

struct FrameEndpoint {
    const char* origin;
    const char* id;
    const char* token;
    const char* ca;
    const char* ntpServer;
};

struct FrameBufferDeleter {
    void operator()(uint8_t* buffer) const;
};

struct FrameDownload {
    enum class Status { error, unchanged, downloaded };
    Status status = Status::error;
    std::unique_ptr<uint8_t, FrameBufferDeleter> bytes;
    FrameDigest advertised{};
};

bool configured(const FrameEndpoint& endpoint);
FrameDownload downloadFrame(const FrameEndpoint& endpoint, const IndoorReading* indoor,
                            uint32_t batteryMillivolts, int8_t batteryPercent,
                            const FrameDigest* lastDrawn);
bool hashFrame(const uint8_t* bytes, size_t length, FrameDigest& digest);

}  // namespace vistink
