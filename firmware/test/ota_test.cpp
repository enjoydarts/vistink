#include "ota_manifest.h"
#include "ota_install.h"

#include <cassert>
#include <string>

using namespace vistink;

namespace {
struct Slot {
    bool began = false;
    bool aborted = false;
    bool finished = false;
    bool selected = false;
    bool begin(size_t) { return began = true; }
    void abort() { assert(began && !finished); aborted = true; }
    bool write(const uint8_t*, size_t) { return began && !aborted && !finished; }
    bool finish() { return finished = true; }
    bool select() { assert(finished && !aborted); return selected = true; }
};
struct Hash {
    FrameDigest digest{};
    bool update(const uint8_t*, size_t size) { return size != 0; }
    bool finish(FrameDigest& output) { output = digest; return true; }
};
}

int main() {
    const std::string payload = "VISTINK-OTA-1\nproduction\nvistink\ne1002\n0.1.1\n1024\n" +
                                std::string(64, '0') + "\n";
    const std::string manifest = payload + "MAECAwQFBgc\n";
    const auto verify = [&](const char* data, size_t size, const uint8_t* signature, size_t signatureSize) {
        return payload == std::string(data, size) && signatureSize == 8 &&
               signature[0] == 48 && signature[7] == 7;
    };
    OtaManifest parsed{};
    const auto accept = [&](const std::string& message, const char* channel = "production",
                            const char* installed = "0.1.0", size_t capacity = 8388608) {
        return parseOtaManifest(message.data(), message.size(), channel, installed, capacity, verify, parsed);
    };
    assert(accept(manifest) && parsed.size == 1024 && std::strcmp(parsed.version, "0.1.1") == 0);
    assert(!accept(manifest, "lan"));
    assert(!accept(manifest, "production", "0.1.1"));
    assert(!accept(manifest, "production", "0.1.2"));
    assert(!accept(manifest, "production", "0.1.0", 1023));
    assert(!accept(manifest + "\n"));
    assert(!accept(manifest.substr(0, manifest.size() - 1)));
    auto changed = manifest;
    changed.replace(changed.find("e1002"), 5, "e1001");
    assert(!accept(changed));
    changed = manifest;
    changed.replace(changed.find("0.1.1"), 5, "0.1.2");
    assert(!accept(changed));
    assert(!accept(payload + "MAECAwQFBgd\n"));
    assert(!accept(payload + "MAECAwQFBgc=\n"));
    assert(otaVersion("65535.0.1") != 0);
    assert(otaVersion("0.0.0") == 1);
    for (auto input : {"01.0.0", "0.1", "65536.0.0", "1.2.3-dev", "1..2", "0.0.0\n"})
        assert(otaVersion(input) == 0);

    assert(accept(manifest));
    std::string preflightSteps;
    const auto preflight = [&](bool signedManifest, bool promptShown) {
        preflightSteps.clear();
        return prepareOtaImage(
            [&](OtaManifest& candidate) {
                preflightSteps += 'M';
                candidate = parsed;
                return signedManifest;
            },
            [&]() {
                preflightSteps += 'P';
                return promptShown;
            },
            [&](const OtaManifest& candidate) {
                preflightSteps += 'D';
                assert(candidate.size == 1024 && std::strcmp(candidate.version, "0.1.1") == 0);
                return OtaInstall::interrupted;
            });
    };
    assert(preflight(false, true) == OtaInstall::manifestRejected && preflightSteps == "M");
    assert(preflight(true, false) == OtaInstall::promptFailed && preflightSteps == "MP");
    assert(preflight(true, true) == OtaInstall::interrupted && preflightSteps == "MPD");

    std::array<uint8_t, 1024> image{};
    image[0] = 0xe9;
    image[12] = 9;
    const uint8_t magic[] = {0x32, 0x54, 0xcd, 0xab};
    std::memcpy(image.data() + 32, magic, sizeof(magic));
    const FirmwareIdentity release{"VSTKOTA", "vistink", "e1002", "0.1.1", "production", "nvs"};
    std::memcpy(image.data() + kOtaIdentityOffset, &release, sizeof(release));
    uint8_t staging[512];
    const auto run = [&](Slot& slot, Hash hash, size_t available, unsigned allowedBatteryChecks = 20) {
        size_t read = 0;
        return installOtaImage(parsed, "production", staging, sizeof(staging),
            [&](uint8_t* output, size_t size) {
                if (available - read < size) return false;
                std::memcpy(output, image.data() + read, size);
                read += size;
                return true;
            }, slot, hash, [&](bool) { return allowedBatteryChecks && allowedBatteryChecks--; });
    };
    Slot ok;
    assert(run(ok, Hash{}, image.size()) == OtaInstall::ready && ok.selected);
    Slot cut;
    assert(run(cut, Hash{}, 625) == OtaInstall::interrupted && cut.aborted && !cut.selected);
    Slot flat;
    assert(run(flat, Hash{}, image.size(), 3) == OtaInstall::lowPower && flat.aborted && !flat.selected);
    Slot corrupt;
    Hash bad;
    bad.digest[0] = 0xff;
    assert(run(corrupt, bad, image.size()) == OtaInstall::integrityFailed && corrupt.aborted && !corrupt.selected);
    Slot voltageDrop;
    assert(run(voltageDrop, Hash{}, image.size(), 5) == OtaInstall::lowPower && voltageDrop.finished &&
           !voltageDrop.selected);
    Slot wrongModel;
    image[kOtaIdentityOffset + 16] = 'x';
    assert(run(wrongModel, Hash{}, image.size()) == OtaInstall::incompatible && !wrongModel.began);
}
