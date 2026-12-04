#pragma once

#include <Arduino.h>
#include <memory>

#include "device_https.h"
#include "frame_pages.h"
#include "sht4x.h"

namespace vistink {

struct FrameBufferDeleter {
    void operator()(uint8_t* buffer) const;
};

struct FrameDownload {
    enum class Status { error, unchanged, downloaded, unsupportedPage };
    Status status = Status::error;
    std::unique_ptr<uint8_t, FrameBufferDeleter> bytes;
    FrameDigest advertised{};
    FramePageResponse page{};
};

FrameDownload downloadFrame(const FrameEndpoint& endpoint, const IndoorReading* indoor,
                            uint32_t batteryMillivolts, int8_t batteryPercent,
                            const FramePageRequest& request, const FrameDigest* lastDrawn);
bool hashFrame(const uint8_t* bytes, size_t length, FrameDigest& digest);

}  // namespace vistink
