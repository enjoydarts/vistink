#pragma once

#include "ota_manifest.h"

namespace vistink {

enum class OtaInstall {
    ready, lowPower, interrupted, incompatible, integrityFailed, flashFailed, manifestRejected, promptFailed
};

template <typename Manifest, typename Prompt, typename Download>
OtaInstall prepareOtaImage(Manifest readManifest, Prompt showPrompt, Download download) {
    OtaManifest manifest{};
    if (!readManifest(manifest)) return OtaInstall::manifestRejected;
    if (!showPrompt()) return OtaInstall::promptFailed;
    return download(manifest);
}

// The caller verifies the signed manifest and HTTP length before calling this.
template <typename Read, typename Flash, typename Hash, typename Power>
OtaInstall installOtaImage(const OtaManifest& manifest, const char* channel, uint8_t* buffer, size_t capacity,
                           Read read, Flash& flash, Hash& hash, Power power) {
    if (!power(true)) return OtaInstall::lowPower;
    const size_t first = std::min(manifest.size, capacity);
    if (first < kMinimumOtaImage || !read(buffer, first)) return OtaInstall::interrupted;
    if (!firmwareIdentityValid(buffer, first, manifest.version, channel)) return OtaInstall::incompatible;
    if (!power(true)) return OtaInstall::lowPower;
    if (!flash.begin(manifest.size)) return OtaInstall::flashFailed;
    const auto stop = [&](OtaInstall result) {
        flash.abort();
        return result;
    };

    size_t received = 0;
    size_t count = first;
    for (;;) {
        if (!power(false)) return stop(OtaInstall::lowPower);
        if (!hash.update(buffer, count)) return stop(OtaInstall::integrityFailed);
        if (!flash.write(buffer, count)) return stop(OtaInstall::flashFailed);
        received += count;
        if (received == manifest.size) break;
        count = std::min(manifest.size - received, capacity);
        if (!read(buffer, count)) return stop(OtaInstall::interrupted);
    }

    FrameDigest calculated{};
    if (!hash.finish(calculated) || calculated != manifest.sha256) return stop(OtaInstall::integrityFailed);
    if (!power(true)) return stop(OtaInstall::lowPower);
    if (!flash.finish()) return OtaInstall::flashFailed;
    if (!power(true)) return OtaInstall::lowPower;
    return flash.select() ? OtaInstall::ready : OtaInstall::flashFailed;
}

}  // namespace vistink
