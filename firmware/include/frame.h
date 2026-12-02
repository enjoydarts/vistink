#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace vistink {

constexpr int kFrameWidth = 800;
constexpr int kFrameHeight = 480;
constexpr uint8_t kFrameHeader[] = {'E', 'P', 'D', '6', 1, 0, 0x20, 0x03,
                                    0xe0, 0x01, 0x00, 0xee, 0x02, 0, 0, 0};
constexpr size_t kFrameLength = sizeof(kFrameHeader) + kFrameWidth * kFrameHeight / 2;
constexpr char kFrameFormat[] = "epd6-v1";
using FrameDigest = std::array<uint8_t, 32>;

inline bool parseFrameSha256(const char* text, FrameDigest& output) {
    if (std::strlen(text) != output.size() * 2) {
        return false;
    }
    const auto hex = [](char digit) -> int {
        if (digit >= '0' && digit <= '9') return digit - '0';
        if (digit >= 'a' && digit <= 'f') return digit - 'a' + 10;
        return -1;
    };
    FrameDigest parsed{};
    for (size_t i = 0; i < parsed.size(); ++i) {
        const int high = hex(text[2 * i]);
        const int low = hex(text[2 * i + 1]);
        if (high < 0 || low < 0) return false;
        parsed[i] = static_cast<uint8_t>(high * 16 + low);
    }
    output = parsed;
    return true;
}

inline void frameSha256Text(const FrameDigest& digest, char (&text)[65]) {
    constexpr char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < digest.size(); ++i) {
        text[2 * i] = digits[digest[i] >> 4];
        text[2 * i + 1] = digits[digest[i] & 0x0f];
    }
    text[64] = '\0';
}

enum class FrameResult { invalid, unchanged, displayFailed, drawn };

template <typename Hasher, typename Display>
FrameResult applyFrame(const uint8_t* bytes, size_t length, const FrameDigest& advertised,
                       const FrameDigest* lastDrawn, Hasher hash, Display display) {
    if (bytes == nullptr || length != kFrameLength ||
        std::memcmp(bytes, kFrameHeader, sizeof(kFrameHeader)) != 0) {
        return FrameResult::invalid;
    }
    for (size_t index = sizeof(kFrameHeader); index < length; ++index) {
        if ((bytes[index] >> 4) > 5 || (bytes[index] & 0x0f) > 5) {
            return FrameResult::invalid;
        }
    }
    FrameDigest calculated{};
    if (!hash(bytes, length, calculated)) return FrameResult::invalid;
    if (calculated != advertised) return FrameResult::invalid;
    if (lastDrawn && calculated == *lastDrawn) return FrameResult::unchanged;
    return display(bytes + sizeof(kFrameHeader), calculated) ? FrameResult::drawn
                                                           : FrameResult::displayFailed;
}

}  // namespace vistink
