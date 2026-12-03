#include "ota_client.h"
#include "firmware_version.h"
#include "operation_timeouts.h"
#include "ota_install.h"

#include <esp_ota_ops.h>
#include <mbedtls/pk.h>
#include <mbedtls/sha256.h>
#include <sdkconfig.h>

#include <memory>
#include <new>

#if !CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE
#error "Vistink requires ESP-IDF application rollback"
#endif

// Arduino normally confirms the image in initArduino(), before Vistink's checks.
extern "C" bool verifyRollbackLater() {
    return true;
}

namespace vistink {
namespace {
constexpr char kChannel[] = VISTINK_OTA_CHANNEL;
constexpr char kPublicKey[] = VISTINK_OTA_PUBLIC_KEY;
constexpr size_t kImageChunk = 2048;

bool verifyManifest(const char* data, size_t size, const uint8_t* signature, size_t signatureSize) {
    FrameDigest hash{};
    if (mbedtls_sha256_ret(reinterpret_cast<const uint8_t*>(data), size, hash.data(), 0) != 0) return false;
    mbedtls_pk_context key;
    mbedtls_pk_init(&key);
    const auto parsed = mbedtls_pk_parse_public_key(&key, reinterpret_cast<const uint8_t*>(kPublicKey),
                                                   sizeof(kPublicKey));
    const bool verified = parsed == 0 && mbedtls_pk_can_do(&key, MBEDTLS_PK_ECDSA) &&
        mbedtls_pk_ec(key)->grp.id == MBEDTLS_ECP_DP_SECP256R1 &&
        mbedtls_pk_verify(&key, MBEDTLS_MD_SHA256, hash.data(), hash.size(), signature, signatureSize) == 0;
    mbedtls_pk_free(&key);
    return verified;
}

bool readManifest(const FrameEndpoint& endpoint, size_t capacity, OtaManifest& manifest) {
    DeviceHttps connection;
    if (!connection.request(endpoint, "firmware/manifest", kOtaManifestTimeoutMs)) return false;
    FrameHttpReader<DeviceHttps&> input(connection);
    char body[kMaxOtaManifest];
    size_t size = 0;
    if (!input.readObjectHeaders("text/plain; charset=utf-8", sizeof(body), size) ||
        !input.readBody(reinterpret_cast<uint8_t*>(body), size)) return false;
    return parseOtaManifest(body, size, kChannel, VISTINK_FW_VERSION, capacity, verifyManifest, manifest);
}

bool otaSlot(const esp_partition_t* slot) {
    return slot && slot->type == ESP_PARTITION_TYPE_APP && slot->size == kMaxOtaImage &&
        (slot->subtype == ESP_PARTITION_SUBTYPE_APP_OTA_0 || slot->subtype == ESP_PARTITION_SUBTYPE_APP_OTA_1);
}

class InactiveSlot {
public:
    explicit InactiveSlot(const esp_partition_t* slot) : slot_(slot) {}
    bool begin(size_t size) { return esp_ota_begin(slot_, size, &handle_) == ESP_OK; }
    bool write(const uint8_t* bytes, size_t size) { return esp_ota_write(handle_, bytes, size) == ESP_OK; }
    void abort() { esp_ota_abort(handle_); }
    bool finish() { return esp_ota_end(handle_) == ESP_OK; }
    bool select() { return esp_ota_set_boot_partition(slot_) == ESP_OK; }

private:
    const esp_partition_t* slot_;
    esp_ota_handle_t handle_ = 0;
};

class ImageHash {
public:
    ImageHash() {
        mbedtls_sha256_init(&hash_);
        started_ = mbedtls_sha256_starts_ret(&hash_, 0) == 0;
    }
    ~ImageHash() { mbedtls_sha256_free(&hash_); }
    bool update(const uint8_t* bytes, size_t size) {
        return started_ && mbedtls_sha256_update_ret(&hash_, bytes, size) == 0;
    }
    bool finish(FrameDigest& digest) {
        return started_ && mbedtls_sha256_finish_ret(&hash_, digest.data()) == 0;
    }

private:
    mbedtls_sha256_context hash_;
    bool started_ = false;
};

OtaInstall downloadImage(const FrameEndpoint& endpoint, const esp_partition_t* slot,
                         const OtaManifest& manifest, OtaPower power) {
    char path[40];
    snprintf(path, sizeof(path), "firmware/image/%s", manifest.version);
    DeviceHttps connection;
    if (!connection.request(endpoint, path, kOtaImageTimeoutMs)) return OtaInstall::interrupted;
    FrameHttpReader<DeviceHttps&> input(connection);
    size_t length = 0;
    if (!input.readObjectHeaders("application/octet-stream", manifest.size, length) ||
        length != manifest.size) return OtaInstall::interrupted;
    auto buffer = std::unique_ptr<uint8_t[]>(new (std::nothrow) uint8_t[kImageChunk]);
    if (!buffer) return OtaInstall::flashFailed;
    InactiveSlot flash(slot);
    ImageHash hash;
    return installOtaImage(manifest, kChannel, buffer.get(), kImageChunk,
                           [&](uint8_t* bytes, size_t size) { return input.readBody(bytes, size); },
                           flash, hash, power);
}
}  // namespace

bool performOta(const FrameEndpoint& endpoint, OtaPower power, bool (*showPrompt)()) {
    if (!kPublicKey[0] || !otaChannel(kChannel) || !otaVersion(VISTINK_FW_VERSION)) {
        Serial1.println("OTA signing key or release configuration is missing");
        return false;
    }
    const auto* running = esp_ota_get_running_partition();
    const auto* slot = esp_ota_get_next_update_partition(nullptr);
    if (!otaSlot(running) || !otaSlot(slot) || running->address == slot->address) {
        Serial1.println("OTA application partitions unavailable");
        return false;
    }
    esp_ota_img_states_t state{};
    const auto* boot = esp_ota_get_boot_partition();
    if (!boot || boot->address != running->address ||
        esp_ota_get_state_partition(running, &state) != ESP_OK ||
        (state != ESP_OTA_IMG_VALID && state != ESP_OTA_IMG_UNDEFINED)) {
        Serial1.println("Current application is not an established rollback target");
        return false;
    }
    if (!power(true)) {
        Serial1.println("OTA deferred due to supply voltage");
        return false;
    }
    const auto result = prepareOtaImage(
        [&](OtaManifest& manifest) { return readManifest(endpoint, slot->size, manifest); },
        showPrompt,
        [&](const OtaManifest& manifest) {
            return power(true) ? downloadImage(endpoint, slot, manifest, power) : OtaInstall::lowPower;
        });
    if (result == OtaInstall::manifestRejected) {
        Serial1.println("OTA manifest unavailable or rejected");
        return false;
    }
    if (result == OtaInstall::promptFailed) {
        Serial1.println("OTA deferred: update screen could not be shown");
        return false;
    }
    if (result != OtaInstall::ready) {
        Serial1.printf("OTA interrupted or rejected (%d)\n", static_cast<int>(result));
        return false;
    }
    Serial1.println("OTA verified. Restarting to check the new application.");
    return true;
}

bool confirmRunningOta(bool healthy) {
    const auto* running = esp_ota_get_running_partition();
    if (running) Serial1.printf("Application partition: %s\n", running->label);
    esp_ota_img_states_t state{};
    if (!otaSlot(running) || esp_ota_get_state_partition(running, &state) != ESP_OK) return false;
    if (state == ESP_OTA_IMG_VALID || state == ESP_OTA_IMG_UNDEFINED) return true;
    if (state != ESP_OTA_IMG_PENDING_VERIFY && state != ESP_OTA_IMG_NEW) return false;

#ifdef VISTINK_OTA_TEST_FAIL_SELFTEST
    static_assert(sizeof(kChannel) == 4 && kChannel[0] == 'l' && kChannel[1] == 'a' && kChannel[2] == 'n',
                  "The failure fixture is restricted to LAN builds");
    healthy = false;
#endif
    uint8_t prefix[kMinimumOtaImage];
    if (state == ESP_OTA_IMG_PENDING_VERIFY && healthy &&
        esp_partition_read(running, 0, prefix, sizeof(prefix)) == ESP_OK &&
        firmwareIdentityValid(prefix, sizeof(prefix), VISTINK_FW_VERSION, kChannel) &&
        esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
        Serial1.println("OTA boot checks passed");
        return true;
    }
    Serial1.println("OTA boot checks failed, requesting rollback");
    Serial1.flush();
    esp_ota_mark_app_invalid_rollback_and_reboot();
    return false;
}

}  // namespace vistink
