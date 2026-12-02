#include "frame.h"

#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#else
#include <openssl/sha.h>
#endif
#include <cassert>
#include <fstream>
#include <iterator>
#include <vector>

namespace {
bool hash(const uint8_t* bytes, size_t length, vistink::FrameDigest& digest) {
#ifdef __APPLE__
    return CC_SHA256(bytes, static_cast<CC_LONG>(length), digest.data()) != nullptr;
#else
    return SHA256(bytes, length, digest.data()) != nullptr;
#endif
}
}

int main(int argc, char** argv) {
    using namespace vistink;
    assert(argc == 3);
    std::ifstream stream(argv[1], std::ios::binary);
    const std::vector<uint8_t> frame(std::istreambuf_iterator<char>{stream}, {});
    assert(frame.size() == kFrameLength);
    FrameDigest expected{};
    assert(parseFrameSha256(argv[2], expected));
    assert(!parseFrameSha256("xyz", expected));
    size_t draws = 0;
    auto draw = [&](const uint8_t* payload, const FrameDigest& digest) {
        assert(payload[0] == 0x01 && payload[1] == 0x23 && payload[2] == 0x45);
        assert(digest == expected);
        ++draws;
        return true;
    };
    assert(applyFrame(frame.data(), frame.size(), expected, nullptr, hash, draw) == FrameResult::drawn);
    assert(applyFrame(frame.data(), frame.size(), expected, &expected, hash, draw) == FrameResult::unchanged);
    assert(applyFrame(frame.data(), frame.size() - 1, expected, nullptr, hash, draw) == FrameResult::invalid);
    auto corrupted = frame;
    corrupted.back() ^= 1;
    assert(applyFrame(corrupted.data(), corrupted.size(), expected, &expected, hash, draw) == FrameResult::invalid);
    corrupted.back() = 0x60;
    FrameDigest recomputed{};
    hash(corrupted.data(), corrupted.size(), recomputed);
    assert(applyFrame(corrupted.data(), corrupted.size(), recomputed, nullptr, hash, draw) == FrameResult::invalid);
    corrupted = frame;
    corrupted[14] = 1;
    hash(corrupted.data(), corrupted.size(), recomputed);
    assert(applyFrame(corrupted.data(), corrupted.size(), recomputed, nullptr, hash, draw) == FrameResult::invalid);
    assert(draws == 1);

    const auto fail = [](const uint8_t*, const FrameDigest&) { return false; };
    assert(applyFrame(frame.data(), frame.size(), expected, nullptr, hash, fail) == FrameResult::displayFailed);
}
