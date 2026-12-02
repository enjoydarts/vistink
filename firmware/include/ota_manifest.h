#pragma once

#include "frame_http.h"

namespace vistink {

constexpr char kOtaProduct[] = "vistink";
constexpr char kOtaModel[] = "e1002";
constexpr size_t kOtaIdentityOffset = 288;
constexpr size_t kMaxOtaManifest = 512;
constexpr size_t kMaxOtaImage = 8 * 1024 * 1024;
constexpr size_t kMaxOtaSignature = 72;

struct FirmwareIdentity {
    char magic[8];
    char product[8];
    char model[8];
    char version[18];
    char channel[12];
    char provisioning[8];
};

static_assert(sizeof(FirmwareIdentity) == 62, "The release identity is a binary contract");
constexpr size_t kMinimumOtaImage = kOtaIdentityOffset + sizeof(FirmwareIdentity);

struct OtaManifest {
    char version[18]{};
    size_t size = 0;
    FrameDigest sha256{};
};

inline bool otaChannel(const char* channel) {
    return std::strcmp(channel, "production") == 0 || std::strcmp(channel, "lan") == 0;
}

inline uint64_t otaVersion(const char* text) {
    uint64_t version = 0;
    for (int part = 0; part < 3; ++part) {
        if (*text < '0' || *text > '9' || (*text == '0' && text[1] >= '0' && text[1] <= '9')) return 0;
        unsigned component = 0;
        do {
            component = component * 10 + (*text++ - '0');
            if (component > 65535) return 0;
        } while (*text >= '0' && *text <= '9');
        version = (version << 16) | component;
        if (part < 2 && *text++ != '.') return 0;
    }
    return *text ? 0 : version + 1;
}

template <size_t Size>
bool identityField(const char (&text)[Size], const char* expected) {
    const size_t length = std::strlen(expected);
    if (length >= Size || std::memcmp(text, expected, length) != 0) return false;
    for (size_t i = length; i < Size; ++i) if (text[i]) return false;
    return true;
}

inline bool firmwareIdentityValid(const uint8_t* image, size_t size, const char* version, const char* channel) {
    constexpr uint8_t esp32s3[] = {9, 0};
    constexpr uint8_t appMagic[] = {0x32, 0x54, 0xcd, 0xab};
    if (size < kMinimumOtaImage || image[0] != 0xe9 ||
        std::memcmp(image + 12, esp32s3, sizeof(esp32s3)) != 0 ||
        std::memcmp(image + 32, appMagic, sizeof(appMagic)) != 0) return false;
    FirmwareIdentity identity{};
    std::memcpy(&identity, image + kOtaIdentityOffset, sizeof(identity));
    return identityField(identity.magic, "VSTKOTA") && identityField(identity.product, kOtaProduct) &&
           identityField(identity.model, kOtaModel) && identityField(identity.version, version) &&
           identityField(identity.channel, channel) && identityField(identity.provisioning, "nvs");
}

inline size_t decodeOtaSignature(const char* text, size_t length, uint8_t (&bytes)[kMaxOtaSignature]) {
    if (length > kMaxOtaSignature * 4 / 3 || length % 4 == 1) return 0;
    uint32_t accum = 0;
    unsigned bits = 0;
    size_t count = 0;
    for (size_t i = 0; i < length; ++i) {
        const auto ch = text[i];
        unsigned value = 0;
        if (ch >= 'A' && ch <= 'Z') value = ch - 'A';
        else if (ch >= 'a' && ch <= 'z') value = ch - 'a' + 26;
        else if (ch >= '0' && ch <= '9') value = ch - '0' + 52;
        else if (ch == '-') value = 62;
        else if (ch == '_') value = 63;
        else return 0;
        accum = (accum << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[count++] = static_cast<uint8_t>(accum >> bits);
        }
    }
    return count >= 8 && (accum & ((1U << bits) - 1)) == 0 ? count : 0;
}

// Verify receives the canonical bytes and the decoded ECDSA DER signature.
template <typename Verify>
bool parseOtaManifest(const char* data, size_t length, const char* channel, const char* installed,
                      size_t capacity, Verify verify, OtaManifest& manifest) {
    if (!length || length > kMaxOtaManifest || !otaChannel(channel)) return false;
    const char* lines[8]{data};
    size_t widths[8]{};
    size_t field = 0;
    for (size_t i = 0; i < length; ++i) {
        if (field >= 8) return false;
        const unsigned char ch = data[i];
        if (ch == '\n') {
            if (++field < 8) lines[field] = data + i + 1;
        } else {
            if (ch < 0x21 || ch > 0x7e) return false;
            ++widths[field];
        }
    }
    if (field != 8) return false;
    const auto equals = [&](size_t index, const char* expected) {
        return widths[index] == std::strlen(expected) && std::memcmp(lines[index], expected, widths[index]) == 0;
    };
    OtaManifest candidate{};
    char size[8]{};
    char digest[65]{};
    if (!equals(0, "VISTINK-OTA-1") || !equals(1, channel) || !equals(2, kOtaProduct) || !equals(3, kOtaModel) ||
        !widths[4] || widths[4] >= sizeof(candidate.version) || !widths[5] || widths[5] >= sizeof(size) ||
        *lines[5] == '0' || widths[6] != 64) return false;
    std::memcpy(candidate.version, lines[4], widths[4]);
    std::memcpy(size, lines[5], widths[5]);
    std::memcpy(digest, lines[6], widths[6]);
    const uint64_t current = otaVersion(installed);
    if (!current || otaVersion(candidate.version) <= current ||
        !httpUnsigned(size, std::min(capacity, kMaxOtaImage), candidate.size) || candidate.size < kMinimumOtaImage ||
        !parseFrameSha256(digest, candidate.sha256)) return false;
    uint8_t signature[kMaxOtaSignature];
    const size_t signatureSize = decodeOtaSignature(lines[7], widths[7], signature);
    if (!signatureSize || !verify(data, lines[7] - data, signature, signatureSize)) return false;
    manifest = candidate;
    return true;
}

}  // namespace vistink
